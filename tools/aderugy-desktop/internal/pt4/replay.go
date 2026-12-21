package pt4

// One hand for the site's replayer (/poker/replayer/<id_hand>), and read-only
// SQL for Claude (the MCP's pt4_query).
//
// PT4 keeps each imported hand's original text, as the room wrote it, in
// cash_hand_histories(id_hand, history). The site parses that text: this file
// only adds what PT4 knows on top (stake, positions, every known hole card,
// results, tags).

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// HandPlayer is one player's row of the hand (cash_hand_player_statistics).
type HandPlayer struct {
	ID       int64   `json:"id"`
	Name     string  `json:"name"`
	Position string  `json:"position"` // "BTN", "SB"… ("" if unknown)
	Cards    []int   `json:"cards"`    // 1…52 (see tags.go), empty when unknown
	Won      float64 `json:"won"`      // in money
}

// HandRecord is a cash hand with its original hand history.
type HandRecord struct {
	ID      int64        `json:"id"`
	HandNo  string       `json:"handNo"`
	Site    string       `json:"site"`
	Played  string       `json:"played"` // date_played, wall time as stored
	Limit   string       `json:"limit"`
	BB      float64      `json:"bb"`
	Table   string       `json:"table"`
	Players []HandPlayer `json:"players"`
	Tags    []HandTag    `json:"tags"`
	History string       `json:"history"` // "" if PT4 didn't keep it
	Prev    int64        `json:"prev"`    // previous / next hand at the same table (0 = none)
	Next    int64        `json:"next"`
}

var handNoRe = regexp.MustCompile(`^[0-9A-Za-z._-]{1,64}$`)

// winamaxID is Winamax's HandId as its histories write it, "20382316-165-1733482507";
// PT4 stores it as hand_no "20382316000165" (table id, then the hand's number on
// six digits).
var winamaxID = regexp.MustCompile(`^(\d+)-(\d+)-\d+$`)

// NormalizeHandNo turns a hand number as the room writes it into PT4's hand_no.
func NormalizeHandNo(no string) string {
	no = strings.TrimPrefix(strings.TrimSpace(no), "#")
	if m := winamaxID.FindStringSubmatch(no); m != nil {
		if n, err := strconv.Atoi(m[2]); err == nil && n < 1000000 {
			return fmt.Sprintf("%s%06d", m[1], n)
		}
	}
	return no
}

// Hand reads one cash hand by PT4's id_hand, or by the room's hand number
// (hand_no, or Winamax's HandId as its histories write it) when id is 0.
func (s *Service) Hand(id int64, handNo string) (*HandRecord, error) {
	where := ""
	switch {
	case id > 0:
		where = "h.id_hand = " + strconv.FormatInt(id, 10)
	case handNoRe.MatchString(NormalizeHandNo(handNo)):
		where = "h.hand_no = " + Literal(NormalizeHandNo(handNo))
	default:
		return nil, ErrNoHand
	}
	r, err := s.query(`SELECT h.id_hand, h.hand_no, coalesce(ls.site_name, ''), to_char(h.date_played, 'YYYY-MM-DD"T"HH24:MI:SS'),
  coalesce(l.limit_name, ''), coalesce(l.amt_bb, 0), coalesce(tb.table_name, ''), coalesce(hh.history, ''),
  coalesce((SELECT max(p.id_hand) FROM cash_hand_summary p WHERE p.id_table = h.id_table AND p.id_hand < h.id_hand
            AND p.date_played > h.date_played - interval '1 day'), 0),
  coalesce((SELECT min(n.id_hand) FROM cash_hand_summary n WHERE n.id_table = h.id_table AND n.id_hand > h.id_hand
            AND n.date_played < h.date_played + interval '1 day'), 0)
FROM cash_hand_summary h
LEFT JOIN lookup_sites ls ON ls.id_site = h.id_site
LEFT JOIN cash_limit l ON l.id_limit = h.id_limit
LEFT JOIN cash_table tb ON tb.id_table = h.id_table
LEFT JOIN cash_hand_histories hh ON hh.id_hand = h.id_hand
WHERE ` + where + `
ORDER BY h.id_hand DESC LIMIT 1`)
	if err != nil {
		return nil, err
	}
	if len(r.Values) == 0 {
		return nil, ErrNoHand
	}
	v := r.Values[0]
	h := &HandRecord{ID: atoi(v[0]), HandNo: string(v[1]), Site: string(v[2]), Played: string(v[3]), Limit: string(v[4]),
		BB: atof(v[5]), Table: string(v[6]), History: string(v[7]), Prev: atoi(v[8]), Next: atoi(v[9])}
	hid := strconv.FormatInt(h.ID, 10)

	r, err = s.query(`SELECT s.id_player, p.player_name, coalesce(lp.description, ''),
  coalesce(s.holecard_1, 0), coalesce(s.holecard_2, 0), coalesce(s.holecard_3, 0), coalesce(s.holecard_4, 0),
  coalesce(s.amt_won, 0)
FROM cash_hand_player_statistics s
JOIN player p ON p.id_player = s.id_player
LEFT JOIN lookup_positions lp ON lp.cnt_players = s.cnt_players_lookup_position AND lp.position = s.position
WHERE s.id_hand = ` + hid + `
ORDER BY s.id_player`)
	if err != nil {
		return nil, err
	}
	h.Players = make([]HandPlayer, 0, len(r.Values))
	for _, v := range r.Values {
		p := HandPlayer{ID: atoi(v[0]), Name: string(v[1]), Position: string(v[2]), Cards: []int{}, Won: atof(v[7])}
		for _, c := range v[3:7] {
			if n := int(atoi(c)); ValidCard(n) {
				p.Cards = append(p.Cards, n)
			}
		}
		h.Players = append(h.Players, p)
	}

	r, err = s.query(`SELECT t.id_tag, t.tag, coalesce(t.icon, '') FROM tags g JOIN lookup_tags t ON t.id_tag = g.id_tag
WHERE g.id_x = ` + hid + ` AND g.enum_type = 'H' AND NOT g.flg_tournament ORDER BY lower(t.tag)`)
	if err != nil {
		return nil, err
	}
	h.Tags = make([]HandTag, 0, len(r.Values))
	for _, v := range r.Values {
		h.Tags = append(h.Tags, HandTag{ID: atoi(v[0]), Name: string(v[1]), Icon: string(v[2])})
	}
	return h, nil
}

