/**
 * Turns a parsed hand history into the steps of a replay: one per action,
 * plus one per street dealt, one for the showdown and one for the pots won.
 * Each step carries the whole table as it stands after it.
 */

import type { HHAction, ParsedHand, Street } from "./parse";

export type SeatState = {
  seat: number;
  name: string;
  /** Chips behind. */
  stack: number;
  /** Put in on this street. */
  bet: number;
  /** Put in over the whole hand. */
  invested: number;
  folded: boolean;
  allIn: boolean;
  /** Cards shown so far (the hero's are always known). */
  shown: string[] | null;
  /** Won at the end (collected). */
  won: number;
};

export type TableState = {
  street: Street;
  /** Cards on the board at this point. */
  board: string[];
  /** Chips in the middle (not counting the bets in front of players). */
  pot: number;
  seats: SeatState[];
  /** The seat that just acted, if any. */
  actor: number | null;
  /** The end of the hand: pots handed out. */
  done: boolean;
};

export type StepKind = "action" | "street" | "showdown" | "collect";

export type ReplayStep = {
  kind: StepKind;
  street: Street;
  /** Index into the hand's actions for an action step. */
  action: HHAction | null;
  /** What happened, in words, with amounts written by `money`. */
  text: (money: (x: number) => string) => string;
  state: TableState;
};

export type Replay = { start: TableState; steps: ReplayStep[] };

const BOARD_SIZE: Record<Street, number> = { preflop: 0, flop: 3, turn: 4, river: 5 };

const r2 = (x: number) => Math.round(x * 100) / 100;

function clone(s: TableState): TableState {
  return { ...s, board: [...s.board], seats: s.seats.map((x) => ({ ...x, shown: x.shown ? [...x.shown] : null })) };
}

/** Bets in front of the players go to the middle. */
function sweep(s: TableState) {
  for (const x of s.seats) {
    s.pot = r2(s.pot + x.bet);
    x.bet = 0;
  }
}

function put(x: SeatState, amount: number) {
  const a = Math.max(0, Math.min(amount, x.stack > 0 ? x.stack : amount));
  x.stack = r2(x.stack - a);
  x.bet = r2(x.bet + a);
  x.invested = r2(x.invested + a);
  if (x.stack <= 0.0001 && a > 0) x.allIn = true;
}

