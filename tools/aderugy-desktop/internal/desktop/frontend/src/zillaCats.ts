/**
 * Flopzilla's hand categories for the Spot page. Unlike the Pio classes
 * (one per combo), a combo can sit in several: its made hand, its draws
 * (flush draw, OESD, gutshot, each from 2 hole cards or 1), overcards,
 * backdoor flush draws on the flop, and the usual combinations (flush draw +
 * pair…). Made hands describe what the hole cards add (handClass.ts).
 */

import { cardRank, cardSuit, comboCards, RANKS } from "@/lib/solver/cards";
import { madeClass, type MadeClass } from "@/lib/solver/handClass";

/** Display order, Flopzilla's: made hands strongest first, then draws, then the combinations. */
export const ZILLA_ORDER = [
  "m:royal_flush",
  "m:straight_flush",
  "m:quads",
  "m:full_house",
  "m:flush",
  "m:straight",
  "m:set",
  "m:trips",
  "m:two_pair",
  "m:overpair",
  "m:top_pair",
  "m:pp_below_top",
  "m:middle_pair",
  "m:pp_below_2nd",
  "m:bottom_pair",
  "m:underpair",
  "m:ace_high",
  "m:nothing",
  "d:fd2",
  "d:fd1",
  "d:oesd2",
  "d:oesd1",
  "d:gs2",
  "d:gs1",
  "d:over",
  "d:bdfd2",
  "d:bdfd1h",
  "d:bdfd1l",
  "c:fd_pair",
  "c:fd_oesd",
  "c:fd_gs",
  "c:fd_over",
  "c:oesd_pair",
  "c:gs_pair",
] as const;
export type ZillaCat = (typeof ZILLA_ORDER)[number];

const LABELS: Record<ZillaCat, string> = {
  "m:royal_flush": "Royal flush",
  "m:straight_flush": "Straight flush",
  "m:quads": "Quads",
  "m:full_house": "Full house",
  "m:flush": "Flush",
  "m:straight": "Straight",
  "m:set": "Set",
  "m:trips": "Trips",
  "m:two_pair": "Two pair",
  "m:overpair": "Overpair",
  "m:top_pair": "Top pair",
  "m:pp_below_top": "PP < top card",
  "m:middle_pair": "Middle pair",
  "m:pp_below_2nd": "PP < 2nd card",
  "m:bottom_pair": "Bottom pair",
  "m:underpair": "PP < board",
  "m:ace_high": "Ace high",
  "m:nothing": "No made hand",
  "d:fd2": "Flush draw · 2 cards",
  "d:fd1": "Flush draw · 1 card",
  "d:oesd2": "OESD · 2 cards",
  "d:oesd1": "OESD · 1 card",
  "d:gs2": "Gutshot · 2 cards",
  "d:gs1": "Gutshot · 1 card",
  "d:over": "Overcards",
  "d:bdfd2": "Backdoor FD · 2 cards",
  "d:bdfd1h": "Backdoor FD · 1 card high",
  "d:bdfd1l": "Backdoor FD · 1 card low",
  "c:fd_pair": "FD + pair",
  "c:fd_oesd": "FD + OESD",
  "c:fd_gs": "FD + gutshot",
  "c:fd_over": "FD + overcards",
  "c:oesd_pair": "OESD + pair",
  "c:gs_pair": "Gutshot + pair",
};

export function zillaLabel(cat: string): string {
  return LABELS[cat as ZillaCat] ?? cat;
}

/** Tooltip: what a category holds. */
export const ZILLA_HINTS: Partial<Record<ZillaCat, string>> = {
  "d:fd2": "Four to a flush, both hole cards of the suit",
  "d:fd1": "Four to a flush, one hole card of the suit",
  "d:oesd2": "8 outs to a straight (open-ended or double gutshot), needs both hole cards",
  "d:oesd1": "8 outs to a straight with one hole card",
  "d:gs2": "4 outs to a straight, needs both hole cards",
  "d:gs1": "4 outs to a straight with one hole card",
  "d:over": "No pair, both hole cards above the board",
  "d:bdfd2": "Flop: both hole cards of a suit with one board card of it",
  "d:bdfd1h": "Flop: one hole card, T or higher, with two board cards of its suit",
  "d:bdfd1l": "Flop: one hole card, 9 or lower, with two board cards of its suit",
  "m:bottom_pair": "A hole card pairs the 3rd board rank or lower",
};

const PAIRS: MadeClass[] = ["overpair", "top_pair", "pp_below_top", "2nd_pair", "pp_below_2nd", "3rd_pair", "low_pair", "underpair"];

function value(rank: string): number {
  return 14 - RANKS.indexOf(rank as (typeof RANKS)[number]);
}

