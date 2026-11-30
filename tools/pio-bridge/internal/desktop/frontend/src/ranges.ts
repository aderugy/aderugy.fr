/**
 * Preflop charts for the Ranges page.
 *
 * PROVISIONAL: the real ranges file is still to come; `parseRanges` reads
 * the format below and will get an adapter for that file. The page only
 * depends on `RangeBook`.
 *
 * {
 *   "charts": [
 *     {
 *       "hero": "BTN", "villain": "CO",       // villain null / absent: unopened pot
 *       "situation": "vs open",               // free label: "RFI", "vs open", "vs 3bet", …
 *       "actions": [
 *         { "name": "3bet", "color": "#dc2626", "hands": { "AA": 1, "AKs": 1, "A5s": 0.5 } },
 *         { "name": "call", "hands": "KQs,QJs:0.5,99-66" }
 *       ]
 *     }
 *   ]
 * }
 *
 * Frequencies are 0–1 (or 0–100, detected per action). `hands` is an object
 * or a range string: AA, AKs, AKo, AK (both), 99-66, A5s-A2s, KTs+, 77+,
 * with an optional ":freq" on each item.
 */

import { GRID_HANDS, RANKS, handShape } from "@/lib/solver/cards";

export const POSITIONS = ["UTG", "UTG1", "UTG2", "LJ", "HJ", "CO", "BTN", "SB", "BB"] as const;

export type RangeAction = { name: string; color: string; hands: Map<string, number> };
export type RangeChart = { hero: string; villain: string | null; situation: string; actions: RangeAction[] };
export type RangeBook = { charts: RangeChart[]; positions: string[] };

const PALETTE: Record<string, string> = {
  fold: "#64748b",
  call: "#16a34a",
  check: "#16a34a",
  limp: "#0d9488",
  raise: "#dc2626",
  open: "#dc2626",
  "3bet": "#dc2626",
  "4bet": "#9333ea",
  "5bet": "#c026d3",
  allin: "#7f1d1d",
  "all-in": "#7f1d1d",
  jam: "#7f1d1d",
};
const FALLBACK = ["#dc2626", "#16a34a", "#2563eb", "#d97706", "#9333ea", "#0891b2"];

export function actionColor(name: string, i: number): string {
  return PALETTE[name.trim().toLowerCase()] ?? FALLBACK[i % FALLBACK.length];
}

export const COMBOS: Record<string, number> = { pair: 6, suited: 4, offsuit: 12 };
export const handCount = (hand: string) => COMBOS[handShape(hand)];

export class RangeFormatError extends Error {}

export function parseRanges(text: string): RangeBook {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new RangeFormatError("The file isn't JSON. This format isn't supported yet.");
  }
  const raw = (json as { charts?: unknown })?.charts;
  if (!Array.isArray(raw)) throw new RangeFormatError('No "charts" list in the file. This format isn\'t supported yet.');

  const charts: RangeChart[] = raw.map((c, ci) => {
    const o = c as Record<string, unknown>;
    const hero = String(o.hero ?? "").trim().toUpperCase();
    if (!hero) throw new RangeFormatError(`Chart ${ci + 1}: no hero position`);
    const villain = o.villain == null || o.villain === "" ? null : String(o.villain).trim().toUpperCase();
    const situation = String(o.situation ?? (villain ? "vs " + villain : "RFI")).trim();
    const actions = (Array.isArray(o.actions) ? o.actions : []).map((a, ai) => {
      const ao = a as Record<string, unknown>;
      const name = String(ao.name ?? `action ${ai + 1}`);
      return {
        name,
        color: typeof ao.color === "string" ? ao.color : actionColor(name, ai),
        hands: parseHands(ao.hands),
      };
    });
    return { hero, villain, situation, actions };
  });

  const seen = new Set(charts.flatMap((c) => [c.hero, ...(c.villain ? [c.villain] : [])]));
  const known = POSITIONS.filter((p) => seen.has(p));
  const other = [...seen].filter((p) => !(POSITIONS as readonly string[]).includes(p)).sort();
  return { charts, positions: [...known, ...other] };
}

const VALID = new Set(GRID_HANDS);

function parseHands(v: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (typeof v === "string") {
    for (const item of v.split(/[,\s]+/).filter(Boolean)) {
      const [spec, f] = item.split(":");
      const freq = f === undefined ? 1 : Number(f);
      for (const h of expand(spec)) out.set(h, freq);
    }
  } else if (v && typeof v === "object") {
    for (const [spec, f] of Object.entries(v as Record<string, unknown>)) {
      for (const h of expand(spec)) out.set(h, Number(f));
    }
  }
  // 0–100 → 0–1
  const max = Math.max(0, ...out.values());
  if (max > 1) for (const [h, f] of out) out.set(h, f / 100);
  for (const [h, f] of out) if (!Number.isFinite(f) || f <= 0) out.delete(h);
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
  // AK, KT+, A5-A2: both suited and offsuit.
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
      // pairs: 99-66
      const [x, y] = [idx(f[0]), idx(t[0])].sort((p, q) => p - q);
      return RANKS.slice(x, y + 1).map((r) => r + r);
    }
    // same top card, kicker range: A5s-A2s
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
