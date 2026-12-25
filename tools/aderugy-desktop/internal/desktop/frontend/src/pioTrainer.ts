/**
 * Training on PioSOLVER saves: groups of saves, and playing a hand down a
 * save's tree. Pure logic: the bridge comes in as a `Source` and randomness is
 * injected, so tests run both. The page is `pages/Trainer.tsx`.
 *
 * - Both players are dealt a combo from their ranges at the start of the tree,
 *   card removal included, and the villain plays *his* combo's strategy: his
 *   showdown hands come up as often as the solver has them.
 * - Cards are dealt uniformly among those left. Rivers the save doesn't hold
 *   are re-solved by PioSOLVER on the fly.
 * - Hero's answers are graded like the site's trainers (`lib/trainer/score`):
 *   a roll 0–99 picks the action in the combo's frequencies. On top of it, the
 *   EV given up against the combo's best action.
 * - The hand it builds is the site's `Hand` with the solver's data added, so
 *   the table, the replay and the recap are the site's components.
 */

import { comboCards, comboToHand } from "@/lib/solver/cards";
import { CHIPS_PER_BB, normalizeCombo } from "@/lib/solver/csvImport";
import type { HandState, LogEntry } from "@/lib/solver/gameState";
import { pioActions, seatsFromPath, toStrategyActions, type PioAction, type PioDecision, type PioNode, type PioPlayer, type PioPot, type PioTree, type PioVector } from "@/lib/solver/pio";
import { POSTFLOP_ORDER, type Seat } from "@/lib/solver/seats";
import type { Street } from "@/lib/solver/types";
import { pickWeighted } from "@/lib/trainer/deal";
import type { Decision, Hand, Step } from "@/lib/trainer/play";
import { playableFreqs, rollRng, scoreAnswer } from "@/lib/trainer/score";
import type { EndReason, Grade } from "@/lib/trainer/types";

/* ---------------------------------------------------------------- groups */

/** A save, or a folder standing for every save below it (new ones included). */
export type Member = { kind: "dir" | "cfr"; path: string };

export type HeroSide = PioPlayer | "both";

/** How far a hand goes: to its end, no further than the turn, or the first street hero plays. */
export type Streets = "all" | "turn" | "one";

export type Group = {
  id: string;
  name: string;
  members: Member[];
  hero: HeroSide;
  streets: Streets;
  /** Tables played at once. */
  tables: number;
};

export const TABLES = [1, 2, 3, 4];

export function newGroup(name: string): Group {
  return { id: crypto.randomUUID(), name, members: [], hero: "both", streets: "all", tables: 1 };
}

/** Groups as stored, whatever is in there. */
export function parseGroups(raw: unknown): Group[] {
  if (!Array.isArray(raw)) return [];
  // `oneStreet`: groups stored before there was a choice of streets.
  return raw.flatMap((g: (Partial<Group> & { oneStreet?: boolean }) | null) => {
    if (!g || typeof g.id !== "string" || typeof g.name !== "string") return [];
    const members = (Array.isArray(g.members) ? g.members : []).filter(
      (m) => m && (m.kind === "dir" || m.kind === "cfr") && typeof m.path === "string",
    );
    return [
      {
        id: g.id,
        name: g.name,
        members,
        hero: g.hero === "OOP" || g.hero === "IP" ? g.hero : "both",
        streets: g.streets === "turn" || g.streets === "one" || g.streets === "all" ? g.streets : g.oneStreet === true ? "one" : "all",
        tables: TABLES.includes(g.tables as number) ? (g.tables as number) : 1,
      } satisfies Group,
    ];
  });
}

/** Is `path` in the group, by itself or through a folder above it? */
export function covered(members: Member[], path: string): "own" | "folder" | null {
  if (members.some((m) => m.path === path)) return "own";
  return members.some((m) => m.kind === "dir" && path.startsWith(`${m.path}/`)) ? "folder" : null;
}

/** Adds a save or a folder; a folder takes in what was already listed below it. */
export function addMember(members: Member[], m: Member): Member[] {
  if (covered(members, m.path)) return members;
  const kept = m.kind === "dir" ? members.filter((x) => !x.path.startsWith(`${m.path}/`)) : members;
  return [...kept, m];
}

export const baseName = (path: string) => (path.split("/").pop() ?? path).replace(/\.cfr$/i, "");

type Listing = (dir: string) => Promise<{ entries: { path: string; kind: "dir" | "cfr" }[] }>;

const MAX_DIRS = 500;

