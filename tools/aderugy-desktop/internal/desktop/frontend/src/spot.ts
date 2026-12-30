/**
 * Spot study: hero's hand against villain's range, played as a tree that
 * Arthur builds. Hero picks branches (check, bet 33 %, bet 75 %…); at each of
 * villain's decisions his range is split across his actions by hand category
 * (Flopzilla-like rows) or hand by hand; the tree gives the EV of each hero
 * action. Pure logic, no React.
 *
 * EV is counted in bb from the node where hero acts: chips hero gets back at
 * the end minus chips he puts in from there. A branch with no node after it
 * stops: hero folds when he is the one facing a bet, otherwise the pot is
 * shared by equity × EQR (raw equity at a river showdown). Rake is taken on
 * every pot hero wins: min(cap, rate × pot).
 */

import { DECK, GRID_HANDS, handCombos } from "@/lib/solver/cards";
import { drawClass, DRAW_LABELS, type DrawClass, madeClass, MADE_CLASSES, MADE_LABELS, type MadeClass } from "@/lib/solver/handClass";
import { cardId, handValue } from "@/lib/live/allin";
import { parseRange } from "./ranges";
import { parseAnyRange } from "./rangeFormat";

export type Actor = "hero" | "villain";
export type ActKind = "fold" | "check" | "call" | "bet" | "raise";

/** `size`: % of the pot for a bet, × the bet faced for a raise. `allin`: a bet or raise of the whole stack (no size). */
export type SpotAction = { id: string; kind: ActKind; size?: number; allin?: boolean; next: string | null };

/**
 * Villain's split: a frequency for each action (same order as the actions),
 * per combo as painted, else per row (hand category) by default.
 */
export type Split = { rows: Record<string, number[]>; combos: Record<string, number[]> };

/**
 * `pick`: the action hero plays on this line (his default: the first bet).
 * `eqr`: hero's equity realisation (%) for lines that stop after this node,
 * instead of the study's; it carries down the branch until another node sets one.
 */
export type DecisionNode = { id: string; type: "decision"; actor: Actor; actions: SpotAction[]; split?: Split; pick?: number; eqr?: number };
/** The next street's card; `next` is hero's or villain's first decision on it. */
export type CardNode = { id: string; type: "card"; card: string | null; next: string | null };
export type SpotNode = DecisionNode | CardNode;

export type Rake = { pct: number; capBb: number };
export const RAKE_PRESETS: { id: string; label: string; rake: Rake }[] = [
  { id: "nl100", label: "NL100", rake: { pct: 5.5, capBb: 4 } },
  { id: "nl50", label: "NL50", rake: { pct: 5.5, capBb: 6 } },
  { id: "none", label: "No rake", rake: { pct: 0, capBb: 0 } },
];

export type Spot = {
  /** The saved study's id (a UUID, picked here so a save never waits for the server). */
  id?: string;
  name: string;
  board: string[]; // the flop (3 cards); later cards are card nodes
  hero: string; // "7s6s"
  villainRange: string; // PokerStove / Pio text: the base range as loaded (older studies: the range itself)
  /** Villain's preflop range, combo → weight (0–1), as edited on the Range step. Wins over villainRange. */
  range?: Record<string, number>;
  /** Where the base range came from ("NL25-50 · BTN · vs 3bet · call"). */
  rangeName?: string;
  heroIp: boolean;
  potBb: number;
  stackBb: number; // effective, behind
  rake: Rake;
  eqr: number; // unused: equity is realised at 100 % unless a node sets its own EQR (kept so old saves load)
  root: string;
  nodes: Record<string, SpotNode>;
};

/** A random UUID v4 (crypto.randomUUID needs a secure context; getRandomValues doesn't). */
export function newUuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The name shown for a study: its own, or board · hand. */
export const spotName = (s: Spot) => s.name.trim() || (s.board.length || s.hero ? `${s.board.join("")}${s.board.length && s.hero ? " · " : ""}${s.hero}` : "New study");

/* ------------------------------------------------------------------ build */

let seq = 0;
export const newId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

const act = (kind: ActKind, size?: number): SpotAction => ({ id: newId(), kind, size, next: null });

/** Default actions: hero bet/check, villain raise/call/fold (Arthur's defaults). */
/** Hero gets no sizing by default (Arthur picks his line, then adds others to compare); villain's actions are there to be painted. */
/**
 * Flopzilla-like by default: no sizing anywhere (an unsized bet moves no chips, and the EV
 * panels are off while the line has one). Arthur types sizings when he wants to compare lines.
 * `sized`: the bet villain faces has a size, so his raise gets the usual 3×.
 */
export function defaultActions(actor: Actor, facing: boolean, sized = false): SpotAction[] {
  if (actor === "hero") return facing ? [act("fold"), act("call")] : [act("bet")];
  if (facing) return [act("fold"), act("call"), sized ? act("raise", 3) : act("raise")];
  return [act("check"), act("bet")];
}

/** A bet or raise with no size: Flopzilla mode, no chips move and EV is off. */
export function unsized(a: SpotAction): boolean {
  return (a.kind === "bet" || a.kind === "raise") && a.size == null && !a.allin;
}