export function buildReplay(h: ParsedHand): Replay {
  const start: TableState = {
    street: "preflop",
    board: [],
    pot: 0,
    actor: null,
    done: false,
    seats: h.seats.map((s) => ({
      seat: s.seat,
      name: s.name,
      stack: s.stack,
      bet: 0,
      invested: 0,
      folded: false,
      allIn: false,
      shown: s.name === h.hero && h.heroCards.length ? [...h.heroCards] : null,
      won: 0,
    })),
  };
  const byName = (s: TableState, n: string) => s.seats.find((x) => x.name === n);

  // Blinds and antes are on the table before the first step.
  const posted = new Map<string, number>();
  for (const a of h.actions) {
    if (a.kind !== "post") continue;
    const x = byName(start, a.name);
    if (!x) continue;
    if (a.blind === "ante") {
      x.stack = r2(x.stack - a.amount);
      x.invested = r2(x.invested + a.amount);
      start.pot = r2(start.pot + a.amount);
      continue;
    }
    // A second blind from the same player (a dead small blind posted with a
    // big blind to come back in): the smaller one is dead money.
    const before = posted.get(a.name) ?? 0;
    put(x, a.amount);
    if (before > 0) {
      const dead = Math.min(before, a.amount);
      x.bet = r2(x.bet - dead);
      start.pot = r2(start.pot + dead);
    }
    posted.set(a.name, before + a.amount);
  }

  const steps: ReplayStep[] = [];
  let cur = clone(start);
  const push = (kind: StepKind, action: HHAction | null, text: ReplayStep["text"], actor: number | null) => {
    cur.actor = actor;
    steps.push({ kind, street: cur.street, action, text, state: cur });
    cur = clone(cur);
  };

  const deal = (to: Street) => {
    while (cur.street !== to && BOARD_SIZE[cur.street] < BOARD_SIZE[to]) {
      const next: Street = cur.street === "preflop" ? "flop" : cur.street === "flop" ? "turn" : "river";
      sweep(cur);
      cur.street = next;
      cur.board = h.board.slice(0, BOARD_SIZE[next]);
      const shown = next === "flop" ? cur.board.join(" ") : cur.board[cur.board.length - 1];
      const label = next === "flop" ? "Flop" : next === "turn" ? "Turn" : "River";
      const pot = cur.pot;
      push("street", null, (money) => `${label} ${shown ?? ""} · pot ${money(pot)}`, null);
    }
  };

  let showdownDone = false;
  let collectStarted = false;
  for (const a of h.actions) {
    if (a.kind === "post") continue;
    if (a.kind !== "show" && a.kind !== "muck" && a.kind !== "collect" && a.street !== cur.street) deal(a.street);
    const x = byName(cur, a.name);
    if (!x) continue;
    switch (a.kind) {
      case "fold":
        x.folded = true;
        push("action", a, () => "folds", x.seat);
        break;
      case "check":
        push("action", a, () => "checks", x.seat);
        break;
      case "call":
        put(x, a.amount);
        push("action", a, (m) => `calls ${m(a.amount)}${x.allIn ? " (all-in)" : ""}`, x.seat);
        break;
      case "bet":
        put(x, a.amount);
        push("action", a, (m) => `bets ${m(a.amount)}${x.allIn ? " (all-in)" : ""}`, x.seat);
        break;
      case "raise":
        put(x, r2(a.to - x.bet));
        push("action", a, (m) => `raises to ${m(a.to)}${x.allIn ? " (all-in)" : ""}`, x.seat);
        break;
      case "return": {
        const back = Math.min(a.amount, x.bet);
        x.bet = r2(x.bet - back);
        x.invested = r2(x.invested - back);
        x.stack = r2(x.stack + back);
        push("action", a, (m) => `gets ${m(a.amount)} back (uncalled)`, x.seat);
        break;
      }
      case "show":
      case "muck": {
        // Every card shown at the showdown is turned over at once.
        if (!showdownDone) {
          showdownDone = true;
          // An all-in before the river: the rest of the board comes first.
          deal(h.board.length >= 5 ? "river" : h.board.length === 4 ? "turn" : h.board.length === 3 ? "flop" : cur.street);
          sweep(cur);
          const reveals = h.actions.filter((b): b is Extract<HHAction, { kind: "show" }> => b.kind === "show");
          for (const r of reveals) {
            const y = byName(cur, r.name);
            if (y) y.shown = r.cards;
          }
          const names = reveals.map((r) => `${r.name} ${r.cards.join(" ")}`);
          push("showdown", a, () => (names.length ? `Showdown: ${names.join(" · ")}` : "Showdown"), null);
        }
        break;
      }
      case "collect": {
        if (!collectStarted) {
          collectStarted = true;
          sweep(cur);
          // Winamax doesn't write the uncalled part of a bet as given back:
          // the winner "collects" it with the pot. Nothing to fix here, the
          // amounts collected are what the text says.
        }
        x.won = r2(x.won + a.amount);
        x.stack = r2(x.stack + a.amount);
        cur.pot = r2(Math.max(0, cur.pot - a.amount));
        const last = h.actions.filter((b) => b.kind === "collect").at(-1) === a;
        if (last) {
          cur.pot = 0;
          cur.done = true;
        }
        push("collect", a, (m) => `${a.name} wins ${m(a.amount)}`, x.seat);
        break;
      }
    }
  }
  return { start, steps };
}

/** Steps grouped by street, for the written-out action. */
export function stepsByStreet(steps: ReplayStep[]): { street: Street; items: { index: number; step: ReplayStep }[] }[] {
  const out: { street: Street; items: { index: number; step: ReplayStep }[] }[] = [];
  steps.forEach((step, index) => {
    const street = step.kind === "street" ? step.state.street : step.street;
    let g = out.at(-1);
    if (!g || g.street !== street) out.push((g = { street, items: [] }));
    g.items.push({ index, step });
  });
  return out;
}
