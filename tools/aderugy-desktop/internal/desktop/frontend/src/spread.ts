/**
 * Spread of a strategy over the runouts: for a decision on the turn (or
 * river), every combo's strategy on every card of that street at the same
 * line, and per hand (or any set of combos) the average strategy and how much
 * it moves — between cards, between combos, how often an action is played at
 * all, how mixed it is. On the flop there is one node: only the combos differ.
 * Pure functions only.
 */

import { comboToHand } from "@/lib/solver/cards";
import { normalizeCombo } from "@/lib/solver/csvImport";
import { drawClass, madeClass } from "@/lib/solver/handClass";
import { pioActions, toStrategyActions, type PioAction, type PioDecision, type PioRunouts, type PioVector } from "@/lib/solver/pio";
import type { ActionKind } from "@/lib/solver/types";

export type SpreadAction = { label: string; kind: ActionKind; color: string; /** Every bet / raise size together (not drawn in bars). */ virtual?: boolean };

/** One combo on one card: its weight in range and its strategy (0–1, sums to 1). */
export type Obs = { t: number; combo: string; hand: string; w: number; f: Float64Array };

export type SpreadData = {
  actions: SpreadAction[];
  /** The card of each sample ("" on the flop: one node, no card). */
  cards: string[];
  /** The board of each sample. */
  boards: string[][];
  obs: Obs[];
  /** Cards not in the save (re-solve them to count them). */
  missing: string[];
};

export const BETS = "Bets";

type Sample = { card: string; board: string[]; pa: PioAction[]; strategy: PioVector[]; range: PioVector };

/** Union of the options of every sample, in the solver's order (biggest bets first), plus "Bets" when there are 2+ sizes. */
function build(samples: Sample[], handOrder: string[], missing: string[]): SpreadData {
  const union: PioAction[] = [];
  for (const s of samples) for (const a of s.pa) if (!union.some((x) => x.label === a.label)) union.push(a);
  // Biggest bets first, then check / call, then fold: the solver's order, as in the reports.
  const colors = toStrategyActions(union).map((a) => a.color);
  const actions: SpreadAction[] = union.map((a, i) => ({ label: a.label, kind: a.kind, color: colors[i] }));
  const aggressive = actions.map((a, i) => (a.kind === "bet" || a.kind === "raise" ? i : -1)).filter((i) => i >= 0);
  const withBets = aggressive.length >= 2;
  if (withBets) actions.push({ label: BETS, kind: actions[aggressive[0]].kind, color: actions[aggressive[0]].color, virtual: true });
  const A = actions.length;
  const combos = handOrder.map((h) => normalizeCombo(h));
  const obs: Obs[] = [];
  samples.forEach((s, t) => {
    const idx = s.pa.map(({ label: l }) => actions.findIndex((a) => a.label === l && !a.virtual));
    for (let h = 0; h < combos.length; h++) {
      const combo = combos[h];
      const w = s.range[h];
      if (!combo || w == null || !(w > 1e-9)) continue;
      const f = new Float64Array(A);
      let tot = 0;
      for (let c = 0; c < idx.length; c++) {
        const v = s.strategy[c]?.[h];
        if (v == null || !Number.isFinite(v) || idx[c] < 0) continue;
        f[idx[c]] += v;
        tot += v;
      }
      if (tot <= 0) continue;
      for (let i = 0; i < A; i++) f[i] /= tot;
      if (withBets) for (const i of aggressive) f[A - 1] += f[i];
      obs.push({ t, combo, hand: comboToHand(combo), w, f });
    }
  });
  return { actions, cards: samples.map((s) => s.card), boards: samples.map((s) => s.board), obs, missing };
}

/** From the bridge's runouts with combos (a turn or river decision, on every card). */
export function spreadFromRunouts(r: PioRunouts, handOrder: string[], stackChips: number): SpreadData {
  const samples: Sample[] = [];
  const missing: string[] = [];
  for (const c of r.cards) {
    if (!c.node.solved) {
      missing.push(c.card);
      continue;
    }
    if (!c.combos || !c.node.player || !c.children.length) continue;
    const pa = pioActions(c.node, c.children, (c.dealt ?? c.node).pot, stackChips);
    samples.push({ card: c.card, board: c.node.board, pa, strategy: c.combos.strategy, range: c.combos.range });
  }
  return build(samples, handOrder, missing);
}

