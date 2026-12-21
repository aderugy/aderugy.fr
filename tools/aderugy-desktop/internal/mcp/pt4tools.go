package mcp

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// PokerTracker 4 tools: Claude searches the user's hands with SQL (read-only)
// and links them to the app's replayer.

// SiteReplayerURL is the site's replayer; the hand's id_hand goes at the end.
const SiteReplayerURL = "https://aderugy.fr/poker/replayer/"

// replayerURL: the link that opens hands in the app's Replayer page
// (bridge/replay.go), id_hand or several separated by commas at the end.
func (t *Tools) replayerURL() string { return t.Base + "/replay/" }

// appURL stands for the running app's address in the tools' descriptions
// (List fills it in: the port is a setting).
const appURL = "{app}"

const pt4Schema = `PokerTracker 4 database (PostgreSQL 16), cash games on Winamax and Betclic (the site: player.id_site / cash_hand_summary.id_site → lookup_sites.site_name, ILIKE '%betclic%'). Main tables:
- cash_hand_summary h (one row per hand): id_hand, hand_no (the room's hand number), id_site, id_limit, id_table, date_played (Europe/Paris wall time, not UTC), cnt_players, cnt_players_f/t/r (players seeing flop/turn/river), card_1…card_5 (board), amt_pot, amt_rake, str_aggressors_p/f/t/r and str_actors_p/f/t/r (positions in action order), flg_tag.
- cash_hand_player_statistics s (one row per player per hand): id_hand, id_player, date_played, id_limit, position (0 BTN, 1 CO, 2 MP, 3 EP…, 9 SB, 8 BB), cnt_players_lookup_position, holecard_1, holecard_2 (0 = unknown), amt_won (money; divide by cash_limit.amt_bb for bb), amt_bet_ttl, amt_before (stack), val_equity, flg_vpip, flg_p_first_raise, flg_p_3bet, flg_p_4bet, flg_p_fold, flg_f_saw, flg_t_saw, flg_r_saw, flg_showdown, flg_won_hand, flg_f_cbet, flg_f_bet, flg_f_check_raise, enum_allin, id_action_p/f/t/r (→ lookup_actions.action, e.g. 'R', 'C', 'XC', 'RF', 'B', 'XR').
- player (id_player, player_name, id_site). The user's accounts: aderugx and aderugy.
- cash_limit (id_limit, limit_name e.g. 'NL50', amt_sb, amt_bb, limit_currency). cash_table (id_table, table_name).
- lookup_positions (cnt_players, position, description 'BTN'/'SB'/…). lookup_actions (id_action, action).
- cash_hand_histories (id_hand, history): the original hand history text.
- Hand tags: lookup_tags (id_tag, tag, enum_type 'H') and tags (id_x = id_hand, enum_type 'H', id_tag, flg_tournament false).
- Cards (holecard_*, card_*): 1…52 = rank + 13 × suit, rank 1 = 2 … 13 = A, suits in blocks of 13: clubs, diamonds, hearts, spades. E.g. As = 52, Ah = 39, Kd = 25, 2c = 1. A pocket pair: (holecard_1 - 1) % 13 = (holecard_2 - 1) % 13; suited: (holecard_1 - 1) / 13 = (holecard_2 - 1) / 13.
Not sure of a column? SELECT column_name, data_type FROM information_schema.columns WHERE table_name = '…'.`

func init() {
	defs = append(defs,
		toolDef{
			Name:  "pt4_query",
			Title: "Search PokerTracker hands (SQL)",
			Description: "Runs ONE read-only SELECT on the user's PokerTracker 4 database (about 400k cash hands) and returns the rows (100 by default, at most 500). " +
				"Use it to find hands matching a request, then give the user each hand's replayer link, " + appURL + "/replay/<id_hand> (it opens in the app), and for several hands one more link that opens them all as a list: " + appURL + "/replay/<id>,<id>,<id>. " +
				"Always select h.id_hand (or s.id_hand). Keep results small: filter, ORDER BY and LIMIT in SQL; 30 s timeout.\n\n" + pt4Schema,
			InputSchema: obj(map[string]any{
				"sql": map[string]any{"type": "string", "description": "One SELECT (or WITH … SELECT), no ';' inside"},
				"max": map[string]any{"type": "integer", "description": "Rows to return (default 100, max 500)"},
			}, "sql"),
			run: (*Tools).pt4Query,
		},
		toolDef{
			Name:  "pt4_hand",
			Title: "Read a PokerTracker hand",
			Description: "One cash hand from PokerTracker 4, by id_hand (or by Winamax's hand number): stake, table, date, each player's position, known hole cards and result, " +
				"PT4 tags, the original hand history text, and its replayer links (replayer opens it in the app, replayerWeb on aderugy.fr).",
			InputSchema: obj(map[string]any{
				"id":     map[string]any{"type": "integer", "description": "PT4's id_hand"},
				"handNo": map[string]any{"type": "string", "description": "Or the room's hand number (cash_hand_summary.hand_no; Betclic's is a 26-character id)"},
			}),
			run: (*Tools).pt4Hand,
		},
	)
}