export function newDecision(actor: Actor, facing: boolean, board: string[], given?: SpotAction[], sized = false): DecisionNode {
  const actions = given ?? defaultActions(actor, facing, sized);
  return {
    id: newId(),
    type: "decision",
    actor,
    actions,
    split: actor === "villain" ? defaultSplit(actions, board) : undefined,
    pick: actor === "hero" && actions.length ? 0 : undefined,
  };
}

/**
 * A hero decision with villain's answer to each of his non-fold actions
 * already in place (default split), so a new branch shows villain's response
 * at once. Returns every node created, the hero node first.
 */
export function heroDecision(facing: boolean, board: string[], actions?: SpotAction[], state?: State): SpotNode[] {
  const hero = newDecision("hero", facing, board, actions);
  const out: SpotNode[] = [hero];
  for (const a of hero.actions) {
    if (a.kind === "fold" || a.kind === "call") continue;
    // Bet / raise: villain faces it. Check: villain acts first behind it.
    const v = villainAnswer(a, board, state && after(a, "hero", state).state);
    a.next = v.id;
    out.push(v);
  }
  return out;
}

/** Villain's node after hero's action, without the raise when a stack is all in. */
function villainAnswer(a: SpotAction, board: string[], state?: State): DecisionNode {
  const facing = a.kind !== "check";
  const sized = facing && !unsized(a);
  const actions = defaultActions("villain", facing, sized).filter((x) => x.kind !== "raise" || !state || canRaise("villain", state));
  return newDecision("villain", facing, board, actions);
}

/**
 * The other player's decision after an action that doesn't close the street,
 * its first node first (`state`: after that action). After a check nobody faces
 * a bet: he checks or bets.
 */
export function answerTo(a: SpotAction, actor: Actor, state: State): SpotNode[] {
  return actor === "hero" ? [villainAnswer(a, state.board, state)] : heroDecision(a.kind !== "check", state.board, undefined, state);
}

/**
 * Studies built before `answerTo` could hold fold / call / raise after a check.
 * Those nodes become check / bet, keeping what was painted (call and fold → check,
 * raise → bet) and the tree under them.
 */
export function repaired(spot: Spot): Spot {
  const nodes = { ...spot.nodes };
  let changed = false;
  for (const id of Object.keys(spot.nodes)) {
    const parent = nodes[id];
    if (parent.type !== "decision") continue;
    for (const { kind, next } of parent.actions) {
      const n = kind === "check" && next ? nodes[next] : undefined;
      if (n?.type !== "decision" || !n.actions.some((a) => a.kind === "fold" || a.kind === "call")) continue;
      changed = true;
      for (const x of n.actor === "villain" ? [uncalled(n)] : heroUncalled(n)) nodes[x.id] = x;
    }
  }
  return changed ? { ...spot, nodes } : spot;
}

/** Fold / call / raise → check / bet; a raise's size (× the bet) means nothing as a bet, so it is dropped. */
function uncalled(n: DecisionNode): DecisionNode {
  const call = n.actions.find((a) => a.kind === "call");
  const actions = n.actions.map((a): SpotAction => (a.kind === "fold" ? { ...a, kind: "check", next: call?.next ?? null } : a.kind === "raise" ? { ...a, kind: "bet", size: undefined } : a));
  const i = actions.findIndex((a) => a.kind === "call");
  const node = { ...n, actions };
  return i < 0 ? node : withoutAction(node, i);
}

function heroUncalled(n: DecisionNode): SpotNode[] {
  const hasCheck = n.actions.some((a) => a.kind === "check");
  let node: DecisionNode = { ...n, actions: n.actions.map((a): SpotAction => (a.kind === "call" && !hasCheck ? { ...a, kind: "check" } : a)) };
  for (let i = node.actions.length - 1; i >= 0; i--) if (node.actions[i].kind === "fold" || node.actions[i].kind === "call") node = withoutAction(node, i);
  const played = node.actions.findIndex((a) => a.next);
  if (played >= 0) return [node.actions[node.pick ?? 0]?.next ? node : { ...node, pick: played }];
  // Nothing played under it: a fresh node, with the sizings he typed.
  const bets = node.actions.filter((a) => a.kind === "bet");
  const [hero, ...rest] = heroDecision(false, [], bets.length ? bets : undefined);
  return [{ ...hero, id: n.id }, ...rest];
}

/* ------------------------------------------------------------ categories */

const WEAK: MadeClass[] = ["ace_high", "king_high", "nothing"];
const DRAWS: DrawClass[] = ["combo_draw", "flush_draw", "oesd", "gutshot", "backdoor_fd"];

/** The row a combo falls in: its made hand, or its draw when it has nothing better than high card. */
export function rowOf(combo: string, board: string[]): string {
  if (board.length < 3) return "m:nothing";
  const m = madeClass(combo, board);
  if (WEAK.includes(m)) {
    const d = drawClass(combo, board);
    if (d !== "no_draw") return `d:${d}`;
  }
  return `m:${m}`;
}

