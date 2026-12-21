import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHandHistory } from "./parse";
import { buildReplay } from "./replay";
import { actionLabel, betShare, fromHero, lastActions, totalPot } from "./view";

const HAND = `Winamax Poker - CashGame - HandId: #20382316-165-1733482507 - Holdem no limit (0.25€/0.50€) - 2026/12/06 11:01:47 UTC
Table: 'Nice 15' 6-max (real money) Seat #3 is the button
Seat 1: Ann (20€)
Seat 3: Hero (50€)
Seat 5: Bob (60€)
*** ANTE/BLINDS ***
Bob posts small blind 0.25€
Ann posts big blind 0.50€
Dealt to Hero [Ah Kd]
*** PRE-FLOP ***
Hero raises 0.75€ to 1.25€
Bob folds
Ann calls 0.75€
*** FLOP *** [Qs 7h 2c]
Ann checks
Hero bets 1.10€
Ann raises 17.65€ to 18.75€ and is all-in
Hero folds
Uncalled bet (17.65€) returned to Ann
Ann collected 4.95€ from pot`;

const replay = buildReplay(parseHandHistory(HAND));
const labels = (step: number) => Object.fromEntries([...lastActions(replay, step)].map(([seat, a]) => [seat, actionLabel(a)]));

test("last actions, cleared by the next street and the end", () => {
  assert.deepEqual(labels(0), {});
  assert.deepEqual(labels(3), { 3: "Raise", 5: "Fold", 1: "Call" });
  assert.deepEqual(labels(4), {}); // flop dealt
  assert.deepEqual(labels(7), { 1: "All-in", 3: "Bet" });
  assert.deepEqual(labels(8), { 1: "All-in", 3: "Fold" });
  assert.deepEqual(labels(replay.steps.length), {});
});

test("pot and bet size", () => {
  assert.equal(totalPot(replay.start), 0.75);
  assert.equal(totalPot(replay.steps[3].state), 2.75);
  assert.equal(betShare(replay, 5), 0.4);
  assert.equal(betShare(replay, 0), null); // preflop raise
  assert.equal(betShare(replay, 6), null); // postflop raise
});

test("clockwise from the hero", () => {
  assert.deepEqual(fromHero(replay.start.seats, "Hero").map((s) => s.name), ["Hero", "Bob", "Ann"]);
  assert.deepEqual(fromHero(replay.start.seats, null).map((s) => s.name), ["Ann", "Hero", "Bob"]);
});
