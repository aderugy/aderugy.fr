/**
 * Saved trees: a PioSOLVER save cut down to its flop and a few turns, to train
 * without the save nor the solver (on a phone). aderugy-desktop makes them,
 * the site plays them.
 *
 * A save is hundreds of MB; its flop and five turns fit in a few hundred KB:
 *
 * - every decision keeps the actor's strategy, in steps of 2 %, and the EV of
 *   each action, in steps of 0.5 % of the pot, for every combo that gets there;
 * - an action keeps its frequency, but what follows it is left out when the
 *   line comes up less than once in 1,000 hands (`RARE`);
 * - only the turns asked for are read, and no river.
 *
 * Bytes: the header's size, the header (JSON: the hands, the ranges, the tree)
 * then, decision by decision in tree order, a column per number. Which combos
 * are in a column isn't written: both ends work it out from the frequencies
 * above it, with the same code (`within`). All of it gzipped, in base64.
 *
 * `treeSource` gives a tree back as a `Source`, so that `pioHand` plays it like
 * the save itself.
 */

import { comboCards, comboToHand, RANKS } from "../solver/cards";
import { normalizeCombo } from "../solver/csvImport";
import type { PioDecision, PioNode, PioPlayer, PioPot, PioVector } from "../solver/pio";
import type { Source } from "./pioHand";

/** Changes when the bytes do: older trees are then asked again from the app. */
const VERSION = 1;

/** What follows an action is left out under this share of the hands. */
export const RARE = 1 / 1000;
/** Steps in a frequency. */
const STEPS = 50;
/** An EV's step, in pots at the decision. */
const EV_STEP = 0.005;
/** A combo is left out of a decision it reaches less often than this. */
const REACH = 0.002;
/** Steps in the weight of a hand in its range. */
const WEIGHT = 1000;
const NO_EV = -32768;

/**
 * - A decision: `a` its actions (Pio tokens) and `n` what follows each.
 * - A card to come: `c`, what follows each card kept.
 * - 0: the hand ends there, or nothing was kept.
 */
type TreeNode = { a: string[]; n: (TreeNode | 0)[] } | { c: Record<string, TreeNode> };

type Header = {
  v: number;
  file: string;
  board: string[];
  stack: number;
  pot: [oop: number, ip: number, start: number];
  id: string;
  player: PioPlayer;
  /** The turns kept, those the save has among the ones asked for. */
  turns: string[];
  /** Every combo of either range, hands of a kind together (they compress well). */
  hands: string[];
  /** Their weight in each range, in `WEIGHT`ths. */
  oop: number[];
  ip: number[];
  tree: TreeNode;
};

type Columns = { freq: Uint8Array; best: Int16Array; loss: Uint8Array };

/** How much of each combo gets there, by player. */
type Reach = Record<PioPlayer, Float64Array>;

/** Combos of a player that a decision keeps. */
function within(start: Float64Array, reach: Float64Array): number[] {
  const out: number[] = [];
  for (let h = 0; h < reach.length; h++) if (reach[h] > 0 && reach[h] >= REACH * start[h]) out.push(h);
  return out;
}

const startReach = (h: Pick<Header, "oop" | "ip">): Reach => ({
  OOP: Float64Array.from(h.oop, (x) => x / WEIGHT),
  IP: Float64Array.from(h.ip, (x) => x / WEIGHT),
});

function afterCard(reach: Reach, hands: string[], card: string): Reach {
  const cut = (r: Float64Array) => r.map((x, h) => (hands[h].includes(card) ? 0 : x));
  return { OOP: cut(reach.OOP), IP: cut(reach.IP) };
}

/** After an action: `freq` is its column. */
function afterAction(reach: Reach, p: PioPlayer, at: number[], freq: Uint8Array): Reach {
  const r = new Float64Array(reach[p].length);
  at.forEach((h, k) => (r[h] = (reach[p][h] * freq[k]) / STEPS));
  return { ...reach, [p]: r };
}