export const ROW_ORDER: string[] = [
  ...MADE_CLASSES.filter((m) => !WEAK.includes(m)).map((m) => `m:${m}`),
  ...DRAWS.map((d) => `d:${d}`),
  ...WEAK.map((m) => `m:${m}`),
];

export function rowLabel(row: string): string {
  const [k, v] = row.split(":");
  if (k === "d") return v === "oesd" ? "OESD" : v === "gutshot" ? "Gutshot" : v === "backdoor_fd" ? "Backdoor FD" : DRAW_LABELS[v as DrawClass];
  if (v === "nothing") return "No made hand";
  return MADE_LABELS[v as MadeClass];
}

/** A new villain node starts with every hand on the passive action (fold, else check): Arthur paints the rest. */
export function defaultSplit(actions: SpotAction[], board: string[]): Split {
  void board;
  const fold = actions.findIndex((a) => a.kind === "fold");
  const passive = fold >= 0 ? fold : Math.max(0, actions.findIndex((a) => a.kind === "check"));
  const rows: Record<string, number[]> = {};
  for (const row of ROW_ORDER) rows[row] = actions.map((_, i) => (i === passive ? 1 : 0));
  return { rows, combos: {} };
}

/** The node's actions put in order (fold, check, call, then bets and raises by size), its split and pick following. */
function ordered(node: DecisionNode): DecisionNode {
  const rank = (a: SpotAction) => ["fold", "check", "call"].indexOf(a.kind);
  const key = (a: SpotAction) => (rank(a) >= 0 ? rank(a) - 3 : a.allin ? Infinity : (a.size ?? 0));
  const order = node.actions.map((_, i) => i).sort((i, j) => (key(node.actions[i]) === key(node.actions[j]) ? i - j : key(node.actions[i]) - key(node.actions[j])));
  const move = <T,>(xs: T[]) => order.map((i) => xs[i]);
  return { ...node, actions: move(node.actions), split: mapSplit(node.split, move), pick: node.pick == null ? undefined : order.indexOf(node.pick) };
}

const mapSplit = (split: Split | undefined, f: (x: number[]) => number[]): Split | undefined =>
  split && {
    rows: Object.fromEntries(Object.entries(split.rows).map(([k, x]) => [k, f(x)])),
    combos: Object.fromEntries(Object.entries(split.combos).map(([k, x]) => [k, f(x)])),
  };

/** A new action added to a node: every row and hand keeps its frequencies, the new one starts at 0. */
export function withAction(node: DecisionNode, a: SpotAction): DecisionNode {
  return ordered({ ...node, actions: [...node.actions, a], split: mapSplit(node.split, (f) => [...f, 0]) });
}

/** A bet or raise resized after the fact (undefined = unsized, Flopzilla mode). The tree under it is kept. */
export function withSize(node: DecisionNode, i: number, size: number | undefined): DecisionNode {
  return ordered({ ...node, actions: node.actions.map((a, j) => (j === i ? { ...a, size, allin: undefined } : a)) });
}

/**
 * An action added from villain's menu. The first sizing goes to his unsized bet or raise
 * while nothing uses it (no hand, no tree under it); after that each one is a new action.
 */
export function addAction(node: DecisionNode, a: SpotAction): DecisionNode {
  const i = node.actions.findIndex((b) => b.kind === a.kind && unsized(b) && !b.next);
  const used = i < 0 || [...Object.values(node.split?.rows ?? {}), ...Object.values(node.split?.combos ?? {})].some((f) => f[i] > 0);
  if (used || unsized(a)) return withAction(node, a);
  return ordered({ ...node, actions: node.actions.map((b, j) => (j === i ? { ...b, size: a.size, allin: a.allin } : b)) });
}

/** The action that takes the hands given to no other: fold, else check, else call, else the first. */
export function passiveOf(actions: SpotAction[]): number {
  for (const kind of ["fold", "check", "call"]) {
    const i = actions.findIndex((a) => a.kind === kind);
    if (i >= 0) return i;
  }
  return 0;
}

/** An action removed: its share goes to the passive action left. */
export function withoutAction(node: DecisionNode, i: number): DecisionNode {
  const actions = node.actions.filter((_, j) => j !== i);
  const passive = passiveOf(actions);
  const split = mapSplit(node.split, (f) => {
    const g = f.filter((_, j) => j !== i);
    if (g.length) g[passive] += f[i];
    return g;
  });
  const pick = node.pick == null ? undefined : node.pick === i ? 0 : node.pick > i ? node.pick - 1 : node.pick;
  return { ...node, actions, split, pick };
}

/* ---------------------------------------------------------------- ranges */

export type VCombo = { combo: string; hand: string; cards: [number, number]; w: number };

/** Every combo of the grid, hand by hand (GRID order not needed): combo → its hand label. */
const HAND_OF = new Map<string, string>();
for (const h of GRID_HANDS) for (const c of handCombos(h)) HAND_OF.set(c, h);
export const handOf = (combo: string) => HAND_OF.get(combo) ?? "";