function straightHigh(values: Set<number>): number {
  const has = (v: number) => values.has(v) || (v === 1 && values.has(14));
  for (let hi = 14; hi >= 5; hi--) {
    let ok = true;
    for (let v = hi; v > hi - 5; v--) if (!has(v)) ok = false;
    if (ok) return hi;
  }
  return 0;
}

/** Ranks that would give a straight the hole cards (`hole` values) play in, better than the board's own. */
function straightOuts(hole: number[], board: number[]): number {
  const vals = new Set([...hole, ...board]);
  const boardVals = new Set(board);
  if (straightHigh(vals) > straightHigh(boardVals)) return 0; // already made
  let outs = 0;
  for (let v = 2; v <= 14; v++) {
    if (vals.has(v)) continue;
    const mine = straightHigh(new Set(vals).add(v));
    if (mine && mine > straightHigh(new Set(boardVals).add(v))) outs++;
  }
  return outs;
}

function made(combo: string, board: string[]): ZillaCat {
  const m = madeClass(combo, board);
  if (m === "straight_flush") {
    const cards = new Set([...comboCards(combo), ...board]);
    const royal = "shdc".split("").some((s) => "AKQJT".split("").every((r) => cards.has(r + s)));
    return royal ? "m:royal_flush" : "m:straight_flush";
  }
  if (m === "2nd_pair") return "m:middle_pair";
  if (m === "3rd_pair" || m === "low_pair") return "m:bottom_pair";
  if (m === "king_high") return "m:nothing";
  return `m:${m}` as ZillaCat;
}

/** Every Flopzilla category the combo is in on this board (none before the flop). */
export function zillaCats(combo: string, board: string[]): ZillaCat[] {
  if (board.length < 3) return [];
  const out: ZillaCat[] = [made(combo, board)];
  if (board.length >= 5) return out;

  const m = madeClass(combo, board);
  const hole = comboCards(combo);
  const cards = [...hole, ...board];
  const suitCount = (s: string) => cards.filter((c) => cardSuit(c) === s).length;
  const holeIn = (s: string) => hole.filter((c) => cardSuit(c) === s).length;
  const madeFlush = ["flush", "straight_flush", "full_house", "quads"].includes(m) && hole.some((c) => suitCount(cardSuit(c)) >= 5);

  // Flush draw: four of a suit, hole cards in it.
  let fd: "d:fd2" | "d:fd1" | null = null;
  if (!madeFlush)
    for (const s of new Set(hole.map(cardSuit))) {
      if (suitCount(s) !== 4) continue;
      const k = holeIn(s) === 2 ? "d:fd2" : "d:fd1";
      if (!fd || k === "d:fd2") fd = k;
    }
  if (fd) out.push(fd);

  // Straight draws, and whether one hole card is enough.
  const hv = hole.map((c) => value(cardRank(c)));
  const bv = board.map((c) => value(cardRank(c)));
  const both = straightOuts(hv, bv);
  const one = Math.max(straightOuts([hv[0]], bv), straightOuts([hv[1]], bv));
  let sd: "oesd" | "gs" | null = null;
  if (both >= 2) {
    sd = "oesd";
    out.push(one >= 2 ? "d:oesd1" : "d:oesd2");
  } else if (both === 1) {
    sd = "gs";
    out.push(one >= 1 ? "d:gs1" : "d:gs2");
  }

  const noPair = m === "ace_high" || m === "king_high" || m === "nothing";
  const over = noPair && Math.min(...hv) > Math.max(...bv);
  if (over) out.push("d:over");

  // Backdoor flush draws (flop only).
  if (board.length === 3 && !fd && !madeFlush) {
    let bd: ZillaCat | null = null;
    for (const s of new Set(hole.map(cardSuit))) {
      if (suitCount(s) !== 3) continue;
      if (holeIn(s) === 2) bd = "d:bdfd2";
      else if (!bd) {
        const v = value(cardRank(hole.find((c) => cardSuit(c) === s)!));
        bd = v >= 10 ? "d:bdfd1h" : "d:bdfd1l";
      }
    }
    if (bd) out.push(bd);
  }

  const pair = PAIRS.includes(m);
  if (fd && pair) out.push("c:fd_pair");
  if (fd && sd === "oesd") out.push("c:fd_oesd");
  if (fd && sd === "gs") out.push("c:fd_gs");
  if (fd && over) out.push("c:fd_over");
  if (sd === "oesd" && pair) out.push("c:oesd_pair");
  if (sd === "gs" && pair) out.push("c:gs_pair");
  return out;
}

const cache = new Map<string, Set<string>>();
/** zillaCats as a set, cached per board and combo. */
export function catsOf(combo: string, board: string[]): Set<string> {
  const k = board.join("") + "|" + combo;
  let s = cache.get(k);
  if (!s) {
    if (cache.size > 200_000) cache.clear();
    s = new Set(zillaCats(combo, board));
    cache.set(k, s);
  }
  return s;
}
