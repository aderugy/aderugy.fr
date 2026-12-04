package mcp

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// node is bridge.NodeInfo as the API sends it.
type node struct {
	ID       string   `json:"id"`
	Type     string   `json:"type"`
	Player   string   `json:"player"`
	Last     string   `json:"last"`
	Board    []string `json:"board"`
	Pot      pot      `json:"pot"`
	Children int      `json:"children"`
	Flags    []string `json:"flags"`
	Solved   bool     `json:"solved"`
}

// pot: chips put in by each player during the whole hand, and the pot at the
// start of the tree.
type pot struct {
	OOP   float64 `json:"oop"`
	IP    float64 `json:"ip"`
	Start float64 `json:"start"`
}

func (p pot) total() float64 { return p.OOP + p.IP + p.Start }

// vec is a solver vector; null (a combo out of range) becomes NaN.
type vec []float64

func (v *vec) UnmarshalJSON(b []byte) error {
	var raw []*float64
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	out := make(vec, len(raw))
	for i, x := range raw {
		if x == nil {
			out[i] = math.NaN()
		} else {
			out[i] = *x
		}
	}
	*v = out
	return nil
}

func (v vec) sum() float64 {
	s := 0.0
	for _, x := range v {
		if !math.IsNaN(x) {
			s += x
		}
	}
	return s
}

func round(x float64, digits int) float64 {
	if math.IsNaN(x) || math.IsInf(x, 0) {
		return 0
	}
	p := math.Pow(10, float64(digits))
	return math.Round(x*p) / p
}

// actionLabel names a child of decision n in words, with its size: bets as a
// share of the pot, raises as a share of the pot after calling.
func actionLabel(n node, child node) string {
	mine, theirs := n.Pot.OOP, n.Pot.IP
	if n.Player == "IP" {
		mine, theirs = theirs, mine
	}
	toCall := theirs - mine
	potNow := n.Pot.total()
	last := child.Last
	switch {
	case last == "f":
		return "fold"
	case last == "c" && toCall > 0:
		return "call " + num(toCall)
	case last == "c":
		return "check"
	case strings.HasPrefix(last, "b"):
		total, err := strconv.ParseFloat(last[1:], 64)
		if err != nil {
			return last
		}
		added := total - mine
		if toCall <= 0 {
			return fmt.Sprintf("bet %s (%s%% pot)", num(added), num(round(100*added/potNow, 0)))
		}
		raise := added - toCall
		pct := num(round(100*raise/(potNow+toCall), 0))
		if firstRaiseOfStreet(n.ID) {
			// The player has put nothing in on this street: the raise is
			// added / bet, as PioSOLVER's tree builder counts it (3x, 4x…).
			return fmt.Sprintf("raise to %s in the hand (%sx the bet, %s%% of the pot after calling)",
				num(total), num(round(added/toCall, 2)), pct)
		}
		return fmt.Sprintf("raise to %s in the hand (+%s, %s%% of the pot after calling)", num(total), num(added), pct)
	}
	return last
}

// firstRaiseOfStreet: since the street began (the last dealt card, or the
// root), exactly one bet was made — the one the player to act faces.
func firstRaiseOfStreet(id string) bool {
	toks := strings.Split(id, ":")
	bets := 0
	for i := len(toks) - 1; i >= 1; i-- {
		t := toks[i]
		if len(t) == 2 && rankValue(t[0]) >= 0 && strings.IndexByte("cdhs", t[1]) >= 0 {
			break
		}
		if strings.HasPrefix(t, "b") {
			bets++
		}
	}
	return bets == 1
}

func num(x float64) string { return strconv.FormatFloat(round(x, 2), 'f', -1, 64) }