/** From one decision (the flop: no card to spread over). `streetStart`: the pot when the street began. */
export function spreadFromDecision(d: PioDecision, handOrder: string[], streetStart: PioDecision["node"]["pot"], stackChips: number): SpreadData {
  const pa = pioActions(d.node, d.children, streetStart, stackChips);
  return build([{ card: "", board: d.node.board, pa, strategy: d.strategy, range: d.range }], handOrder, []);
}

/* ------------------------------------------------------------- statistics */

export type SpreadStats = {
  /** Combos in range, on average per card. */
  combos: number;
  /** Average frequency of each action (0–1), weighted by range. */
  mu: number[];
  /** Standard deviation of the frequency over every (card, combo). */
  sd: number[];
  /** … of the per-card average (does it change with the card?). */
  sdT: number[];
  /** … left within the cards (do the combos play differently?). */
  sdC: number[];
  /** Share of the cards (by weight) where the action is played over 5%. */
  used: number[];
  /** 1 − average frequency of each combo's main action (0 = pure). */
  mix: number;
  /** Per card: weight and average strategy (null where nothing is in range). */
  perCard: ({ w: number; f: number[] } | null)[];
  /** Per combo: average weight per card and average strategy. */
  perCombo: { combo: string; w: number; f: number[] }[];
};

/**
 * The statistics of a set of observations (one hand, a group…); null when
 * empty. `real`: how many of the A actions are real (the mix leaves "Bets" out).
 */
export function spreadStats(obs: Obs[], A: number, T: number, real = A): SpreadStats | null {
  let W = 0;
  const mu = new Array<number>(A).fill(0);
  const tw = new Array<number>(T).fill(0);
  const tf = Array.from({ length: T }, () => new Array<number>(A).fill(0));
  const cm = new Map<string, { w: number; f: number[] }>();
  let pure = 0;
  for (const o of obs) {
    W += o.w;
    tw[o.t] += o.w;
    let c = cm.get(o.combo);
    if (!c) cm.set(o.combo, (c = { w: 0, f: new Array<number>(A).fill(0) }));
    c.w += o.w;
    let top = 0;
    for (let a = 0; a < A; a++) {
      const v = o.f[a];
      mu[a] += o.w * v;
      tf[o.t][a] += o.w * v;
      c.f[a] += o.w * v;
    }
    // The main action among the real ones (the last may be "Bets", a sum).
    for (let a = 0; a < real; a++) top = Math.max(top, o.f[a]);
    pure += o.w * top;
  }
  if (W <= 0) return null;
  for (let a = 0; a < A; a++) mu[a] /= W;
  const sd = new Array<number>(A).fill(0);
  for (const o of obs) for (let a = 0; a < A; a++) sd[a] += o.w * (o.f[a] - mu[a]) ** 2;
  const perCard = tw.map((w, t) => (w > 0 ? { w, f: tf[t].map((x) => x / w) } : null));
  const sdT = new Array<number>(A).fill(0);
  const used = new Array<number>(A).fill(0);
  for (const pc of perCard) {
    if (!pc) continue;
    for (let a = 0; a < A; a++) {
      sdT[a] += pc.w * (pc.f[a] - mu[a]) ** 2;
      if (pc.f[a] >= 0.05) used[a] += pc.w;
    }
  }
  const out = {
    combos: W / Math.max(1, T),
    mu,
    sd: sd.map((x) => Math.sqrt(Math.max(0, x / W))),
    sdT: sdT.map((x) => Math.sqrt(Math.max(0, x / W))),
    sdC: [] as number[],
    used: used.map((x) => x / W),
    mix: 1 - pure / W,
    perCard,
    perCombo: [...cm].map(([combo, c]) => ({ combo, w: c.w / Math.max(1, T), f: c.f.map((x) => x / c.w) })),
  };
  out.sdC = out.sd.map((s, a) => Math.sqrt(Math.max(0, s * s - out.sdT[a] ** 2)));
  return out;
}

