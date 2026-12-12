package solve

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Spec is what a solve job is asked for.
type Spec struct {
	Name     string  `json:"name"`     // file name of the save, without .cfr
	Board    string  `json:"board"`    // "As7s2h4c": 3 cards = from the flop, 4 = turn, 5 = river
	OOPRange string  `json:"oopRange"` // PioSOLVER range text
	IPRange  string  `json:"ipRange"`
	Pot      int     `json:"pot"`   // chips in the pot at the start of the tree
	Stack    int     `json:"stack"` // effective stack left at the start of the tree, chips
	Tree     *Tree   `json:"tree,omitempty"`
	Accuracy float64 `json:"accuracyPct,omitempty"` // stop at this exploitability, % of the starting pot (default 0.25, the SRP value; 3bet pots use 0.1)
	MaxMin   int     `json:"maxMinutes,omitempty"`  // stop after this long anyway (default 20, max 180)
	RakePct  float64 `json:"rakePct,omitempty"`     // rake, % of the final pot (0 = no rake)
	RakeCap  int     `json:"rakeCap,omitempty"`     // rake cap, chips (required with rakePct)
	// BuildOnly: build the tree in PioSOLVER and save it without solving.
	BuildOnly bool `json:"buildOnly,omitempty"`
}

// Street sizings, in % of the pot for bets and as multiples of the bet faced
// for raises (3 = raise to 3x). OOP bets first on every street.
type Street struct {
	OOPBets   []float64 `json:"oopBets"`
	IPBets    []float64 `json:"ipBets"`
	OOPRaises []float64 `json:"oopRaises"`
	IPRaises  []float64 `json:"ipRaises"`
}

// Tree is the betting tree. Streets missing from it take the defaults.
type Tree struct {
	Flop  *Street `json:"flop,omitempty"`
	Turn  *Street `json:"turn,omitempty"`
	River *Street `json:"river,omitempty"`
	// A bet or raise putting in more than this share of the stack left
	// becomes all-in (PioSOLVER's AllinThreshold). Default 67.
	AllinThresholdPct float64 `json:"allinThresholdPct,omitempty"`
	// All-in is also offered when the stack left is at most this many times
	// the pot. Default 2.5.
	AllinBelowPots float64 `json:"allinBelowPots,omitempty"`
	// Most bets + raises on one street (then only call or fold). Default 3.
	MaxBets int `json:"maxBetsPerStreet,omitempty"`
}

// Defaults for a single-raised pot: small and big bets, an overbet, one
// raise size. Picked for a reasonable tree size, not from a solver study.
func DefaultTree() Tree {
	return Tree{
		Flop: &Street{OOPBets: []float64{33, 75}, IPBets: []float64{33, 75}, OOPRaises: []float64{3}, IPRaises: []float64{3}},
		Turn: &Street{OOPBets: []float64{50, 100}, IPBets: []float64{33, 75, 150},
			OOPRaises: []float64{3}, IPRaises: []float64{3}},
		River: &Street{OOPBets: []float64{33, 75, 150}, IPBets: []float64{33, 75, 150},
			OOPRaises: []float64{3}, IPRaises: []float64{3}},
		AllinThresholdPct: 67,
		AllinBelowPots:    2.5,
		MaxBets:           3,
	}
}

func (t Tree) withDefaults() Tree {
	d := DefaultTree()
	if t.Flop == nil {
		t.Flop = d.Flop
	}
	if t.Turn == nil {
		t.Turn = d.Turn
	}
	if t.River == nil {
		t.River = d.River
	}
	if t.AllinThresholdPct <= 0 {
		t.AllinThresholdPct = d.AllinThresholdPct
	}
	if t.AllinBelowPots <= 0 {
		t.AllinBelowPots = d.AllinBelowPots
	}
	if t.MaxBets <= 0 {
		t.MaxBets = d.MaxBets
	}
	return t
}

var nameRe = regexp.MustCompile(`^[\p{L}0-9 ()_.+-]{1,80}$`)