/* ------------------------------------------------- a list of hands at once */

// MaxHandList is how many hands one list can hold.
const MaxHandList = 500

// heroAccounts: the user's own players (lower case).
const heroAccounts = "'aderugx', 'aderugy'"

// HandSummary is one line of the replayer's list of hands.
type HandSummary struct {
	Ref      string  `json:"ref"` // as asked for
	ID       int64   `json:"id"`
	HandNo   string  `json:"handNo"`
	Played   string  `json:"played"`
	Limit    string  `json:"limit"`
	BB       float64 `json:"bb"`
	Position string  `json:"position"` // the user's, "" if they weren't dealt in
	Cards    []int   `json:"cards"`    // the user's, 1…52
	Won      float64 `json:"won"`      // the user's result, in money
	Board    []int   `json:"board"`
}

var idHand = regexp.MustCompile(`^\d{1,10}$`)

// ValidHandRef: an id_hand (up to 10 digits) or a room's hand number.
func ValidHandRef(ref string) bool { return handNoRe.MatchString(ref) }

// HandList reads the summary of up to MaxHandList hands, each given by PT4's
// id_hand or by the room's hand number, in the order asked. Hands PT4 doesn't
// have are left out.
func (s *Service) HandList(refs []string) ([]HandSummary, error) {
	if len(refs) > MaxHandList {
		return nil, fmt.Errorf("at most %d hands", MaxHandList)
	}
	var ids, nos []string
	for _, ref := range refs {
		switch {
		case idHand.MatchString(ref):
			ids = append(ids, ref+"::bigint")
		case ValidHandRef(ref):
			nos = append(nos, Literal(NormalizeHandNo(ref)))
		}
	}
	var where []string
	if len(ids) > 0 {
		where = append(where, "h.id_hand IN ("+strings.Join(ids, ", ")+")")
	}
	if len(nos) > 0 {
		where = append(where, "h.hand_no IN ("+strings.Join(nos, ", ")+")")
	}
	if len(where) == 0 {
		return []HandSummary{}, nil
	}
	r, err := s.query(`SELECT h.id_hand, h.hand_no, to_char(h.date_played, 'YYYY-MM-DD"T"HH24:MI:SS'),
  coalesce(l.limit_name, ''), coalesce(l.amt_bb, 0), coalesce(lp.description, ''),
  coalesce(s.holecard_1, 0), coalesce(s.holecard_2, 0), coalesce(s.amt_won, 0),
  coalesce(h.card_1, 0), coalesce(h.card_2, 0), coalesce(h.card_3, 0), coalesce(h.card_4, 0), coalesce(h.card_5, 0)
FROM cash_hand_summary h
LEFT JOIN cash_limit l ON l.id_limit = h.id_limit
LEFT JOIN cash_hand_player_statistics s ON s.id_hand = h.id_hand
  AND s.id_player IN (SELECT id_player FROM player WHERE lower(player_name) IN (` + heroAccounts + `))
LEFT JOIN lookup_positions lp ON lp.cnt_players = s.cnt_players_lookup_position AND lp.position = s.position
WHERE ` + strings.Join(where, " OR ") + `
ORDER BY h.id_hand DESC`)
	if err != nil {
		return nil, err
	}
	byID, byNo := map[string]HandSummary{}, map[string]HandSummary{}
	for _, v := range r.Values {
		h := HandSummary{ID: atoi(v[0]), HandNo: string(v[1]), Played: string(v[2]), Limit: string(v[3]), BB: atof(v[4]),
			Position: string(v[5]), Cards: cardList(v[6:8]), Won: atof(v[8]), Board: cardList(v[9:14])}
		byID[string(v[0])] = h
		// The latest hand first, as Hand does when a number is there twice.
		if _, dup := byNo[h.HandNo]; !dup {
			byNo[h.HandNo] = h
		}
	}
	out := make([]HandSummary, 0, len(refs))
	for _, ref := range refs {
		var h HandSummary
		var ok bool
		if idHand.MatchString(ref) {
			n, _ := strconv.ParseInt(ref, 10, 64)
			h, ok = byID[strconv.FormatInt(n, 10)]
		} else {
			h, ok = byNo[NormalizeHandNo(ref)]
		}
		if ok {
			h.Ref = ref
			out = append(out, h)
		}
	}
	return out, nil
}