func (t *Tools) pt4Query(ctx context.Context, args map[string]any) (any, error) {
	if err := need(args, "sql"); err != nil {
		return nil, err
	}
	max := 0
	if m, ok := args["max"].(float64); ok {
		max = int(m)
	}
	var r struct {
		Columns   []string    `json:"columns"`
		Rows      [][]*string `json:"rows"`
		Truncated bool        `json:"truncated"`
		Ms        int64       `json:"ms"`
	}
	if err := t.post(ctx, "/pt4/sql", map[string]any{"sql": str(args, "sql"), "max": max}, &r); err != nil {
		return nil, err
	}
	// Rows as compact text lines: far fewer tokens than JSON objects.
	var b strings.Builder
	b.WriteString(strings.Join(r.Columns, " | "))
	b.WriteByte('\n')
	for _, row := range r.Rows {
		for i, v := range row {
			if i > 0 {
				b.WriteString(" | ")
			}
			if v == nil {
				b.WriteString("NULL")
			} else {
				b.WriteString(strings.ReplaceAll(*v, "\n", " "))
			}
		}
		b.WriteByte('\n')
	}
	out := map[string]any{"rows": len(r.Rows), "ms": r.Ms, "result": b.String()}
	if r.Truncated {
		out["truncated"] = fmt.Sprintf("more than %d rows: only the first ones are shown; narrow the query or raise max", len(r.Rows))
	}
	return out, nil
}

func (t *Tools) pt4Hand(ctx context.Context, args map[string]any) (any, error) {
	q := url.Values{}
	if id, ok := args["id"].(float64); ok && id > 0 {
		q.Set("id", strconv.FormatInt(int64(id), 10))
	} else if no := str(args, "handNo"); no != "" {
		q.Set("no", no)
	} else {
		return nil, fmt.Errorf("id or handNo is required")
	}
	var h struct {
		ID      int64   `json:"id"`
		HandNo  string  `json:"handNo"`
		Site    string  `json:"site"`
		Played  string  `json:"played"`
		Limit   string  `json:"limit"`
		BB      float64 `json:"bb"`
		Table   string  `json:"table"`
		Players []struct {
			Name     string  `json:"name"`
			Position string  `json:"position"`
			Cards    []int   `json:"cards"`
			Won      float64 `json:"won"`
		} `json:"players"`
		Tags []struct {
			Name string `json:"name"`
		} `json:"tags"`
		History string `json:"history"`
	}
	if err := t.get(ctx, "/pt4/hand", q, &h); err != nil {
		return nil, err
	}
	players := make([]map[string]any, 0, len(h.Players))
	for _, p := range h.Players {
		m := map[string]any{"name": p.Name, "position": p.Position, "won": p.Won}
		if h.BB > 0 {
			m["wonBb"] = round(p.Won/h.BB, 2)
		}
		if len(p.Cards) > 0 {
			cs := make([]string, len(p.Cards))
			for i, c := range p.Cards {
				cs[i] = CardName(c)
			}
			m["cards"] = strings.Join(cs, "")
		}
		players = append(players, m)
	}
	tags := make([]string, 0, len(h.Tags))
	for _, g := range h.Tags {
		tags = append(tags, g.Name)
	}
	return map[string]any{
		"id": h.ID, "handNo": h.HandNo, "site": h.Site, "played": h.Played, "limit": h.Limit, "bb": h.BB, "table": h.Table,
		"players": players, "tags": tags, "history": h.History,
		"replayer": t.replayerURL() + strconv.FormatInt(h.ID, 10), "replayerWeb": SiteReplayerURL + strconv.FormatInt(h.ID, 10),
	}, nil
}

// CardName: PT4's 1…52 → "As", "Td"… ("?" if out of range).
func CardName(c int) string {
	if c < 1 || c > 52 {
		return "?"
	}
	return string("23456789TJQKA"[(c-1)%13]) + string("cdhs"[(c-1)/13])
}
