/**
 * Packs: hands dealt ahead on PioSOLVER saves, to train without the saves nor
 * the solver (on a phone). aderugy-desktop makes them, the site plays them.
 *
 * A save's strategies are far too big to send: 1326 combos at every node. A
 * hand needs very little of them. Both combos, the turn and what the villain
 * does after each of hero's actions are drawn when the pack is made; what is
 * kept is hero's own combo at each decision he can reach: a frequency and an
 * EV per action. A few hundred bytes a hand, once compressed.
 *
 * - Only the actions the solver plays go on: after another one the trainer
 *   stops the hand anyway (`stopsHand`).
 * - The river is never dealt.
 * - `packSource` gives a hand back as a `Source` with two combos in it, so
 *   that `pioHand` plays it like a hand on the save itself.
 */

import { comboCards } from "../solver/cards";
import { normalizeCombo } from "../solver/csvImport";
import type { PioDecision, PioNode, PioPlayer, PioPot } from "../solver/pio";
import { pickWeighted } from "./deal";
import { dealBoth, type HeroSide, OFF_RANGE, type PioHand, playOn, type Source, startHand } from "./pioHand";
import { playableFreqs } from "./score";

/**
 * What follows an action, or a card.
 * - hero's decision: `a` the actions (Pio tokens), `f` their frequencies (1/10000), `e` their EVs (1/10 chip), `n` what follows each.
 * - villain's: `v` the action he takes. - a card dealt: `c`.
 * - null: the hand is over, or nothing was kept there.
 */
export type PackNode = { a: string[]; f: number[]; e?: (number | null)[]; n: (PackNode | null)[] } | { v: string; n: PackNode | null } | { c: string; n: PackNode | null };

export type PackSave = { file: string; board: string[]; stack: number; pot: [oop: number, ip: number, start: number]; id: string; player: PioPlayer };

export type PackHand = {
  /** Index in `saves`. */
  s: number;
  /** Hero is out of position. */
  oop: boolean;
  /** Both combos, out of position first. */
  c: [string, string];
  n: PackNode | null;
};

export type PackStreets = "turn" | "one";

export type Pack = { v: 1; streets: PackStreets; saves: PackSave[]; hands: PackHand[] };

/* ------------------------------------------------------------------ make */

export type MakeOptions = {
  hero: HeroSide;
  streets: PackStreets;
  count: number;
  rand?: () => number;
  /** After each hand. */
  onHand?: (done: number) => void;
  /** Saves that could not be read are left out. */
  onSkip?: (file: string, why: unknown) => void;
  /** Stops between two solver requests. */
  signal?: AbortSignal;
};

/** Deals `count` hands over the saves, one save after the other (the solver holds one at a time). */
export async function makePack(src: Source, files: string[], o: MakeOptions): Promise<Pack> {
  const rand = o.rand ?? Math.random;
  const pack: Pack = { v: 1, streets: o.streets, saves: [], hands: [] };
  const left = [...files];
  while (left.length && pack.hands.length < o.count) {
    const [file] = left.splice(Math.min(left.length - 1, Math.floor(rand() * left.length)), 1);
    // What is left to deal, shared between the saves left.
    const share = Math.ceil((o.count - pack.hands.length) / (left.length + 1));
    const kept = new Map<string, Promise<PioDecision>>();
    try {
      const [tree, order] = await Promise.all([src.tree(file), src.handOrder()]);
      const flop = tree.first.board.length;
      const cached: Source = {
        ...src,
        // Every hand of the save goes through the same nodes before the first card.
        decision: (f, id) => {
          o.signal?.throwIfAborted();
          const known = kept.get(id);
          if (known) return known;
          const d = src.decision(f, id);
          void d.then((x) => x.node.board.length === flop && kept.set(id, d)).catch(() => {});
          return d;
        },
      };
      const { oop, ip, start } = tree.first.pot;
      const save: PackSave = { file, board: tree.board, stack: tree.effectiveStack, pot: [oop, ip, start], id: tree.first.id, player: tree.first.player ?? "OOP" };
      const s = pack.saves.length;
      for (let i = 0; i < share; i++) {
        const index = dealBoth(tree.ranges.oop, tree.ranges.ip, order, tree.board, rand);
        if (!index) throw new Error("no hand can be dealt from its ranges");
        const hero: PioPlayer = o.hero === "both" ? (rand() < 0.5 ? "OOP" : "IP") : o.hero;
        const c: [string, string] = [normalizeCombo(order[index.OOP])!, normalizeCombo(order[index.IP])!];
        const n = await walk(cached, file, tree.first, { hero, index, out: c.flatMap((x) => [...comboCards(x)]), stack: save.stack, streets: o.streets, rand, turn: null });
        if (i === 0) pack.saves.push(save);
        pack.hands.push({ s, oop: hero === "OOP", c, n });
        o.onHand?.(pack.hands.length);
      }
    } catch (e) {
      if (o.signal?.aborted) throw e;
      // Off or busy, the solver fails for every save.
      const code = (e as { code?: string }).code;
      if (code && !["not_found", "not_cfr", "forbidden_path", "solver_error"].includes(code)) throw e;
      o.onSkip?.(file, e);
    }
  }
  return pack;
}