const key = { OOP: "oop", IP: "ip" } as const;
const other = (p: PioPlayer): PioPlayer => (p === "OOP" ? "IP" : "OOP");

/** The solver's node after `t` at a decision. */
function childOf(node: PioNode, t: string, stack: number): PioNode {
  const p = node.player!;
  const him = other(p);
  const pot: PioPot = { ...node.pot };
  let player: PioPlayer | undefined;
  if (t.startsWith("b")) {
    pot[key[p]] = Number(t.slice(1));
    player = him;
  } else if (t === "c") {
    if (pot[key[him]] > pot[key[p]]) pot[key[p]] = pot[key[him]];
    else if (p === "OOP") player = him;
  }
  const over = t === "f" || node.board.length >= 5 || Math.max(pot.oop, pot.ip) >= stack;
  return { ...node, id: `${node.id}:${t}`, last: t, pot, player, type: player ? `${player}_DEC` : over ? "END_NODE" : "SPLIT_NODE" };
}

const cardNode = (node: PioNode, c: string): PioNode => ({ ...node, id: `${node.id}:${c}`, last: c, board: [...node.board, c], player: "OOP", type: "OOP_DEC" });

/* ---------------------------------------------------------------- export */

export type ExportOptions = {
  turns: string[];
  /** 0–1: the flop first, then each line's turns. */
  onProgress?: (done: number) => void;
  /** Stops between two solver requests. */
  signal?: AbortSignal;
};

export type SavedTree = { header: Header; columns: Map<string, Columns> };

/** Frequencies in `STEPS`ths that add up to it: the largest remainders take what rounding left. */
export function inSteps(freqs: number[]): number[] {
  const total = freqs.reduce((a, x) => a + Math.max(0, x), 0);
  if (!(total > 0)) return freqs.map((_, i) => (i === freqs.length - 1 ? STEPS : 0));
  const exact = freqs.map((x) => (Math.max(0, x) / total) * STEPS);
  const out = exact.map(Math.floor);
  const order = exact.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let left = STEPS - out.reduce((a, x) => a + x, 0), k = 0; left > 0; left--, k++) out[order[k][1]]++;
  return out;
}

const byKind = (a: string, b: string) => {
  const [x, y] = [comboToHand(a), comboToHand(b)];
  const r = (h: string, i: number) => RANKS.indexOf(h[i] as (typeof RANKS)[number]);
  return r(x, 0) - r(y, 0) || r(x, 1) - r(y, 1) || x.localeCompare(y) || a.localeCompare(b);
};

