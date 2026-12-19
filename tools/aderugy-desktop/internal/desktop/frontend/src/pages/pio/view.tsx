import { useCallback, useState } from "react";
import { liveCombos } from "@/lib/solver/cards";
import type { RangeCombo } from "@/lib/solver/categories";
import type { PioAction, PioPlayer } from "@/lib/solver/pio";
import type { StrategyStats } from "@/lib/solver/types";

export type Tab = "strategy" | "ranges" | "breakdown";

export type GridMode = "strategy" | "strategyEv" | "strategyEq" | "ev" | "eq" | "eqr";

export const GRID_MODES: { id: GridMode; label: string }[] = [
  { id: "strategy", label: "Strategy" },
  { id: "strategyEv", label: "Strategy + EV" },
  { id: "strategyEq", label: "Strategy + EQ" },
  { id: "ev", label: "EV" },
  { id: "eq", label: "EQ" },
  { id: "eqr", label: "EQR" },
];

type Metric = "ev" | "eq" | "eqr";

export const MODE_METRIC: Partial<Record<GridMode | "range", Metric>> = { strategyEv: "ev", strategyEq: "eq", ev: "ev", eq: "eq", eqr: "eqr" };

/** EQR = EV / (equity × pot), in %. */
export function eqrOf(ev: number | null, eq: number | null, potBb: number): number | null {
  return ev != null && eq != null && eq > 0 && potBb > 0 ? (ev / ((eq / 100) * potBb)) * 100 : null;
}

export type SideTab = "hands" | "summary" | "filters" | "notes" | "reports";

const SIDE_TABS: SideTab[] = ["hands", "summary", "filters", "notes", "reports"];

export const asSideTab = (v: unknown): SideTab => (SIDE_TABS.includes(v as SideTab) ? (v as SideTab) : "hands");

export type View = {
  pa: PioAction[];
  colors: string[];
  freqs: number[];
  stats: StrategyStats | null;
  range: RangeCombo[];
  board: string[];
  dead: Set<string>;
  potBb: number;
  len: number;
};

export type HandAgg = { reach: number; strategy: number[]; ev: number | null; eq: number | null; combos: RangeCombo[] };

/** Per grid hand: share in range, strategy, EV and equity of the combos that pass the filter. */
export function aggregate(view: View, pass: ((c: RangeCombo) => boolean) | null): Map<string, HandAgg> {
  const out = new Map<string, HandAgg>();
  const actor = view.stats?.players[view.stats.actor];
  const acc = new Map<string, { w: number; s: number[]; ev: number; evW: number; eq: number; eqW: number; combos: RangeCombo[] }>();
  for (const c of view.range) {
    if (pass && !pass(c)) continue;
    let a = acc.get(c.hand);
    if (!a) acc.set(c.hand, (a = { w: 0, s: new Array(view.len).fill(0), ev: 0, evW: 0, eq: 0, eqW: 0, combos: [] }));
    a.w += c.reach;
    a.combos.push(c);
    for (let i = 0; i < view.len; i++) a.s[i] += (c.strategy[i] ?? 0) * c.reach;
    const ev = view.stats?.ev?.node[c.combo];
    if (ev != null) {
      a.ev += ev * c.reach;
      a.evW += c.reach;
    }
    const eq = actor?.equity[c.combo];
    if (eq != null) {
      a.eq += eq * c.reach;
      a.eqW += c.reach;
    }
  }
  for (const [hand, a] of acc) {
    out.set(hand, {
      reach: a.w / Math.max(1, liveCombos(hand, view.dead)),
      strategy: a.s.map((x) => (a.w > 0 ? x / a.w : 0)),
      ev: a.evW > 0 ? a.ev / a.evW : null,
      eq: a.eqW > 0 ? a.eq / a.eqW : null,
      combos: a.combos,
    });
  }
  return out;
}

/** A value that belongs to one node: back to `initial` when the node changes. */
export function useNodeState<T>(id: string, initial: T): [T, (v: T) => void] {
  const [s, set] = useState<{ id: string; v: T }>({ id, v: initial });
  return [s.id === id ? s.v : initial, useCallback((v: T) => set({ id, v }), [id])];
}