// Plan is a checked spec, ready to send to the solver.
type Plan struct {
	Spec       Spec     `json:"spec"`
	Board      []Card   `json:"-"`
	OOP, IP    Range    `json:"-"`
	OOPCombos  float64  `json:"oopCombos"`
	IPCombos   float64  `json:"ipCombos"`
	Streets    []string `json:"streets"`
	Tree       Tree     `json:"tree"`
	Lines      [][]int  `json:"-"` // add_line arguments
	NodeIDs    []string `json:"-"` // every node, as show_all_lines prints them
	Decisions  int      `json:"decisions"`
	Terminals  int      `json:"terminals"`
	AccChips   float64  `json:"accuracyChips"`
	Warnings   []string `json:"warnings,omitempty"`
	SPR        float64  `json:"spr"`
	AllinLines int      `json:"allinLines"`
	BetSizes   []string `json:"betSizes"`
	sizesSeen  map[string]bool
}

// ValidName: a save or script name (no path, no leading dot).
func ValidName(n string) bool { return nameRe.MatchString(n) && !strings.HasPrefix(n, ".") }

// Check validates a spec and builds its tree.
func Check(s Spec) (*Plan, error) {
	s.Name = strings.TrimSpace(s.Name)
	if !ValidName(s.Name) {
		return nil, fmt.Errorf("name %q: 1–80 letters, digits, spaces and ( ) _ . + -", s.Name)
	}
	board, err := ParseBoard(s.Board)
	if err != nil {
		return nil, err
	}
	oop, err := ParseRange(s.OOPRange)
	if err != nil {
		return nil, fmt.Errorf("OOP %w", err)
	}
	ip, err := ParseRange(s.IPRange)
	if err != nil {
		return nil, fmt.Errorf("IP %w", err)
	}
	if s.Pot <= 0 || s.Stack <= 0 {
		return nil, fmt.Errorf("pot and stack must be positive chips")
	}
	if s.Accuracy == 0 {
		s.Accuracy = 0.25
	}
	if s.Accuracy < 0.05 || s.Accuracy > 5 {
		return nil, fmt.Errorf("accuracyPct must be between 0.05 and 5 (%% of the pot)")
	}
	if s.MaxMin == 0 {
		s.MaxMin = 20
	}
	if s.MaxMin < 1 || s.MaxMin > 180 {
		return nil, fmt.Errorf("maxMinutes must be between 1 and 180")
	}
	if s.RakePct < 0 || s.RakePct > 10 {
		return nil, fmt.Errorf("rakePct must be between 0 and 10 (%% of the final pot)")
	}
	if s.RakeCap < 0 || (s.RakePct > 0 && s.RakeCap == 0) || (s.RakePct == 0 && s.RakeCap != 0) {
		return nil, fmt.Errorf("rakeCap (chips, positive) goes with rakePct; leave both out for no rake")
	}
	t := DefaultTree()
	if s.Tree != nil {
		t = s.Tree.withDefaults()
	}
	for _, st := range []*Street{t.Flop, t.Turn, t.River} {
		for _, l := range [][]float64{st.OOPBets, st.IPBets} {
			for _, b := range l {
				if b <= 0 || b > 1000 {
					return nil, fmt.Errorf("bet sizes are %% of the pot, between 0 and 1000")
				}
			}
		}
		for _, l := range [][]float64{st.OOPRaises, st.IPRaises} {
			for _, r := range l {
				if r < 1.5 || r > 20 {
					return nil, fmt.Errorf("raise sizes are multiples of the bet faced, between 1.5 and 20")
				}
			}
		}
	}
	p := &Plan{Spec: s, Board: board, OOP: oop, IP: ip, Tree: t, sizesSeen: map[string]bool{}}
	p.OOPCombos = math.Round(oop.Combos(board)*10) / 10
	p.IPCombos = math.Round(ip.Combos(board)*10) / 10
	if p.OOPCombos == 0 || p.IPCombos == 0 {
		return nil, fmt.Errorf("a range has no combo left on this board")
	}
	streets := []*Street{t.Flop, t.Turn, t.River}[len(board)-3:]
	p.Streets = []string{"flop", "turn", "river"}[len(board)-3:]
	p.SPR = math.Round(float64(s.Stack)/float64(s.Pot)*10) / 10
	p.AccChips = math.Round(s.Accuracy/100*float64(s.Pot)*1000) / 1000
	b := &builder{p: p, streets: streets, stack: s.Stack, pot: s.Pot}
	b.node("r:0", nil, 0, 0, 0, 0, 0, true)
	p.NodeIDs = append([]string{"r"}, b.ids...)
	p.Lines = b.lines
	for k := range p.sizesSeen {
		p.BetSizes = append(p.BetSizes, k)
	}
	sort.Strings(p.BetSizes)
	if p.Decisions > 200000 {
		p.Warnings = append(p.Warnings, fmt.Sprintf("big tree (%d decisions): solving will need a lot of memory and time", p.Decisions))
	}
	if len(board) == 3 {
		p.Warnings = append(p.Warnings, "a flop tree: expect several GB of memory and long solves")
	}
	return p, nil
}