/** Every save of the group, folders read now. A folder that is gone is reported, not fatal. */
export async function expand(members: Member[], list: Listing): Promise<{ files: string[]; missing: string[] }> {
  const files = new Set(members.filter((m) => m.kind === "cfr").map((m) => m.path));
  const missing: string[] = [];
  const own = new Set(members.filter((m) => m.kind === "dir").map((m) => m.path));
  const queue = [...own];
  for (let i = 0; i < queue.length && i < MAX_DIRS; i++) {
    try {
      for (const e of (await list(queue[i])).entries) {
        if (e.kind === "cfr") files.add(e.path);
        else if (!queue.includes(e.path)) queue.push(e.path);
      }
    } catch {
      if (!own.has(queue[i])) continue;
      missing.push(queue[i]);
    }
  }
  return { files: [...files], missing };
}

/** Saves in random order, each once before any comes back, never twice in a row. */
export function fileBag(files: string[], rand: () => number = Math.random): () => string | null {
  let left: string[] = [];
  let last: string | null = null;
  return () => {
    if (files.length === 0) return null;
    if (left.length === 0) left = [...files];
    const pool = left.length > 1 || files.length === 1 ? left.filter((f) => f !== last || files.length === 1) : left;
    const from = pool.length ? pool : files.filter((f) => f !== last);
    const f = from[Math.min(from.length - 1, Math.floor(rand() * from.length))];
    left = left.filter((x) => x !== f);
    last = f;
    return f;
  };
}

/* ----------------------------------------------------------------- stats */

export type Tally = {
  hands: number;
  perfect: number;
  decisions: number;
  correct: number;
  blunders: number;
  /** bb given up, over `evDecisions` decisions whose EVs are known. */
  evLoss: number;
  evDecisions: number;
};

export const NO_TALLY: Tally = { hands: 0, perfect: 0, decisions: 0, correct: 0, blunders: 0, evLoss: 0, evDecisions: 0 };

export type GroupStats = {
  total: Tally;
  files: Record<string, Tally>;
  /** Most recent first. */
  sessions: { id: string; at: string; tally: Tally }[];
};

export const NO_STATS: GroupStats = { total: NO_TALLY, files: {}, sessions: [] };

const MAX_SESSIONS = 50;

export function parseStats(raw: unknown): GroupStats {
  const s = raw as Partial<GroupStats> | null;
  if (!s || typeof s !== "object" || !s.total) return NO_STATS;
  return { total: { ...NO_TALLY, ...s.total }, files: s.files ?? {}, sessions: Array.isArray(s.sessions) ? s.sessions : [] };
}

export function sumTally(a: Tally, b: Tally): Tally {
  return {
    hands: a.hands + b.hands,
    perfect: a.perfect + b.perfect,
    decisions: a.decisions + b.decisions,
    correct: a.correct + b.correct,
    blunders: a.blunders + b.blunders,
    evLoss: a.evLoss + b.evLoss,
    evDecisions: a.evDecisions + b.evDecisions,
  };
}

/** One answer. */
export function answerTally(ask: Ask): Tally {
  const grade: Grade | undefined = ask.scored?.grade;
  if (!grade) return NO_TALLY;
  const loss = evLoss(ask);
  return {
    ...NO_TALLY,
    decisions: 1,
    correct: grade === "correct" ? 1 : 0,
    blunders: grade === "blunder" ? 1 : 0,
    evLoss: loss ?? 0,
    evDecisions: loss == null ? 0 : 1,
  };
}

/** An action the solver doesn't play: the hand stops there to show it. */
export const stopsHand = (d: Ask): boolean => d.scored?.grade === "blunder" || d.scored?.grade === "mistake";

/** The first answer against the roll only: the hand goes on, and says it at its end. -1 when there is none. */
export const rollMiss = (h: PioHand): number => h.decisions.findIndex((d) => d.scored?.grade === "wrong_band");

/** A finished hand, its answers left out (they count as they are given). */
export function handTally(h: PioHand): Tally {
  const perfect = h.decisions.length > 0 && h.decisions.every((d) => d.scored?.grade === "correct");
  return { ...NO_TALLY, hands: 1, perfect: perfect ? 1 : 0 };
}

export function addToStats(s: GroupStats, session: { id: string; at: string }, file: string, t: Tally): GroupStats {
  const cur = s.sessions.find((x) => x.id === session.id);
  const sessions = cur
    ? s.sessions.map((x) => (x === cur ? { ...x, tally: sumTally(x.tally, t) } : x))
    : [{ ...session, tally: t }, ...s.sessions].slice(0, MAX_SESSIONS);
  return {
    total: sumTally(s.total, t),
    files: { ...s.files, [file]: sumTally({ ...NO_TALLY, ...s.files[file] }, t) },
    sessions,
  };
}