// describeNode: a node and its children in words (no vectors).
func describeNode(n node, kids []node) map[string]any {
	out := map[string]any{
		"id":    n.ID,
		"type":  n.Type,
		"board": strings.Join(n.Board, " "),
		"pot":   map[string]float64{"oop": n.Pot.OOP, "ip": n.Pot.IP, "start": n.Pot.Start, "total": n.Pot.total()},
	}
	if !n.Solved {
		out["solved"] = false
		out["note"] = "Not in the save (a river of a no_rivers save): reading it would make PioSOLVER re-solve it on the fly."
	}
	switch {
	case n.Player != "":
		out["toAct"] = n.Player
		var actions []map[string]any
		for _, k := range kids {
			actions = append(actions, map[string]any{"action": actionLabel(n, k), "id": k.ID})
		}
		out["actions"] = actions
	case n.Type == "SPLIT_NODE":
		var cards []string
		for _, k := range kids {
			cards = append(cards, k.Last)
		}
		out["cardsDealt"] = cards
		out["note"] = fmt.Sprintf("Chance node: %d cards, each a child id %s:<card>", len(cards), n.ID)
	case n.Type == "END_NODE":
		out["note"] = "End of the hand (fold, showdown or all-in)."
	default:
		var ids []string
		for _, k := range kids {
			ids = append(ids, k.ID)
		}
		out["children"] = ids
	}
	return out
}

// decision is /api/decision?stats=1.
type decision struct {
	File       string         `json:"file"`
	Node       node           `json:"node"`
	Children   []node         `json:"children"`
	Player     string         `json:"player"`
	Strategy   []vec          `json:"strategy"`
	Range      vec            `json:"range"`
	GlobalFreq *float64       `json:"globalFreq"`
	Stats      *decisionStats `json:"stats"`
}

type decisionStats struct {
	Unit          string   `json:"unit"`
	Equity        vec      `json:"equity"`
	EquityWeights vec      `json:"equityWeights"`
	EquityTotal   float64  `json:"equityTotal"`
	EV            vec      `json:"ev"`
	EVWeights     vec      `json:"evWeights"`
	ChildEV       []vec    `json:"childEv"` // one per action; null rows when unavailable
	Notes         []string `json:"notes"`
}

// weighted average of x by w over the indexes where both are defined and
// mask (if any) is positive, times mask.
func wavg(x, w, mask vec) (float64, bool) {
	num, den := 0.0, 0.0
	for i := range x {
		if i >= len(w) || math.IsNaN(x[i]) || math.IsNaN(w[i]) {
			continue
		}
		wi := w[i]
		if mask != nil {
			if i >= len(mask) || math.IsNaN(mask[i]) {
				continue
			}
			wi *= mask[i]
		}
		if wi <= 0 {
			continue
		}
		num += x[i] * wi
		den += wi
	}
	if den == 0 {
		return 0, false
	}
	return num / den, true
}

func summarise(d decision, hands []string, order []string) (map[string]any, error) {
	if len(d.Strategy) != len(d.Children) {
		return nil, fmt.Errorf("aderugy-desktop sent %d strategy rows for %d actions", len(d.Strategy), len(d.Children))
	}
	potNow := d.Node.Pot.total()
	combos := d.Range.sum()
	out := map[string]any{
		"file":        d.File,
		"id":          d.Node.ID,
		"board":       strings.Join(d.Node.Board, " "),
		"toAct":       d.Player,
		"pot":         potNow,
		"unit":        "chips",
		"rangeCombos": round(combos, 1),
	}
	if d.GlobalFreq != nil {
		out["reachedPct"] = round(100**d.GlobalFreq, 2)
	}
	actions := make([]map[string]any, len(d.Children))
	for a, k := range d.Children {
		inAction := 0.0
		for i, r := range d.Range {
			if i < len(d.Strategy[a]) && !math.IsNaN(r) && !math.IsNaN(d.Strategy[a][i]) {
				inAction += r * d.Strategy[a][i]
			}
		}
		act := map[string]any{"action": actionLabel(d.Node, k), "id": k.ID, "combos": round(inAction, 1)}
		if combos > 0 {
			act["frequencyPct"] = round(100*inAction/combos, 1)
		}
		actions[a] = act
	}
	if st := d.Stats; st != nil {
		rng := map[string]any{"equityPct": round(100*st.EquityTotal, 2)}
		if ev, ok := wavg(st.EV, st.EVWeights, nil); ok {
			rng["ev"] = round(ev, 2)
			if potNow > 0 {
				rng["evPctPot"] = round(100*ev/potNow, 1)
			}
		}
		out["range"] = rng
		for a := range actions {
			if a >= len(st.ChildEV) || st.ChildEV[a] == nil {
				continue
			}
			if ev, ok := wavg(st.ChildEV[a], st.EVWeights, d.Strategy[a]); ok {
				actions[a]["ev"] = round(ev, 2)
			}
		}
		if len(st.Notes) > 0 {
			out["notes"] = st.Notes
		}
	}
	out["actions"] = actions
	if !d.Node.Solved {
		out["note"] = "This node is not in the save: PioSOLVER re-solved it on the fly."
	}
	if len(hands) > 0 {
		detail, err := handDetail(d, hands, order)
		if err != nil {
			return nil, err
		}
		out["hands"] = detail
	}
	return out, nil
}

