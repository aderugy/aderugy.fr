/**
 * Cram selection and re-queueing. Run with `npm test`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cramQuery, isHard, missedIn, parseCram, requeue, selectCram, shuffle } from "./cram";
import type { Card } from "./types";

const NOW = new Date("2026-12-15T08:00:00Z");
const DAY = 86_400_000;

function card(id: string, over: Partial<Card> = {}): { card: Card } {
  return {
    card: {
      id,
      note_id: `n-${id}`,
      ord: 0,
      state: "review",
      step: 0,
      stability: 30,
      difficulty: 4,
      due: new Date(NOW.getTime() + 10 * DAY).toISOString(),
      last_review: new Date(NOW.getTime() - DAY).toISOString(),
      reps: 5,
      lapses: 0,
      suspended: false,
      buried_until: null,
      flagged: false,
      ...over,
    },
  };
}

// A seeded generator, so shuffles are reproducible.
function seeded(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

const easy = card("easy");
const lapsed = card("lapsed", { lapses: 2 });
const difficult = card("difficult", { difficulty: 8.5 });
const forgotten = card("forgotten", { stability: 1, last_review: new Date(NOW.getTime() - 200 * DAY).toISOString() });
const relearning = card("relearning", { state: "relearning" });
const fresh = card("fresh", { state: "new", stability: 0, difficulty: 0, last_review: null, reps: 0 });
const suspended = card("suspended", { suspended: true, lapses: 5 });
const ALL = [easy, lapsed, difficult, forgotten, relearning, fresh, suspended];
const ids = (xs: { card: Card }[]) => xs.map((x) => x.card.id);

test("hard cards: lapsed, difficult, in steps or likely forgotten; never new", () => {
  assert.equal(isHard(easy.card, NOW), false);
  assert.equal(isHard(fresh.card, NOW), false);
  for (const c of [lapsed, difficult, forgotten, relearning]) assert.equal(isHard(c.card, NOW), true, c.card.id);
});

test("focus filters the selection and always leaves suspended cards out", () => {
  const opts = { order: "due", limit: 0 } as const;
  assert.deepEqual(new Set(ids(selectCram(ALL, { ...opts, focus: "all" }, NOW))), new Set(["easy", "lapsed", "difficult", "forgotten", "relearning", "fresh"]));
  assert.deepEqual(new Set(ids(selectCram(ALL, { ...opts, focus: "hard" }, NOW))), new Set(["lapsed", "difficult", "forgotten", "relearning"]));
  assert.deepEqual(ids(selectCram(ALL, { ...opts, focus: "new" }, NOW)), ["fresh"]);
  assert.equal(ids(selectCram(ALL, { ...opts, focus: "seen" }, NOW)).includes("fresh"), false);
});

test("hardest first puts the least likely recalled first, and the limit keeps the hardest", () => {
  const out = ids(selectCram(ALL, { focus: "seen", order: "hardest", limit: 2 }, NOW));
  assert.equal(out.length, 2);
  assert.equal(out[0], "forgotten");
});

test("shuffle keeps every card exactly once", () => {
  const xs = Array.from({ length: 50 }, (_, i) => i);
  const out = shuffle(xs, seeded(7));
  assert.deepEqual([...out].sort((a, b) => a - b), xs);
  assert.notDeepEqual(out, xs);
});

test("Again comes back 3 cards later, Hard 8 later, Good and Easy are done", () => {
  const q = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  assert.equal(requeue(q, "x", 1).indexOf("x"), 3);
  assert.equal(requeue(q, "x", 2).indexOf("x"), 8);
  assert.deepEqual(requeue(q, "x", 3), q);
  assert.deepEqual(requeue(q, "x", 4), q);
  // A short queue: at the end, and an empty one makes it the next card.
  assert.deepEqual(requeue(["a"], "x", 1), ["a", "x"]);
  assert.deepEqual(requeue([], "x", 2), ["x"]);
});

test("missed cards: rated Again or Hard at least once, once each, in order", () => {
  const h = [
    { rating: 3 as const, item: easy },
    { rating: 1 as const, item: lapsed },
    { rating: 2 as const, item: difficult },
    { rating: 3 as const, item: lapsed },
    { rating: 1 as const, item: lapsed },
  ];
  assert.deepEqual(ids(missedIn(h)), ["lapsed", "difficult"]);
});

test("options round-trip through the URL, with defaults left out", () => {
  assert.deepEqual(parseCram({}), { focus: "all", order: "shuffle", limit: 0 });
  assert.deepEqual(parseCram({ focus: "hard", order: "hardest", limit: "50" }), { focus: "hard", order: "hardest", limit: 50 });
  assert.deepEqual(parseCram({ focus: "nope", limit: "-3" }), { focus: "all", order: "shuffle", limit: 0 });
  assert.equal(cramQuery({}), "cram=1");
  assert.equal(cramQuery({ deckId: "d", focus: "hard", order: "shuffle", limit: 20 }), "cram=1&deck=d&focus=hard&limit=20");
});