export const accuracy = (t: Tally) => (t.decisions ? (100 * t.correct) / t.decisions : null);
export const avgLoss = (t: Tally) => (t.evDecisions ? t.evLoss / t.evDecisions : null);

/* ------------------------------------------------------------------ hand */

export type Source = {
  tree: (file: string) => Promise<PioTree>;
  node: (file: string, id: string) => Promise<{ children: PioNode[] }>;
  /** With its stats, rivers the save doesn't hold solved on the fly. */
  decision: (file: string, id: string) => Promise<PioDecision>;
  handOrder: () => Promise<string[]>;
};

/** A hero decision with what the solver says about it. */
export type Ask = Decision & {
  data: PioDecision;
  options: PioAction[];
  /** Pot when the street's betting started. */
  street: PioPot;
  /** EV of each action for hero's combo, bb. */
  evs: (number | null)[];
};

/** What stays the same during the hand. */
type Table = {
  file: string;
  hero: PioPlayer;
  seats: Record<PioPlayer, Seat>;
  stack: number;
  handOrder: string[];
  /** Solver index of each player's combo. */
  index: Record<PioPlayer, number>;
  /** Pot when the current street's betting started. */
  street: PioPot;
};

export type PioHand = Omit<Hand, "decisions" | "pending"> & { decisions: Ask[]; pending: Ask | null; table: Table };

export type PlayOptions = { streets?: Streets; rand?: () => number };

const STREETS: Record<number, Street> = { 3: "flop", 4: "turn", 5: "river" };
const bb = (chips: number) => chips / CHIPS_PER_BB;
const opponent = (p: PioPlayer): PioPlayer => (p === "OOP" ? "IP" : "OOP");
/** Below this reach the solver never brings the combo here: its strategy is noise. */
const OFF_RANGE = 1e-4;

/** The seats named in the save's path; BB vs BTN when it names none. */
export function seatsOf(file: string): { seats: Record<PioPlayer, Seat>; known: boolean } {
  const s = seatsFromPath(file);
  if (!s) return { seats: { OOP: "BB", IP: "BTN" }, known: false };
  const [a, b] = [...s].sort((x, y) => POSTFLOP_ORDER.indexOf(x) - POSTFLOP_ORDER.indexOf(y));
  return { seats: { OOP: a, IP: b }, known: true };
}

/** The table at a solver node. `actor`: who acted to get there. */
function stateAt(t: Omit<Table, "index">, node: PioNode, log: LogEntry[], actor: PioPlayer | null): HandState {
  const { oop, ip, start } = node.pot;
  const last = node.last ?? "";
  const fold = last === "f";
  // A call or a check behind sweeps the bets in: a card, or the showdown, follows.
  const closed = !node.player && !fold;
  const board = node.board;
  const total = bb(oop + ip + start);
  const allIn = Math.max(oop, ip) >= t.stack;
  const { OOP, IP } = t.seats;
  const over = fold || (closed && (board.length >= 5 || allIn || node.type === "END_NODE"));
  const street = STREETS[board.length] ?? "flop";
  return {
    players: [OOP, IP],
    street,
    board,
    center: closed ? total : bb(t.street.oop + t.street.ip + start),
    bets: closed ? { [OOP]: 0, [IP]: 0 } : { [OOP]: bb(oop - t.street.oop), [IP]: bb(ip - t.street.ip) },
    stacks: { [OOP]: Math.max(0, bb(t.stack - oop)), [IP]: Math.max(0, bb(t.stack - ip)) },
    status: over ? "over" : closed ? "deal" : "betting",
    toAct: node.player ? t.seats[node.player] : null,
    nextStreet: closed && !over ? (STREETS[board.length + 1] ?? null) : null,
    terminal: !over
      ? null
      : fold && actor
        ? { kind: "fold", winner: t.seats[opponent(actor)], potBb: total }
        : { kind: board.length < 5 ? "allin" : "showdown", potBb: total },
    acted: [],
    bettingFrom: "flop",
    log,
    manual: false,
  };
}

function logEntry(t: Table, d: PioDecision, a: PioAction): LogEntry {
  const pot = d.node.pot;
  const theirs = bb(d.player === "OOP" ? pot.ip - t.street.ip : pot.oop - t.street.oop);
  return {
    street: STREETS[d.node.board.length] ?? "flop",
    seat: t.seats[d.player],
    kind: a.kind,
    label: a.label,
    amountBb: a.kind === "call" ? theirs : a.sizeBb,
    allIn: a.allIn || (a.kind === "call" && Math.max(pot.oop, pot.ip) >= t.stack),
  };
}

