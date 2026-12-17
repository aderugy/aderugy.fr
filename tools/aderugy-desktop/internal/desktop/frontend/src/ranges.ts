/**
 * Preflop charts for the Ranges page, built from the user's poker_ranges rows
 * (supabase/migrations/0034_poker_ranges.sql), read from aderugy.fr.
 *
 * A row is one action's range for one spot, in its folder ("grp"). Folders
 * become decisions, and the ranges of one spot and decision are shown
 * together on one grid:
 *
 *   OR             → Open      raise
 *   Call, 3bet     → vs open   call, 3bet
 *   C3bet, 4bet    → vs 3bet   call, 4bet
 *   C4bet, 5bet    → vs 4bet   call, 5bet
 *   CAI            → vs all-in call
 *
 * Ranges are in PokerStove/Flopzilla notation: AA, AKs, AKo, AK (both),
 * 99-66, A5s-A2s, KTs+, 77+, and weighted groups "[50]99,A5s-A3s[/50]" or
 * "[75%]AJo[/75%]" (also "[/75.00%]").
 */

import { GRID_HANDS, RANKS, handShape } from "@/lib/solver/cards";
import { betRamp, FOLD_COLOR, PASSIVE_COLOR } from "@/lib/solver/colors";

export const POSITIONS = ["UTG", "UTG1", "UTG2", "LJ", "HJ", "CO", "BTN", "SB", "BB"] as const;

export type RangeRow = {
  collection: string;
  grp: string;
  name: string;
  hero: string | null;
  villain: string | null;
  variant: string;
  range: string;
  sort: number;
};

export type RangeAction = { name: string; color: string; hands: Map<string, number> };
export type RangeChart = {
  collection: string;
  hero: string;
  villain: string | null;
  /** "Open", "vs open", "vs 3bet"… with the variant: "vs open · 3bet or fold". */
  situation: string;
  /** The folder's variant ("3bet or fold"), "" when there is none. */
  variant: string;
  /** 0 Open · 1 vs open · 2 vs 3bet · 3 vs 4bet · 4 vs all-in · 9 unknown folder. */
  order: number;
  actions: RangeAction[];
};
export type RangeBook = { charts: RangeChart[]; positions: string[]; collections: string[] };

const DECISIONS: Record<string, { decision: string; action: string; order: number }> = {
  or: { decision: "Open", action: "raise", order: 0 },
  call: { decision: "vs open", action: "call", order: 1 },
  "3bet": { decision: "vs open", action: "3bet", order: 1 },
  c3bet: { decision: "vs 3bet", action: "call", order: 2 },
  "4bet": { decision: "vs 3bet", action: "4bet", order: 2 },
  c4bet: { decision: "vs 4bet", action: "call", order: 3 },
  "5bet": { decision: "vs 4bet", action: "5bet", order: 3 },
  cai: { decision: "vs all-in", action: "call", order: 4 },
};

/**
 * The app-wide solver palette (lib/solver/colors): call green, fold blue, and
 * each raise level on the red ramp — the bigger the raise, the darker.
 */
function actionColor(action: string): string {
  const ramp = betRamp();
  const colors: Record<string, string> = { call: PASSIVE_COLOR, raise: ramp[3], "3bet": ramp[2], "4bet": ramp[1], "5bet": ramp[0] };
  return colors[action] ?? ramp[1];
}

export const COMBOS: Record<string, number> = { pair: 6, suited: 4, offsuit: 12 };
export const handCount = (hand: string) => COMBOS[handShape(hand)];

