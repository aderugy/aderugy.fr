/**
 * Range text between PioSOLVER and Flopzilla (Study → Converter).
 *
 * Hands, ranges of hands and combos are written the same in both (AA, AKs,
 * AKo, AK, 99-66, KTs+, AhKh); only the weights differ:
 *
 *   Pio        AA,AKs:0.8,QJs:0.5
 *   Flopzilla  AA,[80%]AKs[/80%],[50%]QJs[/50%]
 *
 * Flopzilla also groups: "[50]99,A5s-A3s[/50]" (the % is optional, and
 * "[/75.00%]" closes too). The parser reads both syntaxes from either box, so
 * pasting into the wrong one still works. Pio gets plain hands only (99-66 →
 * 99,88,77,66), Flopzilla keeps what was written.
 */

import { RANKS, SUITS, comboToHand, handCombos } from "@/lib/solver/cards";
import { expand } from "./ranges";

export type RangeEntry = {
  /** As it is written in both formats: "AKs", "99-66", "KTs+", "AhKh". */
  token: string;
  /** Hand labels ("AKs") it covers, or the one combo ("AhKh"). */
  hands: string[];
  combo: boolean;
  /** 0–1. */
  weight: number;
};

export type ParsedRange = { entries: RangeEntry[]; invalid: string[] };

const OPEN = /^\[(\d+(?:\.\d+)?)%?\]$/;
const CLOSE = /^\[\/\s*\d*(?:\.\d+)?%?\]$/;
const COMBO = /^([2-9TJQKA])([shdc])([2-9TJQKA])([shdc])$/i;
const WEIGHT = /^(.+?):\s*(\d*\.?\d+)$/;

const rank = (r: string) => RANKS.indexOf(r.toUpperCase() as (typeof RANKS)[number]);

/** "khAh" → "AhKh"; a pair's suits in s, h, d, c order (as handCombos). */
function normCombo(text: string): string | null {
  const m = COMBO.exec(text);
  if (!m) return null;
  let a = m[1].toUpperCase() + m[2].toLowerCase();
  let b = m[3].toUpperCase() + m[4].toLowerCase();
  if (a === b) return null;
  const ra = rank(a[0]);
  const rb = rank(b[0]);
  if (rb < ra || (ra === rb && SUITS.indexOf(b[1] as never) < SUITS.indexOf(a[1] as never))) [a, b] = [b, a];
  return a + b;
}

/** "akS" → "AKs", "99-66" kept, "kt+" → "KT+". */
function normToken(text: string): string {
  return text.replace(/[2-9tjqka]/gi, (c) => c.toUpperCase()).replace(/[SO]/g, (c) => c.toLowerCase());
}

/**
 * Either format → entries in the order written. Separators: commas, spaces,
 * new lines. A ":weight" on a hand wins over the bracket it is in. Weight 0
 * drops the hand; weights above 1 are taken as 1.
 */
export function parseAnyRange(text: string): ParsedRange {
  const entries: RangeEntry[] = [];
  const invalid: string[] = [];
  let group = 1;
  for (const raw of text.match(/\[[^\]]*\]|[^,\s[\]]+/g) ?? []) {
    if (CLOSE.test(raw)) {
      group = 1;
      continue;
    }
    const open = OPEN.exec(raw);
    if (open) {
      group = Number(open[1]) / 100;
      continue;
    }
    if (raw.startsWith("[")) {
      invalid.push(raw);
      continue;
    }
    let token = raw;
    let weight = group;
    const w = WEIGHT.exec(raw);
    if (w) {
      token = w[1];
      weight = Number(w[2]);
    }
    if (!Number.isFinite(weight)) {
      invalid.push(raw);
      continue;
    }
    weight = Math.min(1, Math.max(0, weight));
    const combo = normCombo(token);
    if (combo) {
      entries.push({ token: combo, hands: [combo], combo: true, weight });
      continue;
    }
    const hands = expand(token);
    if (hands.length === 0) {
      invalid.push(raw);
      continue;
    }
    entries.push({ token: normToken(token), hands, combo: false, weight });
  }
  return { entries: entries.filter((e) => e.weight > 0), invalid };
}

/** 0.8 → "0.8", 1/3 → "0.3333". */
const fmtWeight = (w: number) => String(Number(w.toFixed(4)));
/** 0.8 → "80", 1/3 → "33.33". */
const fmtPct = (w: number) => String(Number((w * 100).toFixed(2)));

/**
 * Pio: plain hands, in the order written, a later weight for the same hand
 * replacing an earlier one (where it was first written).
 */
export function toPio(entries: RangeEntry[]): string {
  const out = new Map<string, number>();
  for (const e of entries) for (const h of e.hands) out.set(h, e.weight);
  return [...out].map(([h, w]) => (w >= 1 ? h : `${h}:${fmtWeight(w)}`)).join(",");
}

/**
 * Flopzilla: the full-weight hands first, then each weighted one in its own
 * bracket ("[25%]AA[/25%]"), as Flopzilla writes them itself.
 */
export function toFlopzilla(entries: RangeEntry[]): string {
  const out = new Map<string, number>();
  for (const e of entries) out.set(e.token, e.weight);
  const full = [...out].filter(([, w]) => w >= 1).map(([t]) => t);
  const part = [...out].filter(([, w]) => w < 1).map(([t, w]) => `[${fmtPct(w)}%]${t}[/${fmtPct(w)}%]`);
  return [...full, ...part].join(",");
}

/**
 * Hand label → share of its combos in the range (0–1), and the combos (of
 * 1326). Read combo by combo, the later entry winning, so "AA,AhAs:0.5"
 * is 5.5 of AA's 6 combos.
 */
export function rangeGrid(entries: RangeEntry[]): { hands: Map<string, number>; combos: number } {
  const combos = new Map<string, number>();
  for (const e of entries) {
    const list = e.combo ? e.hands : e.hands.flatMap(handCombos);
    for (const c of list) combos.set(c, e.weight);
  }
  const sum = new Map<string, number>();
  let total = 0;
  for (const [c, w] of combos) {
    const h = comboToHand(c);
    sum.set(h, (sum.get(h) ?? 0) + w);
    total += w;
  }
  const hands = new Map<string, number>();
  for (const [h, s] of sum) hands.set(h, s / handCombos(h).length);
  return { hands, combos: total };
}