type builder struct {
	p       *Plan
	streets []*Street
	stack   int
	pot     int
	ids     []string
	lines   [][]int
}

// node adds a decision node and everything below it.
//
// id: node id as show_all_lines prints it (no cards). path: the add_line
// numbers so far. st: street index. oop, ip: chips each has put in (whole
// tree). level: what both had in when the street began. bets: bets + raises
// on this street. oopToAct: who acts.
func (b *builder) node(id string, path []int, st, oop, ip, level, bets int, oopToAct bool) {
	b.ids = append(b.ids, id)
	b.p.Decisions++
	street := b.streets[st]
	mine, theirs := oop, ip
	betSizes, raiseSizes := street.OOPBets, street.OOPRaises
	if !oopToAct {
		mine, theirs = ip, oop
		betSizes, raiseSizes = street.IPBets, street.IPRaises
	}
	potNow := b.pot + oop + ip
	left := b.stack - level             // what each player can still put in this street (both started equal)
	next := func(m, t int) (int, int) { // back to oop, ip
		if oopToAct {
			return m, t
		}
		return t, m
	}

	if theirs == mine {
		// Unopened (or checked to): check, or bet.
		chk := id + ":c"
		if oopToAct {
			b.node(chk, append(clone(path), mine), st, oop, ip, level, 0, false)
		} else {
			b.streetEnds(chk, append(clone(path), mine), st, oop, ip)
		}
		for _, amt := range b.options(betSizes, nil, potNow, level, mine, theirs, left, bets) {
			o, i := next(amt, theirs)
			b.node(fmt.Sprintf("%s:b%d", id, amt), append(clone(path), amt), st, o, i, level, bets+1, !oopToAct)
		}
		return
	}
	// Facing a bet: fold, call, raise.
	b.ids = append(b.ids, id+":f")
	b.p.Terminals++
	callPath := append(clone(path), theirs)
	o, i := next(theirs, theirs)
	if theirs >= b.stack {
		b.ids = append(b.ids, id+":c")
		b.p.Terminals++
		b.lines = append(b.lines, callPath)
		b.p.AllinLines++
	} else {
		b.streetEnds(id+":c", callPath, st, o, i)
	}
	if bets < b.p.Tree.MaxBets && theirs < b.stack {
		for _, amt := range b.options(nil, raiseSizes, potNow, level, mine, theirs, left, bets) {
			o, i := next(amt, theirs)
			b.node(fmt.Sprintf("%s:b%d", id, amt), append(clone(path), amt), st, o, i, level, bets+1, !oopToAct)
		}
	}
}

// streetEnds: the street closed with a check behind or a call at oop == ip.
func (b *builder) streetEnds(id string, path []int, st, oop, ip int) {
	if st+1 == len(b.streets) {
		b.ids = append(b.ids, id)
		b.p.Terminals++
		b.lines = append(b.lines, path)
		return
	}
	// The card dealt is not in show_all_lines' ids: the closing action's id
	// is also the next street's first decision.
	b.node(id, path, st+1, oop, ip, oop, 0, true)
}