/** Reads a save's flop and turns. */
export async function exportTree(src: Source, file: string, o: ExportOptions): Promise<SavedTree> {
  o.signal?.throwIfAborted();
  const [save, order] = await Promise.all([src.tree(file), src.handOrder()]);
  const { first, board } = save;
  const combos = order.map((h) => normalizeCombo(h) ?? h);
  const weight = (v: PioVector, i: number) => (combos[i] && !comboCards(combos[i]).some((c) => board.includes(c)) ? Math.round(Math.max(0, v[i] ?? 0) * WEIGHT) : 0);
  const at = combos
    .map((_, i) => i)
    .filter((i) => weight(save.ranges.oop, i) > 0 || weight(save.ranges.ip, i) > 0)
    .sort((a, b) => byKind(combos[a], combos[b]));
  if (!at.some((i) => weight(save.ranges.oop, i) > 0) || !at.some((i) => weight(save.ranges.ip, i) > 0)) throw new Error("its ranges are empty");
  const hands = at.map((i) => combos[i]);
  const header: Omit<Header, "tree"> = {
    v: VERSION,
    file,
    board,
    stack: save.effectiveStack,
    pot: [first.pot.oop, first.pot.ip, first.pot.start],
    id: first.id,
    player: first.player ?? "OOP",
    turns: [],
    hands,
    oop: at.map((i) => weight(save.ranges.oop, i)),
    ip: at.map((i) => weight(save.ranges.ip, i)),
  };
  const start = startReach(header);
  const columns = new Map<string, Columns>();
  /** Turns are read once the flop is: how much there is to read is known then. */
  const later: { node: PioNode; into: Record<string, TreeNode>; reach: Reach; share: number }[] = [];

  const decide = async (id: string, reach: Reach, share: number): Promise<TreeNode> => {
    o.signal?.throwIfAborted();
    const d = await src.decision(file, id);
    const kept = within(start[d.player], reach[d.player]);
    const tokens = d.children.map((c) => c.last ?? c.id.split(":").at(-1)!);
    const n = kept.length;
    const A = tokens.length;
    const pot = d.node.pot.oop + d.node.pot.ip + d.node.pot.start;
    const cols: Columns = { freq: new Uint8Array(A * n), best: new Int16Array(n), loss: new Uint8Array(A * n) };
    kept.forEach((h, k) => {
      const i = at[h];
      inSteps(d.strategy.map((row) => row[i] ?? 0)).forEach((x, a) => (cols.freq[a * n + k] = x));
      // Folding wins no part of the pot: its EV is 0, whatever the solver read.
      const evs = tokens.map((t, a) => (t === "f" ? 0 : d.stats?.childEv[a]?.[i]));
      if (evs.some((x) => x == null || !Number.isFinite(x))) {
        cols.best[k] = NO_EV;
        return;
      }
      const best = Math.max(...(evs as number[]));
      const unit = pot * EV_STEP;
      cols.best[k] = Math.max(-32767, Math.min(32767, Math.round(best / unit)));
      evs.forEach((x, a) => (cols.loss[a * n + k] = Math.min(255, Math.round((best - x!) / unit))));
    });
    columns.set(id, cols);
    const total = kept.reduce((s, h) => s + reach[d.player][h], 0);
    const next: (TreeNode | 0)[] = [];
    for (let a = 0; a < A; a++) {
      const freq = cols.freq.subarray(a * n, (a + 1) * n);
      const child = d.children[a];
      const line = total > 0 ? (share * kept.reduce((s, h, k) => s + (reach[d.player][h] * freq[k]) / STEPS, 0)) / total : 0;
      const over = tokens[a] === "f" || child.type === "END_NODE" || (!child.player && child.board.length >= 4);
      if (over || line < RARE) {
        next.push(0);
        continue;
      }
      const after = afterAction(reach, d.player, kept, freq);
      if (child.player) next.push(await decide(child.id, after, line));
      else {
        const into: Record<string, TreeNode> = {};
        if (o.turns.length) later.push({ node: child, into, reach: after, share: line });
        next.push(o.turns.length ? { c: into } : 0);
      }
    }
    return { a: tokens, n: next };
  };

  const tree = await decide(first.id, start, 1);
  const flop = 0.05;
  o.onProgress?.(later.length ? flop : 1);
  const turns = new Set<string>();
  const steps = later.length * o.turns.length;
  let done = 0;
  for (const { node, into, reach, share } of later) {
    const cards = (await src.node(file, node.id)).children;
    for (const t of o.turns) {
      const card = cards.find((c) => c.last === t);
      if (card && !board.includes(t)) {
        into[t] = await decide(card.id, afterCard(reach, hands, t), share);
        turns.add(t);
      }
      done++;
      o.onProgress?.(1 - ((1 - flop) * (steps - done)) / steps);
    }
  }
  return { header: { ...header, turns: o.turns.filter((t) => turns.has(t)), tree }, columns };
}

/* ------------------------------------------------------------- transport */

