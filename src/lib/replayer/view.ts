/** What the replayer shows of a step, worked out from the replay. No DOM here. */

import { ACTION_KIND_LABELS, type ActionKind } from "@/lib/solver/types";
import type { HHAction } from "./parse";
import type { Replay, ReplayStep, SeatState } from "./replay";

/** The action's kind in the solver's palette (null: not a decision). */
export function decisionKind(a: HHAction | null): ActionKind | null {
  switch (a?.kind) {
    case "fold":
    case "check":
    case "call":
    case "bet":
    case "raise":
      return a.kind;
    default:
      return null;
  }
}

/** "Raise", or "All-in" when the chips are all in. */
export function actionLabel(a: HHAction): string {
  if ((a.kind === "bet" || a.kind === "raise" || a.kind === "call") && a.allIn) return "All-in";
  const k = decisionKind(a);
  return k ? ACTION_KIND_LABELS[k] : "";
}

/**
 * Each seat's last decision on the street being played after `step` steps.
 * Dealing the next street clears them, and so do the showdown and the end.
 */
export function lastActions(replay: Replay, step: number): Map<number, HHAction> {
  const out = new Map<number, HHAction>();
  for (const s of replay.steps.slice(0, step)) {
    if (s.kind !== "action") out.clear();
    else if (s.action && decisionKind(s.action) && s.state.actor !== null) out.set(s.state.actor, s.action);
  }
  return out;
}

/** Everything put in: the middle and the bets in front. */
export function totalPot(s: { pot: number; seats: SeatState[] }): number {
  return Math.round((s.pot + s.seats.reduce((t, x) => t + x.bet, 0)) * 100) / 100;
}

/** A postflop bet as a share of the pot before it (0.33…), null for anything else. */
export function betShare(replay: Replay, index: number): number | null {
  const s: ReplayStep | undefined = replay.steps[index];
  if (s?.action?.kind !== "bet" || s.street === "preflop") return null;
  const before = totalPot(index > 0 ? replay.steps[index - 1].state : replay.start);
  return before > 0 ? s.action.amount / before : null;
}

/** The seats clockwise from the hero's (or from the first one). */
export function fromHero<T extends { seat: number; name: string }>(seats: T[], hero: string | null): T[] {
  const sorted = [...seats].sort((a, b) => a.seat - b.seat);
  const i = Math.max(0, sorted.findIndex((s) => s.name === hero));
  return [...sorted.slice(i), ...sorted.slice(0, i)];
}