type Walk = {
  hero: PioPlayer;
  index: Record<PioPlayer, number>;
  /** Both players' cards. */
  out: string[];
  stack: number;
  streets: PackStreets;
  rand: () => number;
  /** The hand's turn: the same whatever hero does, as far as the save has it. */
  turn: string | null;
};

const num = (x: number | null | undefined, k: number) => (x == null || !Number.isFinite(x) ? null : Math.round(x * k));

async function walk(src: Source, file: string, node: PioNode, w: Walk): Promise<PackNode | null> {
  if (!node.player) {
    const over = node.last === "f" || node.type === "END_NODE" || Math.max(node.pot.oop, node.pot.ip) >= w.stack;
    if (over || w.streets === "one" || node.board.length >= 4) return null;
    const cards = (await src.node(file, node.id)).children.filter((c) => c.last && !w.out.includes(c.last) && !node.board.includes(c.last));
    const pick = cards.find((c) => c.last === w.turn) ?? pickWeighted(cards, () => 1, w.rand);
    if (!pick) return null;
    w.turn ??= pick.last!;
    return { c: pick.last!, n: await decide(src, file, pick.id, w) };
  }
  return decide(src, file, node.id, w);
}

async function decide(src: Source, file: string, id: string, w: Walk): Promise<PackNode | null> {
  const d = await src.decision(file, id);
  const at = w.index[d.player];
  const vector = d.strategy.map((row) => row[at] ?? 0);
  const token = (c: PioNode) => c.last ?? c.id.split(":").at(-1)!;
  if (d.player !== w.hero) {
    const child = pickWeighted(d.children, (c) => vector[d.children.indexOf(c)], w.rand);
    return child && { v: token(child), n: await walk(src, file, child, w) };
  }
  const played = playableFreqs(vector);
  if ((d.range[at] ?? 0) < OFF_RANGE || !played) return null;
  const n: (PackNode | null)[] = [];
  for (const [i, c] of d.children.entries()) n.push(played[i] > 0 ? await walk(src, file, c, w) : null);
  const e = d.children.map((c, i) => (token(c) === "f" ? 0 : num(d.stats?.childEv[i]?.[at], 10)));
  return { a: d.children.map(token), f: vector.map((x) => num(x, 10000)!), ...(e.some((x) => x != null) ? { e } : {}), n };
}

/* ------------------------------------------------------------------ play */

/** The solver's node after `t` at a decision of `p`. */
function childOf(node: PioNode, t: string): PioNode {
  const p = node.player!;
  const him: PioPlayer = p === "OOP" ? "IP" : "OOP";
  const pot: PioPot = { ...node.pot };
  const key = { OOP: "oop", IP: "ip" } as const;
  let player: PioPlayer | undefined;
  if (t.startsWith("b")) {
    pot[key[p]] = Number(t.slice(1));
    player = him;
  } else if (t === "c") {
    if (pot[key[him]] > pot[key[p]]) pot[key[p]] = pot[key[him]];
    else if (p === "OOP") player = him;
  }
  return { ...node, id: `${node.id}:${t}`, last: t, pot, player, type: player ? `${player}_DEC` : t === "f" ? "END_NODE" : "SPLIT_NODE" };
}