/** A range text (Pio / Flopzilla / PokerStove, with weights and single combos) → combo → weight. */
export function textToWeights(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  const parsed = parseAnyRange(text);
  if (parsed.entries.length) {
    for (const e of parsed.entries) {
      const combos = e.combo ? e.hands : e.hands.flatMap((h) => handCombos(h));
      for (const c of combos) if (HAND_OF.has(c)) out[c] = Math.max(out[c] ?? 0, Math.min(1, e.weight));
    }
    return out;
  }
  for (const [hand, f] of parseRange(text)) for (const c of handCombos(hand)) out[c] = Math.max(out[c] ?? 0, Math.min(1, f));
  return out;
}

/** Hand → weight (0–1, preflop chart) → combo → weight. */
export function handsToWeights(hands: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [h, f] of hands) if (f > 0) for (const c of handCombos(h)) out[c] = Math.min(1, f);
  return out;
}

/** Villain's preflop range, combo → weight: the edited one, else the text. */
export function rangeWeights(spot: Pick<Spot, "villainRange" | "range">): Record<string, number> {
  return spot.range ?? textToWeights(spot.villainRange);
}

/** Combo weights → Pio text: a whole hand when its combos share a weight, else combo by combo. */
export function weightsToPio(weights: Record<string, number>): string {
  const out: string[] = [];
  const tok = (t: string, w: number) => (w >= 0.99995 ? t : `${t}:${Math.round(w * 10000) / 10000}`);
  for (const h of GRID_HANDS) {
    const combos = handCombos(h);
    const ws = combos.map((c) => weights[c] ?? 0);
    if (ws.every((w) => w <= 0)) continue;
    if (ws.every((w) => Math.abs(w - ws[0]) < 1e-6)) out.push(tok(h, ws[0]));
    else combos.forEach((c, i) => ws[i] > 0 && out.push(tok(c, ws[i])));
  }
  return out.join(",");
}

/** Combo weights → Flopzilla text: full-weight hands, then one [w]…[/w] bracket per weight, heaviest first. */
export function weightsToFlopzilla(weights: Record<string, number>): string {
  const groups = new Map<number, string[]>();
  for (const h of GRID_HANDS) {
    const combos = handCombos(h);
    const ws = combos.map((c) => weights[c] ?? 0);
    if (ws.every((w) => w <= 0)) continue;
    const put = (t: string, w: number) => {
      const k = w >= 0.99995 ? 1 : Math.round(w * 10000) / 10000;
      groups.set(k, [...(groups.get(k) ?? []), t]);
    };
    if (ws.every((w) => Math.abs(w - ws[0]) < 1e-6)) put(h, ws[0]);
    else combos.forEach((c, i) => ws[i] > 0 && put(c, ws[i]));
  }
  return [...groups]
    .sort(([a], [b]) => b - a)
    .map(([w, ts]) => (w === 1 ? ts.join(",") : `[${(w * 100).toFixed(4)}]${ts.join(",")}[/${(w * 100).toFixed(4)}]`))
    .join(",");
}

/** Villain's range at a state, combo → weight; with `action`, only the part of it taking that action. */
export function stateWeights(e: Engine, state: State, node?: DecisionNode, action?: number): Record<string, number> {
  const freqs = node && action != null ? splitFor(node, e.combos, state.board) : null;
  const out: Record<string, number> = {};
  e.combos.forEach((c, k) => {
    const w = state.w[k] * (freqs ? (freqs[k][action!] ?? 0) : 1);
    if (w > 1e-9) out[c.combo] = w;
  });
  return out;
}

/** The study's known cards: board and hero's hand (either may still be empty). */
export const deadCards = (spot: Pick<Spot, "board" | "hero">) => new Set([...spot.board, spot.hero.slice(0, 2), spot.hero.slice(2, 4)].filter(Boolean));

/** Flop and hero's hand picked: the tree can be played. */
export const ready = (spot: Pick<Spot, "board" | "hero">) => spot.board.length === 3 && spot.hero.length === 4;

export function villainCombos(spot: Pick<Spot, "villainRange" | "range" | "board" | "hero">): VCombo[] {
  const dead = deadCards(spot);
  const out: VCombo[] = [];
  for (const [c, f] of Object.entries(rangeWeights(spot))) {
    if (!(f > 0)) continue;
    const a = c.slice(0, 2);
    const b = c.slice(2, 4);
    if (dead.has(a) || dead.has(b)) continue;
    out.push({ combo: c, hand: handOf(c), cards: [cardId(a), cardId(b)], w: f });
  }
  return out;
}

/* ---------------------------------------------------------------- equity */

/** Hero + board → combo → equity, filled as combos are asked for (editing the range adds a few, not all). */
const eqByCombo = new Map<string, Map<string, number>>();
/** Hero + board → the last combo list and its array, so a render asks once. */
const eqLast = new Map<string, { combos: VCombo[]; out: Float64Array }>();

/**
 * Hero's equity against each combo (wins + ties / 2), exact over every runout
 * of the board; NaN for a combo that shares a card with hero or the board.
 */