// options: the amounts (chips put in by the actor during the whole tree
// after acting) for bets (pcts of the pot) or raises (multiples of the bet
// faced), with the all-in rules; distinct and increasing.
func (b *builder) options(betPcts, raiseX []float64, potNow, level, mine, theirs, left, bets int) []int {
	t := b.p.Tree
	var out []int
	seen := map[int]bool{}
	add := func(street int, label string) {
		total := level + street
		allin := level + left
		if street >= left || float64(street-(mine-level)) > t.AllinThresholdPct/100*float64(allin-mine) {
			total = allin
			label = "all-in"
		}
		if total <= theirs || seen[total] {
			return
		}
		seen[total] = true
		b.p.sizesSeen[label] = true
		out = append(out, total)
	}
	for _, pct := range betPcts {
		amt := int(math.Round(pct / 100 * float64(potNow)))
		if amt < 1 {
			amt = 1
		}
		add(amt, fmt.Sprintf("bet %s%%", trim(pct)))
	}
	faced := theirs - level
	for _, x := range raiseX {
		add(int(math.Round(x*float64(faced))), fmt.Sprintf("raise %sx", trim(x)))
	}
	if left > 0 && float64(left) <= t.AllinBelowPots*float64(potNow) && (len(betPcts) > 0 || len(raiseX) > 0) {
		add(left, "all-in")
	}
	sort.Ints(out)
	return out
}

func trim(x float64) string { return strconv.FormatFloat(x, 'f', -1, 64) }

func clone(p []int) []int { return append([]int(nil), p...) }

// RakeText describes the rake of the tree, e.g. "5.5% capped at 40 chips".
func (s Spec) RakeText() string {
	if s.RakePct <= 0 {
		return "none"
	}
	return fmt.Sprintf("%s%% capped at %d chips", trim(s.RakePct), s.RakeCap)
}

// RakeCommand is the UPI command setting the rake of the tree.
func (s Spec) RakeCommand() string {
	if s.RakePct <= 0 {
		return "set_rake 0 0"
	}
	return fmt.Sprintf("set_rake %s %d", trim(s.RakePct/100), s.RakeCap)
}

// InfoLines: the #Key#Value lines written into the save (show_tree_info).
func (p *Plan) InfoLines() []string {
	s := p.Spec
	str := func(f []float64) string {
		var parts []string
		for _, x := range f {
			parts = append(parts, trim(x))
		}
		return strings.Join(parts, ",")
	}
	var b []string
	for _, c := range p.Board {
		b = append(b, c.String())
	}
	lines := []string{
		"#Type#NoLimit",
		"#Board#" + strings.Join(b, " "),
		"#Range0#" + strings.Join(strings.Fields(s.OOPRange), ""),
		"#Range1#" + strings.Join(strings.Fields(s.IPRange), ""),
		fmt.Sprintf("#Pot#%d", s.Pot),
		fmt.Sprintf("#EffectiveStacks#%d", s.Stack),
		fmt.Sprintf("#AllinThreshold#%s", trim(p.Tree.AllinThresholdPct)),
		fmt.Sprintf("#MaxBetsPerStreet#%d", p.Tree.MaxBets),
	}
	if s.RakePct > 0 {
		lines = append(lines, "#Rake.Enabled#True",
			"#Rake.Fraction#"+trim(s.RakePct/100),
			fmt.Sprintf("#Rake.Cap#%d", s.RakeCap))
	} else {
		lines = append(lines, "#Rake.Enabled#False")
	}
	lines = append(lines,
		"#CreatedBy#aderugy-desktop (Claude)")
	names := map[string]*Street{"Flop": p.Tree.Flop, "Turn": p.Tree.Turn, "River": p.Tree.River}
	for _, st := range p.Streets {
		name := strings.ToUpper(st[:1]) + st[1:]
		cfg := names[name]
		lines = append(lines,
			fmt.Sprintf("#%sConfig.BetSize#%s", name, str(cfg.OOPBets)),
			fmt.Sprintf("#%sConfig.RaiseSize#%s", name, str(cfg.OOPRaises)),
			fmt.Sprintf("#%sConfigIP.BetSize#%s", name, str(cfg.IPBets)),
			fmt.Sprintf("#%sConfigIP.RaiseSize#%s", name, str(cfg.IPRaises)))
	}
	return lines
}