export function buildBook(rows: RangeRow[]): RangeBook {
  const charts = new Map<string, RangeChart>();
  for (const r of rows) {
    const d = DECISIONS[r.grp.trim().toLowerCase()] ?? { decision: r.grp, action: r.grp, order: 9 };
    const hero = (r.hero ?? r.name).trim();
    const villain = r.villain?.trim() || null;
    const situation = d.decision + (r.variant ? ` · ${r.variant}` : "");
    const key = [r.collection, hero, villain ?? "", situation].join("|");
    let c = charts.get(key);
    if (!c) {
      c = { collection: r.collection, hero, villain, situation, variant: r.variant ?? "", order: d.order, actions: [] };
      charts.set(key, c);
    }
    c.actions.push({
      name: d.action,
      color: actionColor(d.action),
      hands: parseRange(r.range),
    });
  }
  const list = [...charts.values()].sort((a, b) => a.order - b.order || a.situation.localeCompare(b.situation));
  // The passive option first, like the folders (Call before 3bet).
  for (const c of list) c.actions.sort((a, b) => (a.name === "call" ? -1 : b.name === "call" ? 1 : 0));

  const seen = new Set(list.flatMap((c) => [c.hero, ...(c.villain ? [c.villain] : [])]));
  const known = POSITIONS.filter((p) => seen.has(p));
  const other = [...seen].filter((p) => !(POSITIONS as readonly string[]).includes(p)).sort();
  const collections = [...new Set(list.map((c) => c.collection))];
  return { charts: list, positions: [...known, ...other], collections };
}

const VALID = new Set(GRID_HANDS);
const OPEN = /^\[(\d+(?:\.\d+)?)%?\]/;
const CLOSE = /\[\/\d+(?:\.\d+)?%?\]$/;

/** PokerStove notation → hand → frequency (0–1). */
export function parseRange(text: string): Map<string, number> {
  const out = new Map<string, number>();
  let freq = 1;
  for (let tok of text.split(",")) {
    tok = tok.trim();
    if (!tok) continue;
    const open = OPEN.exec(tok);
    if (open) {
      freq = Number(open[1]) / 100;
      tok = tok.slice(open[0].length);
    }
    const closes = CLOSE.test(tok);
    if (closes) tok = tok.replace(CLOSE, "");
    for (const h of expand(tok)) out.set(h, Math.min(1, Math.max(out.get(h) ?? 0, freq)));
    if (closes) freq = 1;
  }
  return out;
}

const idx = (r: string) => RANKS.indexOf(r.toUpperCase() as (typeof RANKS)[number]);

function norm(hand: string): string[] {
  const m = /^([2-9TJQKA])([2-9TJQKA])([so])?$/i.exec(hand.trim());
  if (!m) return [];
  let [a, b] = [m[1].toUpperCase(), m[2].toUpperCase()];
  if (idx(a) > idx(b)) [a, b] = [b, a];
  if (a === b) return [a + b];
  const s = m[3]?.toLowerCase();
  return s ? [a + b + s] : [a + b + "s", a + b + "o"];
}

/** AA, AKs, AK, 99-66, A5s-A2s, KTs+, 77+ */
export function expand(spec: string): string[] {
  spec = spec.trim();
  if (!spec) return [];
  // AK, KT+, A5-A2: suited and offsuit.
  const m = /^([2-9TJQKA])([2-9TJQKA])(?:-([2-9TJQKA])([2-9TJQKA]))?(\+)?$/i.exec(spec);
  if (m && m[1].toUpperCase() !== m[2].toUpperCase()) {
    const two = (suf: string) => m[1] + m[2] + suf + (m[3] ? "-" + m[3] + m[4] + suf : "") + (m[5] ?? "");
    return [...expand(two("s")), ...expand(two("o"))];
  }
  const plus = spec.endsWith("+");
  const body = plus ? spec.slice(0, -1) : spec;
  const dash = body.split("-");
  const range = (from: string, to: string): string[] => {
    const f = norm(from)[0];
    const t = norm(to)[0];
    if (!f || !t) return [];
    const suffix = f.length === 3 ? f[2] : "";
    if (f[0] === f[1]) {
      const [x, y] = [idx(f[0]), idx(t[0])].sort((p, q) => p - q);
      return RANKS.slice(x, y + 1).map((r) => r + r);
    }
    const [x, y] = [idx(f[1]), idx(t[1])].sort((p, q) => p - q);
    return RANKS.slice(x, y + 1)
      .filter((r) => idx(r) > idx(f[0]))
      .flatMap((r) => norm(f[0] + r + suffix));
  };
  let hands: string[];
  if (dash.length === 2) hands = range(dash[0], dash[1]);
  else if (plus) {
    const h = norm(body)[0];
    if (!h) return [];
    if (h[0] === h[1]) hands = range(h, "AA");
    else hands = range(h, h[0] + RANKS[idx(h[0]) + 1] + (h[2] ?? ""));
  } else hands = norm(body);
  return hands.filter((h) => VALID.has(h));
}