export function comboEquities(hero: string, board: string[], combos: VCombo[]): Float64Array {
  // Nothing to compare before hero's hand and the flop are picked.
  if (hero.length !== 4 || board.length < 3) return new Float64Array(combos.length).fill(NaN);
  const key = `${hero}|${board.join("")}`;
  const last = eqLast.get(key);
  if (last && last.combos === combos) return last.out;
  let known = eqByCombo.get(key);
  if (!known) {
    if (eqByCombo.size > 300) eqByCombo.clear();
    known = new Map();
    eqByCombo.set(key, known);
  }
  const out = new Float64Array(combos.length);
  const todo: number[] = [];
  combos.forEach((c, k) => {
    const x = known!.get(c.combo);
    if (x === undefined) todo.push(k);
    else out[k] = x;
  });
  if (todo.length) {
    const fresh = equitiesOf(hero, board, todo.map((k) => combos[k]));
    todo.forEach((k, j) => {
      out[k] = fresh[j];
      known!.set(combos[k].combo, fresh[j]);
    });
  }
  if (eqLast.size > 300) eqLast.clear();
  eqLast.set(key, { combos, out });
  return out;
}

function equitiesOf(hero: string, board: string[], combos: VCombo[]): Float64Array {
  const h = [cardId(hero.slice(0, 2)), cardId(hero.slice(2, 4))];
  const b = board.map(cardId);
  const out = new Float64Array(combos.length);
  const used = new Uint8Array(52);
  for (const c of [...h, ...b]) used[c] = 1;
  const missing = 5 - b.length;
  const hc = new Int32Array(7);
  const vc = new Int32Array(7);
  for (let i = 0; i < b.length; i++) hc[2 + i] = vc[2 + i] = b[i];
  hc[0] = h[0];
  hc[1] = h[1];
  for (let k = 0; k < combos.length; k++) {
    const [x, y] = combos[k].cards;
    if (used[x] || used[y]) {
      out[k] = NaN;
      continue;
    }
    vc[0] = x;
    vc[1] = y;
    used[x] = used[y] = 1;
    const left: number[] = [];
    for (let c = 0; c < 52; c++) if (!used[c]) left.push(c);
    let win = 0;
    let n = 0;
    const score = () => {
      const a = handValue(hc, 7);
      const v = handValue(vc, 7);
      win += a > v ? 1 : a === v ? 0.5 : 0;
      n++;
    };
    if (missing === 0) score();
    else if (missing === 1) {
      for (const r of left) {
        hc[6] = vc[6] = r;
        score();
      }
    } else {
      for (let i = 0; i < left.length; i++) {
        hc[5] = vc[5] = left[i];
        for (let j = i + 1; j < left.length; j++) {
          hc[6] = vc[6] = left[j];
          score();
        }
      }
    }
    used[x] = used[y] = 0;
    out[k] = n ? win / n : 0;
  }
  return out;
}

/** Weighted equity of hero against the combos with these weights (NaN if none). */
export function rangeEquity(eq: Float64Array, w: Float64Array): number {
  let s = 0;
  let t = 0;
  for (let i = 0; i < w.length; i++) {
    if (w[i] <= 0 || Number.isNaN(eq[i])) continue;
    s += w[i] * eq[i];
    t += w[i];
  }
  return t > 0 ? s / t : NaN;
}

export const sum = (w: Float64Array) => w.reduce((s, x) => s + x, 0);

/** Per-combo action frequencies at a villain node on this board. */
export function splitFor(node: DecisionNode, combos: VCombo[], board: string[]): number[][] {
  const n = node.actions.length;
  const even = Array(n).fill(1 / n);
  return combos.map((c) => node.split?.combos[c.combo] ?? node.split?.rows[rowOf(c.combo, board)] ?? even);
}

/* ------------------------------------------------------------------- EV */

/** Where the hand stands when a node is reached. Chips are bb. */
export type State = {
  board: string[];
  pot: number; // in the middle before this street's bets
  hero: number; // put in on this street
  vil: number;
  heroBehind: number;
  vilBehind: number;
  acted: number; // decisions taken on this street
  facing: boolean; // the player to act faces a bet or raise (sized or not)
  raiseBy: number; // chips the last bet or raise added on top: the next raise adds at least as much
  w: Float64Array; // villain's range weights
  heroAdded: number; // chips hero put in since the root
  eqr: number; // % applied if the line stops here before the river
};

export type Outcome = {
  /** Chips back − chips added since the root, expected. */
  value: number;
  /** For a villain node: each action's share of his range and hero's equity against it. */
  parts?: { freq: number; combos: number; eq: number; value: number }[];
  /** For a hero node: each action's value. */
  actions?: number[];
  best?: number;
};

const rakeOf = (pot: number, r: Rake) => Math.min(r.capBb, (r.pct / 100) * pot);

export type Engine = { spot: Spot; combos: VCombo[] };

export function engine(spot: Spot): Engine {
  return { spot, combos: villainCombos(spot) };
}

export function rootState(e: Engine): State {
  return {
    board: e.spot.board,
    pot: e.spot.potBb,
    hero: 0,
    vil: 0,
    heroBehind: e.spot.stackBb,
    vilBehind: e.spot.stackBb,
    acted: 0,
    facing: false,
    raiseBy: 0,
    w: Float64Array.from(e.combos, (c) => c.w),
    heroAdded: 0,
    eqr: 100,
  };
}

