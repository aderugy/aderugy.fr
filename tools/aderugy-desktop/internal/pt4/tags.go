package pt4

// PokerTracker 4 hand tags, for the window's Hands page: hands noted during a
// session by their exact hole cards are found again in PT4 afterwards and
// tagged with PT4's own tags.
//
//	lookup_tags(id_tag, enum_type, tag, icon)        enum_type 'H' = hand tags
//	tags(id_x, enum_type, flg_tournament, id_tag, flg_auto)
//	                                                 id_x = id_hand for 'H'
//	cash_hand_summary.flg_tag                        true while a hand has a tag
//	                                                 (PT4 shows its icon from it)
//
// Hole cards (holecard_1, holecard_2) are 1…52: rank + 13 × suit, rank 1 = 2
// … 13 = A, suits clubs, diamonds, hearts, spades. The page does the
// conversion; this file takes the numbers.
//
// Writes need, on top of the read-only grants:
//
//	GRANT INSERT, DELETE ON public.tags TO aderugy_ro;
//	GRANT UPDATE (flg_tag) ON public.cash_hand_summary TO aderugy_ro;
//
// Only SetHandTag opens a READ WRITE transaction, and it only touches the
// hand's rows in `tags` and that hand's flg_tag.

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type HandTag struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	Icon string `json:"icon"` // PT4's icon file, e.g. "tag_blue.png"
}

// HandTags lists PT4's hand tags, by name.
func (s *Service) HandTags() ([]HandTag, error) {
	r, err := s.query("SELECT id_tag, tag, coalesce(icon, '') FROM lookup_tags WHERE enum_type = 'H' ORDER BY lower(tag), id_tag")
	if err != nil {
		return nil, err
	}
	out := make([]HandTag, 0, len(r.Values))
	for _, v := range r.Values {
		out = append(out, HandTag{ID: atoi(v[0]), Name: string(v[1]), Icon: string(v[2])})
	}
	return out, nil
}

// FoundHand is a cash hand where a player held the cards asked for.
type FoundHand struct {
	ID       int64   `json:"id"`
	HandNo   string  `json:"handNo"`
	Played   string  `json:"played"` // date_played as PT4 stores it, "2026-12-09T22:20:30"
	Limit    string  `json:"limit"`
	BB       float64 `json:"bb"`
	Table    string  `json:"table"`
	Player   string  `json:"player"`
	Position string  `json:"position"` // "BTN", "SB"… ("" if unknown)
	Cards    [2]int  `json:"cards"`
	Won      float64 `json:"won"` // in money; Won / BB for big blinds
	Tags     []int64 `json:"tags"`
}

var wallTime = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$`)

// ValidCard: 1…52.
func ValidCard(c int) bool { return c >= 1 && c <= 52 }

// FindHands returns the cash hands where a player held exactly c1 c2 (either
// order) within ±window of at, nearest first. at is a wall time,
// "YYYY-MM-DDTHH:MM[:SS]", compared to date_played as stored.
func (s *Service) FindHands(c1, c2 int, at string, window time.Duration, limit int) ([]FoundHand, error) {
	if !ValidCard(c1) || !ValidCard(c2) || c1 == c2 {
		return nil, fmt.Errorf("bad cards %d %d", c1, c2)
	}
	if !wallTime.MatchString(at) {
		return nil, fmt.Errorf("bad time %q", at)
	}
	if window <= 0 || window > 7*24*time.Hour {
		return nil, fmt.Errorf("bad window %v", window)
	}
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	t := "'" + strings.Replace(at, "T", " ", 1) + "'::timestamp"
	w := "interval '" + strconv.FormatInt(int64(window/time.Second), 10) + " seconds'"
	a, b := strconv.Itoa(c1), strconv.Itoa(c2)
	r, err := s.query(`SELECT s.id_hand, h.hand_no, to_char(s.date_played, 'YYYY-MM-DD"T"HH24:MI:SS'),
  coalesce(l.limit_name, ''), coalesce(l.amt_bb, 0), coalesce(tb.table_name, ''), p.player_name,
  coalesce(lp.description, ''), s.holecard_1, s.holecard_2, coalesce(s.amt_won, 0),
  coalesce((SELECT string_agg(g.id_tag::text, ',' ORDER BY g.id_tag) FROM tags g
            WHERE g.id_x = s.id_hand AND g.enum_type = 'H' AND NOT g.flg_tournament), '')