/** A combo for each player, in proportion to both ranges, sharing no card. */
export function dealBoth(oop: PioVector, ip: PioVector, order: string[], board: string[], rand: () => number): Record<PioPlayer, number> | null {
  const dead = new Set(board);
  const cards = order.map((h) => comboCards(normalizeCombo(h) ?? h));
  const live = (v: PioVector) =>
    cards.flatMap(([a, b], h) => ((v[h] ?? 0) > 0 && !dead.has(a) && !dead.has(b) ? [h] : []));
  const [ho, hi] = [live(oop), live(ip)];
  const clash = (x: number, y: number) => cards[x].some((c) => cards[y].includes(c));
  // Drawing both and starting over on a clash gives the exact joint odds.
  for (let i = 0; i < 500; i++) {
    const x = pickWeighted(ho, (h) => oop[h] ?? 0, rand);
    const y = pickWeighted(hi, (h) => ip[h] ?? 0, rand);
    if (x == null || y == null) return null;
    if (!clash(x, y)) return { OOP: x, IP: y };
  }
  return null;
}

const ended = (h: PioHand, reason: EndReason, nodeId: string): PioHand => ({ ...h, pending: null, end: { reason, nodeId } });

/** Goes on from a node (already in `h.state`) until hero must decide or the hand ends. */
async function advance(src: Source, h: PioHand, node: PioNode, opts: PlayOptions): Promise<PioHand> {
  const rand = opts.rand ?? Math.random;
  const { file, hero, handOrder, index } = h.table;
  let ready: PioDecision | null = null;
  // A hand is a few dozen steps at most.
  for (let guard = 0; guard < 200; guard++) {
    if (h.state.terminal) return ended(h, h.state.terminal.kind, node.id);

    if (!node.player) {
      if ((opts.streets === "one" && h.decisions.length > 0) || (opts.streets === "turn" && node.board.length >= 4)) return ended(h, "end_of_street", node.id);
      const out = new Set([...node.board, ...comboCards(h.combo!), ...comboCards(h.villainCombo!)]);
      const cards = (await src.node(file, node.id)).children.filter((c) => c.last && !out.has(c.last));
      const pick = pickWeighted(cards, () => 1, rand);
      if (!pick) return ended(h, "no_runout", node.id);
      ready = await src.decision(file, pick.id);
      const table = { ...h.table, street: ready.node.pot };
      const state = stateAt(table, ready.node, h.state.log, null);
      const step: Step = { type: "card", nodeId: pick.id, cards: [pick.last!], after: state };
      h = { ...h, table, state, steps: [...h.steps, step] };
      node = ready.node;
      continue;
    }

    const d: PioDecision = ready ?? (await src.decision(file, node.id));
    ready = null;
    const options = pioActions(d.node, d.children, h.table.street, h.table.stack);
    const at = index[d.player];
    const vector = d.strategy.map((row) => (row[at] ?? 0) * 100);

    if (d.player === hero) {
      if ((d.range[at] ?? 0) < OFF_RANGE || !playableFreqs(vector)) return ended(h, "off_range", node.id);
      const pending: Ask = {
        nodeId: d.node.id,
        actions: toStrategyActions(options),
        vector,
        rng: rollRng(rand),
        state: h.state,
        chosenIndex: null,
        scored: null,
        data: d,
        options,
        street: h.table.street,
        evs: d.children.map((c, i) => {
          if (c.last === "f") return 0;
          const v = d.stats?.childEv[i]?.[at];
          return v == null || !Number.isFinite(v) ? null : bb(v);
        }),
      };
      return { ...h, pending };
    }

    const k = pickWeighted(options.map((_, i) => i), (i) => vector[i], rand);
    if (k == null) return ended(h, "end_of_solution", node.id);
    const child = d.children[k];
    const state = stateAt(h.table, child, [...h.state.log, logEntry(h.table, d, options[k])], d.player);
    const step: Step = { type: "villain", nodeId: d.node.id, actionNodeId: child.id, seat: h.villainSeat, label: options[k].label, actionIndex: k, after: state };
    h = { ...h, state, steps: [...h.steps, step] };
    node = child;
  }
  return ended(h, "end_of_solution", node.id);
}