export type Side = { combos: number; eq: number | null; ev: number | null; buckets: number[] };

/**
 * One range cut by the filters (hand groups, suits): combos, mean equity and EV,
 * equity buckets. With no filter the solver's own totals are kept; with one,
 * means are weighted by reach.
 */
function rangeSide(
  range: RangeCombo[],
  ps: NonNullable<StrategyStats["players"][PioPlayer]> | undefined,
  ev: Record<string, number> | undefined,
  pass: ((c: RangeCombo) => boolean) | null,
): Side {
  const kept = pass ? range.filter(pass) : range;
  let n = 0;
  let eqS = 0;
  let eqW = 0;
  let evS = 0;
  let evW = 0;
  const buckets = [0, 0, 0, 0];
  for (const c of kept) {
    if (c.reach <= 0) continue;
    n += c.reach;
    const e = ps?.equity[c.combo];
    if (e != null) {
      eqS += e * c.reach;
      eqW += c.reach;
      buckets[e >= 75 ? 0 : e >= 50 ? 1 : e >= 25 ? 2 : 3] += c.reach;
    }
    const v = ev?.[c.combo];
    if (v != null) {
      evS += v * c.reach;
      evW += c.reach;
    }
  }
  return {
    combos: n,
    eq: !pass ? (ps?.equityTotal ?? null) : eqW > 0 ? eqS / eqW : null,
    ev: !pass ? (ps?.evTotal ?? null) : evW > 0 ? evS / evW : null,
    buckets: buckets.map((x) => (eqW > 0 ? (x / eqW) * 100 : 0)),
  };
}

/** Both players' totals under the filters. */
export function rangeTotals(view: View, actor: PioPlayer, villain: PioPlayer, pass: ((c: RangeCombo) => boolean) | null) {
  const as = view.stats?.players[actor];
  const vs = view.stats?.players[villain];
  return {
    actor: rangeSide(view.range, as, as?.ev ?? view.stats?.ev?.node, pass),
    villain: vs
      ? rangeSide(
          Object.entries(vs.range).map(([combo, reach]) => ({ combo, hand: comboToHandSafe(combo), reach, strategy: [100] })),
          vs,
          vs.ev,
          pass,
        )
      : null,
  };
}

/**
 * The actions' global numbers for the combos that pass the filters: how often
 * each is taken (% of the kept range, by reach), the combos taking it, and its
 * mean EV over those combos. With no filter, the solver's own totals.
 */
export function actionTotals(view: View, pass: ((c: RangeCombo) => boolean) | null) {
  if (!pass) {
    const total = view.range.reduce((a, c) => a + c.reach, 0);
    return { freqs: view.freqs, total, evs: view.stats?.ev?.actionTotals ?? null };
  }
  const w = new Array(view.len).fill(0);
  const evS = new Array(view.len).fill(0);
  const evW = new Array(view.len).fill(0);
  let total = 0;
  for (const c of view.range) {
    if (c.reach <= 0 || !pass(c)) continue;
    total += c.reach;
    const evs = view.stats?.ev?.actions[c.combo];
    for (let i = 0; i < view.len; i++) {
      const x = c.reach * ((c.strategy[i] ?? 0) / 100);
      w[i] += x;
      const e = evs?.[i];
      if (e != null && x > 0) {
        evS[i] += e * x;
        evW[i] += x;
      }
    }
  }
  return {
    freqs: w.map((x) => (total > 0 ? (x / total) * 100 : 0)),
    total,
    evs: view.stats?.ev ? evS.map((x, i) => (evW[i] > 0 ? x / evW[i] : null)) : null,
  };
}

export function comboToHandSafe(combo: string): string {
  const r1 = combo[0];
  const r2 = combo[2];
  if (r1 === r2) return r1 + r2;
  const order = "AKQJT98765432";
  const [hi, lo] = order.indexOf(r1) < order.indexOf(r2) ? [r1, r2] : [r2, r1];
  return `${hi}${lo}${combo[1] === combo[3] ? "s" : "o"}`;
}