const through = async (bytes: BlobPart, by: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(by as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer());

/** Every decision, in the order of the bytes. */
function visit(h: Header, see: (node: PioNode, n: Extract<TreeNode, { a: string[] }>, reach: Reach, kept: number[]) => Uint8Array[]) {
  const start = startReach(h);
  const go = (node: PioNode, n: TreeNode | 0, reach: Reach) => {
    if (!n) return;
    if ("c" in n) {
      for (const [card, next] of Object.entries(n.c)) go(cardNode(node, card), next, afterCard(reach, h.hands, card));
      return;
    }
    const kept = within(start[node.player!], reach[node.player!]);
    const freqs = see(node, n, reach, kept);
    n.a.forEach((t, i) => n.n[i] && go(childOf(node, t, h.stack), n.n[i], afterAction(reach, node.player!, kept, freqs[i])));
  };
  const [oop, ip, begin] = h.pot;
  go({ id: h.id, type: `${h.player}_DEC`, player: h.player, board: h.board, pot: { oop, ip, start: begin }, children: 0, flags: [], solved: true }, h.tree, start);
}

/** gzip, in base64: what is stored and sent. */
export async function encodeTree({ header, columns }: SavedTree): Promise<string> {
  const parts: Uint8Array[] = [];
  const head = new TextEncoder().encode(JSON.stringify(header));
  parts.push(new Uint8Array(new Uint32Array([head.length]).buffer), head);
  visit(header, (node, n, _reach, kept) => {
    const { freq, best, loss } = columns.get(node.id)!;
    const K = kept.length;
    const row = (x: Uint8Array, a: number) => x.subarray(a * K, (a + 1) * K);
    // The last action is what the others leave.
    for (let a = 0; a < n.a.length - 1; a++) parts.push(row(freq, a));
    // Differences from one hand to the next, low bytes then high ones.
    const low = new Uint8Array(K);
    const high = new Uint8Array(K);
    let last = 0;
    best.forEach((x, k) => {
      const diff = (x - last) & 0xffff;
      last = x;
      low[k] = diff & 0xff;
      high[k] = diff >> 8;
    });
    parts.push(low, high);
    // Folding is worth 0: its loss is known.
    n.a.forEach((t, a) => t !== "f" && parts.push(row(loss, a)));
    return n.a.map((_, a) => row(freq, a));
  });
  const bytes = await through(await new Blob(parts as BlobPart[]).arrayBuffer(), new CompressionStream("gzip"));
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const UNREADABLE = "This tree can't be read: send it again from aderugy-desktop";

export async function decodeTree(data: string): Promise<SavedTree> {
  const bytes = await through(
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    new DecompressionStream("gzip"),
  );
  let at = 4 + new DataView(bytes.buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, at))) as Header;
  if (header?.v !== VERSION) throw new Error(UNREADABLE);
  const columns = new Map<string, Columns>();
  visit(header, (node, n, _reach, kept) => {
    const K = kept.length;
    const A = n.a.length;
    const take = () => {
      if (at + K > bytes.length) throw new Error(UNREADABLE);
      return bytes.subarray(at, (at += K));
    };
    const freq = new Uint8Array(A * K);
    const loss = new Uint8Array(A * K);
    const best = new Int16Array(K);
    freq.fill(STEPS, (A - 1) * K);
    for (let a = 0; a < A - 1; a++) {
      const col = take();
      freq.set(col, a * K);
      for (let k = 0; k < K; k++) freq[(A - 1) * K + k] -= col[k];
    }
    const low = take();
    const high = take();
    let last = 0;
    for (let k = 0; k < K; k++) best[k] = last = ((last + low[k] + (high[k] << 8)) << 16) >> 16;
    n.a.forEach((t, a) => {
      if (t !== "f") loss.set(take(), a * K);
      else for (let k = 0; k < K; k++) loss[a * K + k] = best[k] === NO_EV ? 0 : Math.min(255, best[k]);
    });
    columns.set(node.id, { freq, best, loss });
    return n.a.map((_, a) => freq.subarray(a * K, (a + 1) * K));
  });
  return { header, columns };
}