/** spreadStats with the data's own sizes. */
export function statsOf(data: SpreadData, obs: Obs[]): SpreadStats | null {
  return spreadStats(obs, data.actions.length, data.cards.length, data.actions.filter((a) => !a.virtual).length);
}

/** Per grid hand, the statistics of its combos that pass. */
export function spreadByHand(data: SpreadData, pass: ((o: Obs) => boolean) | null): Map<string, SpreadStats> {
  const by = new Map<string, Obs[]>();
  for (const o of data.obs) {
    if (pass && !pass(o)) continue;
    let l = by.get(o.hand);
    if (!l) by.set(o.hand, (l = []));
    l.push(o);
  }
  const out = new Map<string, SpreadStats>();
  for (const [h, l] of by) {
    const s = statsOf(data, l);
    if (s) out.set(h, s);
  }
  return out;
}

/**
 * The data on some of its cards only (the others switched off): every
 * statistic, the classes and the similarity then count those cards alone.
 * Keeps at least one card: with every card off, the data is left whole.
 */
export function restrictCards(data: SpreadData, off: Set<string>): SpreadData {
  const keep = data.cards.map((c, t) => (off.has(c) ? -1 : t)).filter((t) => t >= 0);
  if (keep.length === data.cards.length || keep.length === 0) return data;
  const to = new Map(keep.map((t, i) => [t, i]));
  return {
    ...data,
    cards: keep.map((t) => data.cards[t]),
    boards: keep.map((t) => data.boards[t]),
    obs: data.obs.filter((o) => to.has(o.t)).map((o) => ({ ...o, t: to.get(o.t)! })),
  };
}

/* ----------------------------------------------------------------- groups */

/** A group of the user's own: hands ("AKs") and combos ("AhKh"). */
export type SpreadGroup = { id: string; name: string; items: string[] };

export function asSpreadGroups(raw: unknown): SpreadGroup[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((g): g is SpreadGroup => !!g && typeof g.id === "string" && typeof g.name === "string" && Array.isArray(g.items))
    .map((g) => ({ id: g.id, name: g.name, items: g.items.filter((x: unknown): x is string => typeof x === "string") }));
}

/** Does the combo belong to the items (a hand or the combo itself)? */
export function inItems(items: Set<string>, combo: string, hand: string): boolean {
  return items.has(hand) || items.has(combo);
}

/* ------------------------------------------------------------- similarity */

/** What a card's range is cut into to compare two cards: made hand, made hand × draw, or each combo. */
export type SimilarityBy = "made" | "madeDraw" | "combo";

/**
 * How differently the range plays on two cards, group by group: on each card,
 * the share of the range in each group (made hand on that card's board, or
 * made hand × draw) times the group's average frequency of each action gives
 * a table "group × action" that sums to 1. The distance is half the sum of
 * the gaps between the two tables (total variation: 0 = the same, 1 =
 * nothing in common). Two cards where the range splits alike and each group
 * plays alike are close, even when the combos in each group differ. Real
 * actions only. "combo" keeps the combo-by-combo distance (cardDistances).
 */
export function groupDistances(data: SpreadData, obs: Obs[], by: SimilarityBy): number[][] {
  if (by === "combo") return cardDistances(data, obs);
  const T = data.cards.length;
  const real = data.actions.filter((a) => !a.virtual).length;
  const tables = Array.from({ length: T }, () => new Map<string, Float64Array>());
  const total = new Float64Array(T);
  const keyCache = Array.from({ length: T }, () => new Map<string, string>());
  for (const o of obs) {
    if (!(o.w > 0)) continue;
    let k = keyCache[o.t].get(o.combo);
    if (k == null) {
      const b = data.boards[o.t];
      k = by === "made" ? madeClass(o.combo, b) : `${madeClass(o.combo, b)}|${b.length < 5 ? drawClass(o.combo, b) : ""}`;
      keyCache[o.t].set(o.combo, k);
    }
    let row = tables[o.t].get(k);
    if (!row) tables[o.t].set(k, (row = new Float64Array(real)));
    for (let a = 0; a < real; a++) row[a] += o.w * o.f[a];
    total[o.t] += o.w;
  }
  const out = Array.from({ length: T }, () => new Array<number>(T).fill(NaN));
  for (let i = 0; i < T; i++) {
    if (!(total[i] > 0)) continue;
    out[i][i] = 0;
    for (let j = i + 1; j < T; j++) {
      if (!(total[j] > 0)) continue;
      let d = 0;
      const keys = new Set([...tables[i].keys(), ...tables[j].keys()]);
      for (const k of keys) {
        const ri = tables[i].get(k);
        const rj = tables[j].get(k);
        for (let a = 0; a < real; a++) d += Math.abs((ri ? ri[a] / total[i] : 0) - (rj ? rj[a] / total[j] : 0));
      }
      out[i][j] = out[j][i] = d / 2;
    }
  }
  return out;
}