FROM cash_hand_player_statistics s
JOIN cash_hand_summary h ON h.id_hand = s.id_hand
JOIN player p ON p.id_player = s.id_player
LEFT JOIN cash_limit l ON l.id_limit = h.id_limit
LEFT JOIN cash_table tb ON tb.id_table = h.id_table
LEFT JOIN lookup_positions lp ON lp.cnt_players = s.cnt_players_lookup_position AND lp.position = s.position
WHERE s.date_played BETWEEN ` + t + ` - ` + w + ` AND ` + t + ` + ` + w + `
  AND ((s.holecard_1 = ` + a + ` AND s.holecard_2 = ` + b + `) OR (s.holecard_1 = ` + b + ` AND s.holecard_2 = ` + a + `))
  AND coalesce(s.holecard_3, 0) = 0
ORDER BY abs(extract(epoch FROM s.date_played - ` + t + `)), s.id_hand
LIMIT ` + strconv.Itoa(limit))
	if err != nil {
		return nil, err
	}
	out := make([]FoundHand, 0, len(r.Values))
	for _, v := range r.Values {
		f := FoundHand{ID: atoi(v[0]), HandNo: string(v[1]), Played: string(v[2]), Limit: string(v[3]), BB: atof(v[4]),
			Table: string(v[5]), Player: string(v[6]), Position: string(v[7]),
			Cards: [2]int{int(atoi(v[8])), int(atoi(v[9]))}, Won: atof(v[10]), Tags: parseIDs(string(v[11]))}
		out = append(out, f)
	}
	return out, nil
}

func parseIDs(s string) []int64 {
	out := []int64{}
	for _, p := range strings.Split(s, ",") {
		if n, err := strconv.ParseInt(p, 10, 64); err == nil {
			out = append(out, n)
		}
	}
	return out
}

var ErrNoHand = errors.New("no such hand in the PT4 database")
var ErrNoTag = errors.New("no such hand tag in PT4")

// SetHandTag adds (on) or removes a tag from a cash hand, keeps the hand's
// flg_tag in step, and returns the hand's tags afterwards. Idempotent.
func (s *Service) SetHandTag(hand, tag int64, on bool) ([]int64, error) {
	if hand <= 0 || tag <= 0 {
		return nil, ErrNoHand
	}
	h, g := strconv.FormatInt(hand, 10), strconv.FormatInt(tag, 10)
	var tags []int64
	err := s.withConn(func(c *Conn) error {
		q := func(sql string) (*Rows, error) { return c.Query(sql, 10*time.Second) }
		if _, err := q("BEGIN READ WRITE"); err != nil {
			return err
		}
		ok := false
		defer func() {
			if !ok {
				_, _ = q("ROLLBACK")
			}
		}()
		r, err := q("SELECT 1 FROM cash_hand_summary WHERE id_hand = " + h)
		if err != nil {
			return err
		}
		if len(r.Values) == 0 {
			return ErrNoHand
		}
		r, err = q("SELECT 1 FROM lookup_tags WHERE enum_type = 'H' AND id_tag = " + g)
		if err != nil {
			return err
		}
		if len(r.Values) == 0 {
			return ErrNoTag
		}
		// Serialises with PT4 (and a second click) on this table.
		if _, err := q("LOCK TABLE tags IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return err
		}
		where := "id_x = " + h + " AND enum_type = 'H' AND NOT flg_tournament"
		if on {
			_, err = q(`INSERT INTO tags (id_x, enum_type, flg_tournament, id_tag, flg_auto)
SELECT ` + h + `, 'H', false, ` + g + `, false
WHERE NOT EXISTS (SELECT 1 FROM tags WHERE ` + where + ` AND id_tag = ` + g + `)`)
		} else {
			_, err = q("DELETE FROM tags WHERE " + where + " AND id_tag = " + g)
		}
		if err != nil {
			return err
		}
		r, err = q("SELECT id_tag FROM tags WHERE " + where + " ORDER BY id_tag")
		if err != nil {
			return err
		}
		tags = []int64{}
		for _, v := range r.Values {
			tags = append(tags, atoi(v[0]))
		}
		flag := "false"
		if len(tags) > 0 {
			flag = "true"
		}
		if _, err := q("UPDATE cash_hand_summary SET flg_tag = " + flag + " WHERE id_hand = " + h + " AND flg_tag IS DISTINCT FROM " + flag); err != nil {
			return err
		}
		if _, err := q("COMMIT"); err != nil {
			return err
		}
		ok = true
		return nil
	})
	return tags, err
}