func cardList(vs [][]byte) []int {
	out := []int{}
	for _, c := range vs {
		if n := int(atoi(c)); ValidCard(n) {
			out = append(out, n)
		}
	}
	return out
}

/* ------------------------------------------------------- read-only SQL */

// QueryResult is what ReadOnly returns: column names and text values (nil =
// NULL), at most the limit asked for; Truncated when there were more.
type QueryResult struct {
	Columns   []string    `json:"columns"`
	Rows      [][]*string `json:"rows"`
	Truncated bool        `json:"truncated"`
	Millis    int64       `json:"ms"`
}

var ErrNotSelect = errors.New("only one SELECT (or WITH … SELECT) statement, without ';' inside")

var selectStart = regexp.MustCompile(`(?is)^\s*(select|with|values|table)\b`)

// ReadOnly runs one SELECT for Claude in a READ ONLY transaction that is
// always rolled back, with a statement timeout, wrapped as a subquery so at
// most maxRows (≤ 500) come back. Whatever the role may write (notes, tags),
// this can't: PostgreSQL refuses any write in a read-only transaction, and a
// data-modifying WITH isn't allowed in a subquery.
func (s *Service) ReadOnly(sql string, maxRows int, timeout time.Duration) (*QueryResult, error) {
	sql = strings.TrimSpace(sql)
	sql = strings.TrimSpace(strings.TrimRight(sql, "; \t\r\n"))
	if sql == "" || strings.Contains(sql, ";") || !selectStart.MatchString(sql) || strings.ContainsRune(sql, 0) {
		return nil, ErrNotSelect
	}
	if maxRows <= 0 || maxRows > 500 {
		maxRows = 100
	}
	if timeout <= 0 || timeout > 2*time.Minute {
		timeout = 30 * time.Second
	}
	t0 := time.Now()
	var res *QueryResult
	err := s.withConn(func(c *Conn) error {
		q := func(sql string, d time.Duration) (*Rows, error) { return c.Query(sql, d) }
		if _, err := q("BEGIN READ ONLY", 10*time.Second); err != nil {
			return err
		}
		defer func() { _, _ = q("ROLLBACK", 10*time.Second) }()
		ms := strconv.FormatInt(timeout.Milliseconds(), 10)
		if _, err := q("SET LOCAL statement_timeout = "+ms, 10*time.Second); err != nil {
			return err
		}
		r, err := q("SELECT * FROM (\n"+sql+"\n) claude_q LIMIT "+strconv.Itoa(maxRows+1), timeout+10*time.Second)
		if err != nil {
			return err
		}
		res = &QueryResult{Columns: r.Columns, Rows: make([][]*string, 0, len(r.Values))}
		for i, v := range r.Values {
			if i == maxRows {
				res.Truncated = true
				break
			}
			row := make([]*string, len(v))
			for j, b := range v {
				if b != nil {
					x := string(b)
					row[j] = &x
				}
			}
			res.Rows = append(res.Rows, row)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if res == nil {
		return nil, fmt.Errorf("no result")
	}
	res.Millis = time.Since(t0).Milliseconds()
	return res, nil
}