/**
 * How differently the range plays on two cards: for each combo in range on
 * both, half the sum of the gaps between its two strategies (0 = the same, 1 =
 * nothing in common), averaged with the combo's weight (√ of its two
 * weights). Real actions only. A T×T matrix; NaN where no combo is shared.
 */
export function cardDistances(data: SpreadData, obs: Obs[]): number[][] {
  const T = data.cards.length;
  const real = data.actions.filter((a) => !a.virtual).length;
  const byCombo = new Map<string, (Obs | undefined)[]>();
  for (const o of obs) {
    let l = byCombo.get(o.combo);
    if (!l) byCombo.set(o.combo, (l = new Array(T)));
    l[o.t] = o;
  }
  const num = Array.from({ length: T }, () => new Float64Array(T));
  const den = Array.from({ length: T }, () => new Float64Array(T));
  for (const l of byCombo.values()) {
    const here: Obs[] = l.filter((o): o is Obs => !!o);
    for (let i = 0; i < here.length; i++) {
      const a = here[i];
      for (let j = i + 1; j < here.length; j++) {
        const b = here[j];
        let gap = 0;
        for (let k = 0; k < real; k++) gap += Math.abs(a.f[k] - b.f[k]);
        const w = Math.sqrt(a.w * b.w);
        num[a.t][b.t] += (w * gap) / 2;
        den[a.t][b.t] += w;
      }
    }
  }
  const out = Array.from({ length: T }, () => new Array<number>(T).fill(0));
  for (let i = 0; i < T; i++)
    for (let j = i + 1; j < T; j++) {
      const lo = Math.min(i, j);
      const hi = Math.max(i, j);
      const d = den[lo][hi] + den[hi][lo] > 0 ? (num[lo][hi] + num[hi][lo]) / (den[lo][hi] + den[hi][lo]) : NaN;
      out[i][j] = out[j][i] = d;
    }
  return out;
}

/**
 * Cards in k clusters (average linkage: two clusters merge when their cards
 * are, on average, the closest), and every card in an order that keeps close
 * cards side by side (the merge tree's leaves), for the matrix.
 */
export function clusterCards(dist: number[][], k: number): { clusters: number[][]; order: number[] } {
  const T = dist.length;
  const d = (i: number, j: number) => (Number.isFinite(dist[i][j]) ? dist[i][j] : 1);
  let groups: { members: number[]; leaves: number[] }[] = Array.from({ length: T }, (_, i) => ({ members: [i], leaves: [i] }));
  const link = (a: number[], b: number[]) => {
    let s = 0;
    for (const i of a) for (const j of b) s += d(i, j);
    return s / (a.length * b.length);
  };
  let clusters: number[][] | null = T <= k ? groups.map((g) => g.members) : null;
  while (groups.length > 1) {
    let best = Infinity;
    let bi = 0;
    let bj = 1;
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const x = link(groups[i].members, groups[j].members);
        if (x < best) [best, bi, bj] = [x, i, j];
      }
    const merged = { members: [...groups[bi].members, ...groups[bj].members], leaves: [...groups[bi].leaves, ...groups[bj].leaves] };
    groups = groups.filter((_, i) => i !== bi && i !== bj).concat(merged);
    if (!clusters && groups.length === k) clusters = groups.map((g) => g.members);
  }
  // Biggest clusters first.
  return { clusters: (clusters ?? [groups[0]?.members ?? []]).sort((a, b) => b.length - a.length), order: groups[0]?.leaves ?? [] };
}