/* ------------------------------------------------------------------ play */

/**
 * A saved tree, played as `hero`: the villain takes no action whose
 * follow-up was left out, unless there is no other.
 */
export function treeSource({ header: h, columns }: SavedTree, hero: PioPlayer): Source {
  type Stop = { node: PioNode; next: PioNode[]; n?: Extract<TreeNode, { a: string[] }>; reach?: Reach; kept?: number[] };
  const stops = new Map<string, Stop>();
  const cards = (node: PioNode, n: TreeNode | 0) => {
    if (n && "c" in n) stops.set(node.id, { node, next: Object.keys(n.c).map((c) => cardNode(node, c)) });
  };
  let first: PioNode | null = null;
  visit(h, (node, n, reach, kept) => {
    first ??= node;
    const next = n.a.map((t) => childOf(node, t, h.stack));
    next.forEach((c, i) => cards(c, n.n[i]));
    stops.set(node.id, { node, next, n, reach, kept });
    const { freq } = columns.get(node.id)!;
    return n.a.map((_, a) => freq.subarray(a * kept.length, (a + 1) * kept.length));
  });
  const size = h.hands.length;
  const vector = (p: PioPlayer): PioVector => h[key[p]].map((x) => x / WEIGHT);
  /** Nothing was kept after an action of the villain's that goes on. */
  const cut = (c: PioNode, n: TreeNode | 0) => !n && c.type !== "END_NODE" && (!!c.player || (h.turns.length > 0 && c.board.length < 4));
  return {
    handOrder: async () => h.hands,
    tree: async (file) => ({
      file,
      board: h.board,
      root: first!,
      first: first!,
      effectiveStack: h.stack,
      info: {},
      infoBoardMatches: true,
      ranges: { oop: vector("OOP"), ip: vector("IP") },
    }),
    node: async (_file, id) => ({ children: stops.get(id)?.next ?? [] }),
    decision: async (file, id) => {
      const s = stops.get(id);
      const none = (): PioVector => new Array<number | null>(size).fill(null);
      if (!s?.n) {
        // Left out: the hand has nothing more to play.
        const street = id.split(":").at(-1)!;
        const node: PioNode = { ...first!, id, last: street, player: other(hero) };
        return { file, node, player: node.player!, children: [], strategy: [], range: none(), ms: 0 } satisfies PioDecision;
      }
      const { node, next, n } = s;
      const kept = s.kept!;
      const K = kept.length;
      const p = node.player!;
      const { freq, best, loss } = columns.get(id)!;
      const unit = EV_STEP * (node.pot.oop + node.pot.ip + node.pot.start);
      const spread = (value: (k: number) => number | null, rest: number | null): PioVector => {
        const out = new Array<number | null>(size).fill(rest);
        kept.forEach((i, k) => (out[i] = value(k)));
        return out;
      };
      const open = n.a.map((_, a) => p === hero || !cut(next[a], n.n[a]));
      const strategy = n.a.map((_, a) =>
        spread((k) => {
          const f = freq[a * K + k] / STEPS;
          return open[a] || !n.a.some((_, b) => open[b] && freq[b * K + k] > 0) ? f : 0;
        }, 0),
      );
      const range = spread((k) => s.reach![p][kept[k]], 0);
      return {
        file,
        node,
        player: p,
        children: next,
        strategy,
        range,
        villainRange: Array.from(s.reach![other(p)]),
        stats: {
          unit: "chips",
          equity: none(),
          equityWeights: none(),
          equityTotal: 0,
          ev: none(),
          evWeights: none(),
          childEv: n.a.map((t, a) => spread((k) => (t === "f" ? 0 : best[k] === NO_EV ? null : (best[k] - loss[a * K + k]) * unit), null)),
          notes: [],
        },
        ms: 0,
      } satisfies PioDecision;
    },
  };
}