/** Deals a hand from the start of a save and plays it up to hero's first decision. */
export async function startHand(src: Source, file: string, side: HeroSide, opts: PlayOptions = {}): Promise<PioHand> {
  const rand = opts.rand ?? Math.random;
  const [tree, handOrder] = await Promise.all([src.tree(file), src.handOrder()]);
  const index = dealBoth(tree.ranges.oop, tree.ranges.ip, handOrder, tree.board, rand);
  if (!index) throw new Error(`${baseName(file)}: no hand can be dealt from its ranges`);
  const hero: PioPlayer = side === "both" ? (rand() < 0.5 ? "OOP" : "IP") : side;
  const { seats } = seatsOf(file);
  const table: Table = { file, hero, seats, stack: tree.effectiveStack, handOrder, index, street: tree.first.pot };
  const state = stateAt(table, tree.first, [], null);
  const combo = (p: PioPlayer) => normalizeCombo(handOrder[index[p]]);
  const h: PioHand = {
    id: crypto.randomUUID(),
    spotId: file,
    entryId: tree.first.id,
    heroSeat: seats[hero],
    villainSeat: seats[opponent(hero)],
    combo: combo(hero),
    villainCombo: combo(opponent(hero)),
    state,
    startState: state,
    steps: [],
    decisions: [],
    pending: null,
    end: null,
    table,
  };
  return advance(src, h, tree.first, opts);
}

/** A decision to deal again: a tagged spot. */
export type Spot = { file: string; nodeId: string; combo: string; hero: PioPlayer; state: HandState; street: PioPot; stack: number };

/**
 * A hand starting at a spot, hero to act there with the same combo or, with
 * `anyHand`, one of his range at that node; the villain has one of his.
 */
export async function startSpot(src: Source, spot: Spot, opts: PlayOptions & { anyHand?: boolean } = {}): Promise<PioHand> {
  const rand = opts.rand ?? Math.random;
  const handOrder = await src.handOrder();
  const d = await src.decision(spot.file, spot.nodeId);
  if (d.player !== spot.hero) throw new Error(`${baseName(spot.file)}: the save has changed since this spot was tagged`);
  const own = handOrder.findIndex((h) => normalizeCombo(h) === spot.combo);
  const heroRange = opts.anyHand ? d.range : handOrder.map((_, i) => (i === own ? 1 : 0));
  const villainRange = d.villainRange ?? [];
  const [oop, ip] = spot.hero === "OOP" ? [heroRange, villainRange] : [villainRange, heroRange];
  const index = dealBoth(oop, ip, handOrder, d.node.board, rand);
  if (!index) throw new Error(`${baseName(spot.file)}: no hand can be dealt at this spot`);
  const { seats } = seatsOf(spot.file);
  const combo = (p: PioPlayer) => normalizeCombo(handOrder[index[p]]);
  const table: Table = { file: spot.file, hero: spot.hero, seats, stack: spot.stack, handOrder, index, street: spot.street };
  const h: PioHand = {
    id: crypto.randomUUID(),
    spotId: spot.file,
    entryId: spot.nodeId,
    heroSeat: seats[spot.hero],
    villainSeat: seats[opponent(spot.hero)],
    combo: combo(spot.hero),
    villainCombo: combo(opponent(spot.hero)),
    state: spot.state,
    startState: spot.state,
    steps: [],
    decisions: [],
    pending: null,
    end: null,
    table,
  };
  return advance({ ...src, decision: async (f, id) => (id === spot.nodeId ? d : src.decision(f, id)) }, h, d.node, opts);
}

/** Hero's answer, graded: nothing else moves yet (see `playOn`). */
export function grade(h: PioHand, choice: number): PioHand {
  const d = h.pending;
  if (!d || !d.actions[choice]) return h;
  return { ...h, pending: null, decisions: [...h.decisions, { ...d, chosenIndex: choice, scored: scoreAnswer(d.vector, d.rng, choice) }] };
}

/** The hand after the answer just graded, up to hero's next decision or the end. */
export async function playOn(src: Source, h: PioHand, opts: PlayOptions = {}): Promise<PioHand> {
  const d = h.decisions[h.decisions.length - 1];
  if (!d || d.chosenIndex == null || h.pending || h.end) return h;
  const child = d.data.children[d.chosenIndex];
  const state = stateAt(h.table, child, [...h.state.log, logEntry(h.table, d.data, d.options[d.chosenIndex])], h.table.hero);
  const step: Step = { type: "hero", nodeId: d.nodeId, decision: h.decisions.length - 1, after: state };
  return advance(src, { ...h, state, steps: [...h.steps, step] }, child, opts);
}

/** bb given up by the answer against the combo's best action (null: EVs unknown). */
export function evLoss(d: Ask): number | null {
  if (d.chosenIndex == null || d.evs.some((x) => x == null)) return null;
  return Math.max(0, Math.max(...(d.evs as number[])) - d.evs[d.chosenIndex]!);
}

export const heroHand = (h: PioHand) => (h.combo ? comboToHand(h.combo) : "");