export function actorAtRoot(spot: Spot): Actor {
  return spot.heroIp ? "villain" : "hero";
}

/** Chips the actor adds for this action, given the state. */
export function amountOf(a: SpotAction, actor: Actor, s: State): number {
  const mine = actor === "hero" ? s.hero : s.vil;
  const theirs = actor === "hero" ? s.vil : s.hero;
  const behind = actor === "hero" ? s.heroBehind : s.vilBehind;
  const toCall = theirs - mine;
  if (a.allin) return behind;
  if (a.kind === "call") return Math.min(behind, toCall);
  if (a.kind === "bet") return a.size == null ? 0 : Math.min(behind, (a.size / 100) * (s.pot + s.hero + s.vil));
  if (a.kind === "raise") return a.size == null ? 0 : Math.min(behind, a.size * theirs - mine);
  return 0;
}

/** Whether the player to act can raise: he has more than the call, and the other isn't all in. */
export function canRaise(actor: Actor, s: State): boolean {
  const [mine, theirs, behind, other] = actor === "hero" ? [s.hero, s.vil, s.heroBehind, s.vilBehind] : [s.vil, s.hero, s.vilBehind, s.heroBehind];
  return behind > theirs - mine + 1e-9 && other > 1e-9;
}

/** The smallest legal size, in the unit of `size`: a 1 bb bet, or a raise that adds as much as the last one. */
export function minSize(actor: Actor, s: State): number {
  if (!s.facing) return Math.ceil(100 / Math.max(1e-9, s.pot + s.hero + s.vil));
  const theirs = actor === "hero" ? s.vil : s.hero;
  return theirs > 0 ? Math.ceil(((theirs + s.raiseBy) / theirs) * 100 - 1e-6) / 100 : 1;
}

/** Why this action isn't legal here (null when it is). A sizing changed upstream can make one illegal. */
export function illegal(a: SpotAction, actor: Actor, s: State): string | null {
  if (a.kind === "fold" || a.kind === "call") return s.facing ? null : "No bet to face";
  if (a.kind === "check" || a.kind === "bet") {
    if (s.facing) return "Faces a bet";
  } else {
    if (!s.facing) return "No bet to raise";
    if (!canRaise(actor, s)) return "All in: call or fold";
  }
  if (a.kind === "check" || a.allin || a.size == null) return null;
  const behind = actor === "hero" ? s.heroBehind : s.vilBehind;
  const min = minSize(actor, s);
  if (a.size < min - 1e-9 && amountOf(a, actor, s) < behind - 1e-9) return a.kind === "bet" ? `Min ${min}%` : `Min ${min}x`;
  return null;
}

const BET_SIZES = [25, 33, 50, 75, 100, 150];
const RAISE_SIZES = [2.5, 3, 4];

/** The legal actions a node doesn't have yet: fold / check / call, the usual sizings, and all-in. */
export function missingActions(node: DecisionNode, s: State): SpotAction[] {
  const kind = s.facing ? "raise" : "bet";
  const all = [
    act("fold"),
    act("check"),
    act("call"),
    ...(s.facing ? RAISE_SIZES : BET_SIZES).map((x) => act(kind, x)),
    { ...act(kind), allin: true },
  ];
  const behind = node.actor === "hero" ? s.heroBehind : s.vilBehind;
  // A usual sizing that puts the whole stack in is the all-in.
  return all.filter((a) => !illegal(a, node.actor, s) && !sameAs(node, a, s) && !(a.size != null && amountOf(a, node.actor, s) >= behind - 1e-9));
}

/** The node already has this action (same kind; for a bet or raise, the same chips or size). */
export function sameAs(node: DecisionNode, a: SpotAction, s: State): boolean {
  return node.actions.some((b) => {
    if (b.kind !== a.kind) return false;
    if (a.kind !== "bet" && a.kind !== "raise") return true;
    if (unsized(a) || unsized(b)) return unsized(a) && unsized(b);
    if (a.size === b.size && !a.allin === !b.allin) return true;
    const x = amountOf(a, node.actor, s);
    return x > 0 && Math.abs(x - amountOf(b, node.actor, s)) < 1e-6;
  });
}

export function actionLabel(a: SpotAction): string {
  if (a.allin) return "All-in";
  if (a.kind === "bet") return a.size == null ? "Bet" : `Bet ${a.size}%`;
  if (a.kind === "raise") return a.size == null ? "Raise" : `Raise ${a.size}x`;
  return a.kind[0].toUpperCase() + a.kind.slice(1);
}