/** Share of all 1326 combos an action takes (frequencies weighted). */
export function rangeShare(hands: Map<string, number>): number {
  let combos = 0;
  for (const [h, f] of hands) combos += handCount(h) * Math.min(1, f);
  return combos / 1326;
}

/**
 * What a chart's player arrives with, and his fold.
 *
 * Heads-up the betting goes: 1 opens, 2 3-bets, 1 4-bets, 2 5-bets, 1 goes
 * all-in. A player's fold at a decision is the range he arrived with (his
 * aggressive range at his previous decision in this pot) minus every range
 * that continues now. Open and vs open are his first decision: he arrives
 * with every hand.
 *
 *   Open      all hands        − raise
 *   vs open   all hands        − call − 3bet
 *   vs 3bet   his Open raise   − call − 4bet
 *   vs 4bet   his 3bet vs him  − call − 5bet
 *   vs all-in his 4bet vs him  − call   (he opened: villain 3-bet, then jammed his 4bet)
 *             his 5bet vs him  − call   (villain opened)
 *
 * Who opened is read from the positions: the earlier one (SB before BB).
 */
export type ChartWithFold = {
  /** null: every hand (first decision, or the previous chart is missing). */
  arriving: Map<string, number> | null;
  /** The previous decision's chart, when there is one. */
  from: { chart: RangeChart; action: string } | null;
  /** The previous decision should exist but isn't among the ranges. */
  missing: boolean;
  /** The chart's actions, then "fold". */
  actions: RangeAction[];
};

/** Hero opened the pot: he acts before villain preflop (SB before BB). */
export function heroOpened(chart: Pick<RangeChart, "hero" | "villain">): boolean {
  const order = POSITIONS as readonly string[];
  const h = order.indexOf(chart.hero);
  const v = chart.villain ? order.indexOf(chart.villain) : -1;
  return h >= 0 && v >= 0 && h < v;
}

/** The same player's previous decision in the pot, by chart order. */
function previousOrder(chart: RangeChart): number | null {
  switch (chart.order) {
    case 2:
      return 0;
    case 3:
      return 1;
    case 4:
      // Called a jam over his 4bet (vs 3bet chart), or over his 5bet (vs 4bet chart).
      return heroOpened(chart) ? 2 : 3;
    default:
      return null;
  }
}

export function withFold(book: RangeBook, chart: RangeChart): ChartWithFold {
  const prevOrder = previousOrder(chart);
  let from: ChartWithFold["from"] = null;
  if (prevOrder !== null) {
    const villain = prevOrder === 0 ? null : chart.villain;
    const candidates = book.charts.filter(
      (c) => c.collection === chart.collection && c.hero === chart.hero && c.villain === villain && c.order === prevOrder,
    );
    const prev =
      candidates.find((c) => c.variant === chart.variant) ?? candidates.find((c) => !c.variant) ?? candidates[0];
    const action = prev?.actions.find((a) => a.name !== "call");
    if (prev && action) from = { chart: prev, action: action.name };
  }
  const arriving = from ? from.chart.actions.find((a) => a.name === from.action)!.hands : null;

  const fold = new Map<string, number>();
  for (const hand of GRID_HANDS) {
    const start = arriving ? (arriving.get(hand) ?? 0) : 1;
    if (start <= 0) continue;
    const goes = chart.actions.reduce((sum, a) => sum + (a.hands.get(hand) ?? 0), 0);
    const f = start - goes;
    if (f > 1e-9) fold.set(hand, Math.min(1, f));
  }
  return {
    arriving,
    from,
    missing: prevOrder !== null && !from,
    actions: [...chart.actions, { name: "fold", color: FOLD_COLOR, hands: fold }],
  };
}

/** Combos of a range (frequencies weighted); every hand = 1326. */
export function rangeCombos(hands: Map<string, number> | null): number {
  if (!hands) return 1326;
  let combos = 0;
  for (const [h, f] of hands) combos += handCount(h) * Math.min(1, f);
  return combos;
}
