import { recallNow } from "./scheduler";
import type { Card, Rating } from "./types";

/**
 * The Mobutu mode (internally "cram"): study a selection as hard as you
 * like, outside the schedule. Nothing
 * here moves a due date: ratings are journaled as `cram` and FSRS never sees
 * them. Pure functions: the server selects and orders, the client re-queues.
 */

export const CRAM_FOCUS = ["all", "hard", "seen", "new"] as const;
export type CramFocus = (typeof CRAM_FOCUS)[number];
export const CRAM_FOCUS_LABELS: Record<CramFocus, string> = {
  all: "Every card",
  hard: "Hard cards",
  seen: "Cards already studied",
  new: "New cards",
};

export const CRAM_ORDERS = ["shuffle", "hardest", "due"] as const;
export type CramOrder = (typeof CRAM_ORDERS)[number];
export const CRAM_ORDER_LABELS: Record<CramOrder, string> = {
  shuffle: "Shuffled",
  hardest: "Hardest first",
  due: "By due date",
};

export type CramOptions = { focus: CramFocus; order: CramOrder; /** 0 = no limit. */ limit: number };
export const DEFAULT_CRAM: CramOptions = { focus: "all", order: "shuffle", limit: 0 };
export const CRAM_LIMIT_MAX = 2000;

/** Read cram options from search params, falling back to the defaults. */
export function parseCram(p: { focus?: string | null; order?: string | null; limit?: string | null }): CramOptions {
  const focus = (CRAM_FOCUS as readonly string[]).includes(p.focus ?? "") ? (p.focus as CramFocus) : DEFAULT_CRAM.focus;
  const order = (CRAM_ORDERS as readonly string[]).includes(p.order ?? "") ? (p.order as CramOrder) : DEFAULT_CRAM.order;
  const n = Number.parseInt(p.limit ?? "", 10);
  const limit = Number.isFinite(n) && n > 0 ? Math.min(n, CRAM_LIMIT_MAX) : 0;
  return { focus, order, limit };
}

/** The query string for a cram session, defaults left out. */
export function cramQuery(o: Partial<CramOptions> & { deckId?: string | null; tag?: string | null }): string {
  const q = new URLSearchParams({ cram: "1" });
  if (o.deckId) q.set("deck", o.deckId);
  if (o.tag) q.set("tag", o.tag);
  if (o.focus && o.focus !== DEFAULT_CRAM.focus) q.set("focus", o.focus);
  if (o.order && o.order !== DEFAULT_CRAM.order) q.set("order", o.order);
  if (o.limit) q.set("limit", String(o.limit));
  return q.toString();
}

/** How likely the card is to be recalled now: 0 for a new card, 1 for a card just learnt. */
function recall(c: Card, now: Date): number {
  if (c.state === "new") return 0;
  if (c.state !== "review") return 0.5; // in steps: still being learnt
  return recallNow({ state: c.state, stability: c.stability, lastReview: c.last_review }, now);
}

/**
 * A hard card: one already studied that was forgotten at least once, that
 * FSRS rates difficult, that is still in its steps, or that is now more
 * likely forgotten than not.
 */
export function isHard(c: Card, now: Date): boolean {
  if (c.state === "new") return false;
  return c.lapses > 0 || c.difficulty >= 7 || c.state === "learning" || c.state === "relearning" || recall(c, now) < 0.8;
}

/** Hardest first: lowest recall, then most lapses, then most difficult. */
function hardness(a: Card, b: Card, now: Date): number {
  return recall(a, now) - recall(b, now) || b.lapses - a.lapses || b.difficulty - a.difficulty;
}

/** Pick and order the cards of a cram session. `random` is injectable for tests. */
export function selectCram<T extends { card: Card }>(items: T[], o: CramOptions, now: Date, random: () => number = Math.random): T[] {
  let out = items.filter(({ card: c }) => {
    if (c.suspended) return false;
    if (o.focus === "new") return c.state === "new";
    if (o.focus === "seen") return c.state !== "new";
    if (o.focus === "hard") return isHard(c, now);
    return true;
  });
  if (o.order === "due") out = [...out].sort((a, b) => Date.parse(a.card.due) - Date.parse(b.card.due));
  else if (o.order === "hardest") out = [...out].sort((a, b) => hardness(a.card, b.card, now));
  else out = shuffle(out, random);
  // The limit applies after ordering, so "hardest first, 50" is the 50 hardest.
  return o.limit > 0 ? out.slice(0, o.limit) : out;
}

export function shuffle<T>(xs: T[], random: () => number = Math.random): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * How many cards later a card comes back after a rating, or null when it is
 * done for this round. Missed cards come back soon, so they are drilled while
 * fresh, not at the end of a 500-card deck.
 */
export const CRAM_GAPS: Record<Rating, number | null> = { 1: 3, 2: 8, 3: null, 4: null };

/** Put a card back into the queue after a rating, CRAM_GAPS cards later (or at the end when the queue is short). */
export function requeue<T>(queue: T[], item: T, rating: Rating): T[] {
  const gap = CRAM_GAPS[rating];
  if (gap === null) return queue;
  const at = Math.min(gap, queue.length);
  return [...queue.slice(0, at), item, ...queue.slice(at)];
}

/**
 * The cards to drill again after a round: every card rated Again or Hard at
 * least once in it, in the order they were first missed.
 */
export function missedIn<T extends { card: { id: string } }>(history: { rating: Rating; item: T }[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const d of history) {
    if (d.rating > 2 || seen.has(d.item.card.id)) continue;
    seen.add(d.item.card.id);
    out.push(d.item);
  }
  return out;
}