/** The state after an action; `closes` when it ends the street (call, second check) or the hand (fold). */
export function after(a: SpotAction, actor: Actor, s: State): { state: State; closes: boolean } {
  const x = amountOf(a, actor, s);
  const aggressive = a.kind === "bet" || a.kind === "raise";
  const mine = actor === "hero" ? s.hero : s.vil;
  const theirs = actor === "hero" ? s.vil : s.hero;
  const st: State = { ...s, acted: s.acted + 1, facing: aggressive, raiseBy: aggressive ? Math.max(s.raiseBy, mine + x - theirs) : s.raiseBy };
  if (actor === "hero") {
    st.hero += x;
    st.heroBehind -= x;
    st.heroAdded += x;
  } else {
    st.vil += x;
    st.vilBehind -= x;
  }
  const closes = a.kind === "fold" || a.kind === "call" || (a.kind === "check" && s.acted >= 1);
  return { state: st, closes };
}

/** The state at the start of the next street, with that card dealt. */
export function nextStreet(s: State, card: string | null, combos: VCombo[]): State {
  const w = new Float64Array(s.w);
  if (card) {
    const id = cardId(card);
    combos.forEach((c, i) => {
      if (c.cards[0] === id || c.cards[1] === id) w[i] = 0;
    });
  }
  return { ...s, board: card ? [...s.board, card] : s.board, pot: s.pot + s.hero + s.vil, hero: 0, vil: 0, acted: 0, facing: false, raiseBy: 0, w };
}

function showdown(e: Engine, s: State): number {
  const pot = s.pot + s.hero + s.vil;
  const eq = rangeEquity(comboEquities(e.spot.hero, s.board, e.combos), s.w);
  if (Number.isNaN(eq)) return -s.heroAdded;
  const real = s.board.length < 5 && s.heroBehind > 0 && s.vilBehind > 0 ? s.eqr / 100 : 1;
  return Math.min(1, eq * real) * (pot - rakeOf(pot, e.spot.rake)) - s.heroAdded;
}

function valueAt(e: Engine, id: string | null, actor: Actor, s: State): number {
  return id ? evaluate(e, id, s, actor).value : stop(e, s, actor);
}

/**
 * A branch with nothing after it. Hero facing a bet folds; villain facing a
 * bet calls; otherwise the pot goes to showdown (equity × EQR before the river).
 */
function stop(e: Engine, s: State, toAct: Actor): number {
  if (toAct === "hero" && s.vil > s.hero) return -s.heroAdded;
  if (toAct === "villain" && s.hero > s.vil) {
    const x = Math.min(s.vilBehind, s.hero - s.vil);
    return showdown(e, { ...s, vil: s.vil + x, vilBehind: s.vilBehind - x });
  }
  return showdown(e, s);
}

/** Outcome of one action taken at a decision. */
function afterAction(e: Engine, node: DecisionNode, i: number, s: State): number {
  const a = node.actions[i];
  const actor = node.actor;
  const other: Actor = actor === "hero" ? "villain" : "hero";
  if (a.kind === "fold") {
    if (actor === "hero") return -s.heroAdded;
    const pot = s.pot + s.hero + s.vil;
    // villain folds: hero takes the pot, his own uncalled bet comes back.
    const uncalled = s.hero - s.vil;
    const won = pot - uncalled;
    return won - rakeOf(won, e.spot.rake) + uncalled - s.heroAdded;
  }
  const { state, closes } = after(a, actor, s);
  if (!closes) return valueAt(e, a.next, other, state);
  const allIn = state.heroBehind <= 0 || state.vilBehind <= 0;
  if (state.board.length >= 5 || allIn) return showdown(e, state);
  if (!a.next) return showdown(e, state);
  const card = e.spot.nodes[a.next] as CardNode;
  if (!card || card.type !== "card" || !card.card || !card.next) return showdown(e, state);
  const ns = nextStreet(state, card.card, e.combos);
  const first: Actor = e.spot.heroIp ? "villain" : "hero";
  return evaluate(e, card.next, ns, first).value;
}

export function evaluate(e: Engine, id: string, s0: State, actor: Actor): Outcome {
  const node = e.spot.nodes[id];
  if (!node || node.type !== "decision") return { value: stop(e, s0, actor) };
  const s = node.eqr != null ? { ...s0, eqr: node.eqr } : s0;
  if (node.actor === "hero") {
    const values = node.actions.map((_, i) => afterAction(e, node, i, s));
    let best = 0;
    values.forEach((v, i) => {
      if (v > values[best]) best = i;
    });
    // The line follows hero's pick (his default: bet); `best` marks the highest EV.
    const pick = node.pick != null && node.pick < values.length ? node.pick : best;
    return { value: values.length ? values[pick] : stop(e, s, "hero"), actions: values, best };
  }
  // Villain: split his range across his actions.
  const freqs = splitFor(node, e.combos, s.board);
  const total = sum(s.w);
  const eqs = comboEquities(e.spot.hero, s.board, e.combos);
  let value = 0;
  const parts = node.actions.map((_, i) => {
    const w = Float64Array.from(s.w, (x, k) => x * (freqs[k][i] ?? 0));
    const t = sum(w);
    const v = t > 0 ? afterAction(e, node, i, { ...s, w }) : 0;
    const freq = total > 0 ? t / total : 0;
    value += freq * v;
    return { freq, combos: t, eq: rangeEquity(eqs, w), value: v };
  });
  return { value, parts };
}