// handClass: "AsKh" → "AKo", "AhKh" → "AKs", "QsQd" → "QQ".
func handClass(combo string) string {
	if len(combo) != 4 {
		return ""
	}
	r1, s1, r2, s2 := combo[0], combo[1], combo[2], combo[3]
	if rankValue(r1) < rankValue(r2) {
		r1, s1, r2, s2 = r2, s2, r1, s1
	}
	if r1 == r2 {
		return string([]byte{r1, r2})
	}
	if s1 == s2 {
		return string([]byte{r1, r2, 's'})
	}
	return string([]byte{r1, r2, 'o'})
}

func rankValue(r byte) int { return strings.IndexByte("23456789TJQKA", r) }

// normaliseClass accepts "aks", "KAs", "qq" → "AKs", "QQ"; "" if not a class.
func normaliseClass(h string) string {
	h = strings.TrimSpace(h)
	if len(h) < 2 || len(h) > 3 {
		return ""
	}
	r1, r2 := strings.ToUpper(h[:1])[0], strings.ToUpper(h[1:2])[0]
	if rankValue(r1) < 0 || rankValue(r2) < 0 {
		return ""
	}
	if rankValue(r1) < rankValue(r2) {
		r1, r2 = r2, r1
	}
	if r1 == r2 {
		if len(h) == 3 {
			return ""
		}
		return string([]byte{r1, r2})
	}
	if len(h) != 3 {
		return ""
	}
	switch strings.ToLower(h[2:]) {
	case "s":
		return string([]byte{r1, r2, 's'})
	case "o":
		return string([]byte{r1, r2, 'o'})
	}
	return ""
}

func handDetail(d decision, hands []string, order []string) ([]map[string]any, error) {
	if len(order) != len(d.Range) {
		return nil, fmt.Errorf("hand order has %d combos, the range %d", len(order), len(d.Range))
	}
	var out []map[string]any
	for _, h := range hands {
		class := normaliseClass(h)
		if class == "" {
			out = append(out, map[string]any{"hand": h, "error": `not a hand class (use "QQ", "AKs" or "AKo")`})
			continue
		}
		var idx []int
		for i, c := range order {
			if handClass(c) == class {
				idx = append(idx, i)
			}
		}
		combos := 0.0
		for _, i := range idx {
			if !math.IsNaN(d.Range[i]) {
				combos += d.Range[i]
			}
		}
		row := map[string]any{"hand": class, "combosInRange": round(combos, 2)}
		if combos <= 0 {
			row["note"] = "not in the range here (folded earlier, or blocked by the board)"
			out = append(out, row)
			continue
		}
		mix := map[string]float64{}
		evs := map[string]float64{}
		for a, k := range d.Children {
			label := actionLabel(d.Node, k)
			in := 0.0
			for _, i := range idx {
				if !math.IsNaN(d.Range[i]) && !math.IsNaN(d.Strategy[a][i]) {
					in += d.Range[i] * d.Strategy[a][i]
				}
			}
			mix[label] = round(100*in/combos, 1)
			if st := d.Stats; st != nil && a < len(st.ChildEV) && st.ChildEV[a] != nil && in > 0 {
				x, w, s := pick(st.ChildEV[a], idx), pick(st.EVWeights, idx), pick(d.Strategy[a], idx)
				if ev, ok := wavg(x, w, s); ok {
					evs[label] = round(ev, 2)
				}
			}
		}
		row["actionPct"] = mix
		if len(evs) > 0 {
			row["evByAction"] = evs
		}
		if st := d.Stats; st != nil {
			if eq, ok := wavg(pick(st.Equity, idx), pick(st.EquityWeights, idx), nil); ok {
				row["equityPct"] = round(100*eq, 1)
			}
		}
		out = append(out, row)
	}
	return out, nil
}

func pick(v vec, idx []int) vec {
	out := make(vec, len(idx))
	for j, i := range idx {
		if i < len(v) {
			out[j] = v[i]
		} else {
			out[j] = math.NaN()
		}
	}
	return out
}