/** A packed hand as a `Source` holding two combos: the players' own. */
export function packSource(pack: Pack, h: PackHand): Source {
  const save = pack.saves[h.s];
  const [oop, ip, start] = save.pot;
  const first: PioNode = {
    id: save.id,
    type: `${save.player}_DEC`,
    player: save.player,
    board: save.board,
    pot: { oop, ip, start },
    children: 0,
    flags: [],
    solved: true,
  };
  const at = new Map<string, { node: PioNode; n: PackNode | null }>();
  const add = (node: PioNode, n: PackNode | null) => {
    at.set(node.id, { node, n });
    if (!n) return;
    if ("a" in n) n.a.forEach((t, i) => add(childOf(node, t), n.n[i]));
    else if ("v" in n) add(childOf(node, n.v), n.n);
    else add({ ...node, id: `${node.id}:${n.c}`, last: n.c, board: [...node.board, n.c], player: "OOP", type: "OOP_DEC" }, n.n);
  };
  add(first, h.n);
  const both = (x: number | null) => [x, x];
  return {
    handOrder: async () => h.c,
    tree: async (file) => ({
      file,
      board: save.board,
      root: first,
      first,
      effectiveStack: save.stack,
      info: {},
      infoBoardMatches: true,
      ranges: { oop: [1, 0], ip: [0, 1] },
    }),
    node: async (_file, id) => {
      const x = at.get(id);
      const n = x?.n;
      return { children: n && "c" in n ? [at.get(`${id}:${n.c}`)!.node] : [] };
    },
    decision: async (file, id) => {
      const x = at.get(id);
      if (!x) throw new Error("This hand has nothing here");
      const { node, n } = x;
      const base = { file, node, player: node.player!, ms: 0 };
      if (!n || "c" in n) return { ...base, children: [], strategy: [], range: both(0) } satisfies PioDecision;
      if ("v" in n) return { ...base, children: [at.get(`${id}:${n.v}`)!.node], strategy: [both(1)], range: both(1) } satisfies PioDecision;
      const none = both(null);
      return {
        ...base,
        children: n.a.map((t) => at.get(`${id}:${t}`)!.node),
        strategy: n.f.map((f) => both(f / 10000)),
        range: both(1),
        stats: {
          unit: "chips",
          equity: none,
          equityWeights: none,
          equityTotal: 0,
          ev: none,
          evWeights: none,
          childEv: n.a.map((_, i) => both(n.e?.[i] == null ? null : n.e[i]! / 10)),
          notes: [],
        },
      } satisfies PioDecision;
    },
  };
}

/** The packed hand, up to hero's first decision. */
export const startPacked = (pack: Pack, h: PackHand): Promise<PioHand> =>
  startHand(packSource(pack, h), pack.saves[h.s].file, h.oop ? "OOP" : "IP", { streets: pack.streets });

export const playPacked = (pack: Pack, h: PackHand, hand: PioHand): Promise<PioHand> => playOn(packSource(pack, h), hand, { streets: pack.streets });

/* ------------------------------------------------------------- transport */

const through = async (bytes: BlobPart, by: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(by as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer());

/** gzip, in base64: what is stored and sent. */
export async function encodePack(pack: Pack): Promise<string> {
  const bytes = await through(JSON.stringify(pack), new CompressionStream("gzip"));
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function decodePack(data: string): Promise<Pack> {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const pack = JSON.parse(new TextDecoder().decode(await through(bytes, new DecompressionStream("gzip")))) as Pack;
  if (pack?.v !== 1 || !Array.isArray(pack.hands)) throw new Error("This pack can't be read: send it again from aderugy-desktop");
  return pack;
}