/** Action i of a decision taken: chips moved, and villain's range cut to the hands that take it. */
export function play(e: Engine, node: DecisionNode, i: number, s: State): { state: State; closes: boolean } {
  let state = s;
  if (node.actor === "villain") {
    const freqs = splitFor(node, e.combos, s.board);
    state = { ...s, w: Float64Array.from(s.w, (x, j) => x * (freqs[j][i] ?? 0)) };
  }
  return after(node.actions[i], node.actor, state);
}

/** Whether the hand goes on after an action: not after a fold, nor a closing call or check when all in or on the river. */
export function goesOn(a: SpotAction, actor: Actor, s: State): boolean {
  if (a.kind === "fold") return false;
  const { state, closes } = after(a, actor, s);
  return !closes || (state.board.length < 5 && state.heroBehind > 0 && state.vilBehind > 0);
}

/** Walks a path of action indices from the root: the state and actor at each step. */
export type PathStep = { id: string; node: SpotNode; state: State; actor: Actor; via?: { from: string; action: number } };

export function walk(e: Engine, path: string[]): PathStep[] {
  const steps: PathStep[] = [];
  let id: string | null = e.spot.root;
  let state = rootState(e);
  let actor = actorAtRoot(e.spot);
  const first: Actor = e.spot.heroIp ? "villain" : "hero";
  for (let k = 0; id; k++) {
    const node: SpotNode | undefined = e.spot.nodes[id];
    if (!node) break;
    if (node.type === "decision" && node.eqr != null) state = { ...state, eqr: node.eqr };
    steps.push({ id, node, state, actor });
    const nextId = path[k];
    if (nextId === undefined) break;
    if (node.type === "card") {
      if (!node.card || node.next !== nextId) break;
      state = nextStreet(state, node.card, e.combos);
      actor = first;
      id = node.next;
      continue;
    }
    const i = node.actions.findIndex((a) => a.next === nextId);
    if (i < 0) break;
    state = play(e, node, i, state).state;
    actor = node.actor === "hero" ? "villain" : "hero";
    id = nextId;
  }
  return steps;
}

/** The cards still in the deck at a state (for the card picker). */
export function liveCards(spot: Spot, board: string[]): string[] {
  const dead = deadCards({ board, hero: spot.hero });
  return DECK.filter((c) => !dead.has(c));
}

/* ---------------------------------------------------------------- sample */

/** An empty tree for this flop: hero's first decision (OOP) or villain's (hero IP). */
export function freshTree(board: string[], heroIp: boolean): { root: string; nodes: Record<string, SpotNode> } {
  const made = heroIp ? [newDecision("villain", false, board)] : heroDecision(false, board);
  return { root: made[0].id, nodes: Object.fromEntries(made.map((n) => [n.id, n])) };
}

/**
 * A new study with nothing picked: no flop, no hand, an empty range. Keeps the
 * table settings of `prev` (pot, stack, position, rake, EQR) when given.
 */
export function emptySpot(prev?: Spot): Spot {
  const heroIp = prev?.heroIp ?? false;
  return {
    id: newUuid(),
    name: "",
    board: [],
    hero: "",
    villainRange: "",
    range: {},
    heroIp,
    potBb: prev?.potBb ?? 6,
    stackBb: prev?.stackBb ?? 97,
    rake: prev?.rake ?? RAKE_PRESETS[0].rake,
    eqr: 100,
    ...freshTree([], heroIp),
  };
}

export function sampleSpot(): Spot {
  const board = ["Ac", "Qd", "5s"];
  const made = heroDecision(false, board, [act("bet", 75), act("check")]);
  // Painted like a real study (a new node starts all fold): strong hands raise, pairs and draws call.
  const raise = new Set(["m:straight_flush", "m:quads", "m:full_house", "m:flush", "m:straight", "m:set", "m:trips", "m:two_pair"]);
  const call = new Set(["m:overpair", "m:top_pair", "m:pp_below_top", "m:2nd_pair", "d:combo_draw", "d:flush_draw", "d:oesd"]);
  for (const n of made) {
    if (n.type !== "decision" || n.actor !== "villain" || !n.split || n.actions[0].kind !== "fold") continue;
    for (const row of ROW_ORDER) n.split.rows[row] = raise.has(row) ? [0, 0.3, 0.7] : call.has(row) ? [0.2, 0.8, 0] : row === "d:gutshot" ? [0.6, 0.4, 0] : [1, 0, 0];
  }
  const nodes: Record<string, SpotNode> = Object.fromEntries(made.map((n) => [n.id, n]));
  const root = made[0];
  return {
    id: newUuid(),
    name: "3BP SB vs BTN · AQ5r · 76s",
    board,
    hero: "7s6s",
    villainRange: "QQ-22,AQs-A2s,KTs+,QTs+,J9s+,T8s+,97s+,86s+,75s+,64s+,54s,AQo-AJo,KQo",
    heroIp: false,
    potBb: 20,
    stackBb: 90,
    rake: RAKE_PRESETS[0].rake,
    eqr: 100,
    root: root.id,
    nodes,
  };
}
