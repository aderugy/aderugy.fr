/**
 * All-in hands: from when nobody has a decision left, the cards are turned
 * over and each player has an equity for every board still to come. No DOM.
 */

import { cardId, potEquities } from "@/lib/live/allin";
import { decisionKind } from "./view";
import type { Replay } from "./replay";

export type AllInSpot = {
  /** Steps played when the last decision is made. */
  step: number;
  /** The seats still in. */
  seats: number[];
  /** The boards from there on, shortest first. */
  boards: string[][];
};

/** Where the hand becomes an all-in, or null: someone all-in, called, and nothing left to decide. */
export function allInSpot(replay: Replay): AllInSpot | null {
  const step = replay.steps.findLastIndex((s) => decisionKind(s.action) !== null) + 1;
  const state = step > 0 ? replay.steps[step - 1].state : replay.start;
  const live = state.seats.filter((s) => !s.folded);
  const covering = live.filter((s) => !s.allIn).length;
  if (live.length < 2 || covering > 1) return null;
  const boards = new Map([state, ...replay.steps.slice(step).map((s) => s.state)].map((s) => [s.board.length, s.board]));
  return { step, seats: live.map((s) => s.seat), boards: [...boards.values()] };
}

/**
 * Each seat's equity (0…1) on `board`: its share of a pot they all play for,
 * over every runout. Exact. Work is cut in slices of a few ms, with a `pause`
 * awaited in between, since preflop has 1.7 million runouts.
 */
export async function equities(
  holes: Map<number, string[]>,
  board: string[],
  dead: string[],
  pause: () => Promise<void>,
): Promise<Map<number, number>> {
  const hands = new Map([...holes].map(([s, c]) => [s, [cardId(c[0]), cardId(c[1])] as [number, number]]));
  const seats = [...holes.keys()];
  const out = new Set(dead.map(cardId));
  const table = board.map(cardId);
  const total = new Map(seats.map((s) => [s, 0]));
  let runouts = 0;

  const count = (b: number[], gone: number[]) => {
    const r = potEquities(hands, b, gone, [seats]);
    runouts += r.runouts;
    for (const [s, v] of r.share[0]) total.set(s, total.get(s)! + v * r.runouts);
  };

  if (table.length > 0) count(table, [...out]);
  else {
    // By the two lowest cards of the runout: what comes before them is out.
    const used = new Set([...out, ...[...hands.values()].flat()]);
    const deck = Array.from({ length: 52 }, (_, c) => c).filter((c) => !used.has(c));
    let since = performance.now();
    for (let j = 1; j <= deck.length - 4; j++) {
      for (let i = 0; i < j; i++) {
        count([deck[i], deck[j]], [...out, ...deck.slice(0, j).filter((_, k) => k !== i)]);
        if (performance.now() - since > 10) {
          await pause();
          since = performance.now();
        }
      }
    }
  }
  return new Map([...total].map(([s, v]) => [s, v / runouts]));
}
