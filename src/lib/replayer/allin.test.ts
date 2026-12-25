import assert from "node:assert/strict";
import { test } from "node:test";
import { allInSpot, equities } from "./allin";
import { parseHandHistory } from "./parse";
import { buildReplay } from "./replay";

const hand = (play: string) =>
  buildReplay(
    parseHandHistory(`Winamax Poker - CashGame - HandId: #20382316-165-1733482507 - Holdem no limit (0.25€/0.50€) - 2026/12/06 11:01:47 UTC
Table: 'Nice 15' 6-max (real money) Seat #3 is the button
Seat 1: Ann (20€)
Seat 3: Hero (50€)
Seat 5: Bob (60€)
*** ANTE/BLINDS ***
Bob posts small blind 0.25€
Ann posts big blind 0.50€
Dealt to Hero [Ah Kd]
*** PRE-FLOP ***
${play}`),
  );
const END = `*** SHOW DOWN ***
Ann shows [Jc Jd] (One pair : Jacks)
Hero shows [Ah Kd] (One pair : Kings)
Hero collected 40.25€ from pot`;

test("preflop all-in: from the call, on every board", () => {
  const r = hand(`Hero raises 1€ to 1.50€
Bob folds
Ann raises 18.50€ to 20€ and is all-in
Hero calls 18.50€
*** FLOP *** [Qs 7h 2c]
*** TURN *** [Qs 7h 2c][Kh]
*** RIVER *** [Qs 7h 2c Kh][3d]
${END}`);
  const a = allInSpot(r)!;
  assert.equal(a.step, 4);
  assert.deepEqual(a.seats, [1, 3]);
  assert.deepEqual(a.boards.map((b) => b.length), [0, 3, 4, 5]);
});

test("not before the all-in is called, nor without one", () => {
  assert.equal(allInSpot(hand(`Hero raises 1€ to 1.50€\nBob folds\nAnn raises 18.50€ to 20€ and is all-in\nHero folds\nAnn collected 3.25€ from pot`)), null);
  assert.equal(allInSpot(hand(`Hero raises 1€ to 1.50€\nBob folds\nAnn calls 1€\n*** FLOP *** [Qs 7h 2c]\nAnn checks\nHero checks\n${END}`)), null);
  // Two players with chips play on beside the all-in one: only once they are done.
  const r = hand(`Hero raises 1€ to 1.50€\nBob calls 1.25€\nAnn raises 18.50€ to 20€ and is all-in\nHero calls 18.50€\nBob calls 18.50€\n*** FLOP *** [Qs 7h 2c]\nBob bets 5€\nHero folds\n${END}`);
  const a = allInSpot(r)!;
  assert.deepEqual(a.seats, [1, 5]);
  assert.deepEqual(a.boards[0], ["Qs", "7h", "2c"]);
});

test("equities", async () => {
  let pauses = 0;
  const pause = async () => void pauses++;
  const eq = async (a: string[], b: string[], board: string[], dead: string[] = []) =>
    (await equities(new Map([[1, a], [2, b]]), board, dead, pause)).get(1)!;
  // The value of the desktop's Go engine for the same hands.
  assert.ok(Math.abs((await eq(["Ah", "As"], ["Kd", "Kc"], [])) - 0.812555) < 1e-6);
  assert.ok(pauses > 5);
  // Turn: 44 rivers, two queens left to save QQ… and none when they are dead.
  assert.equal(await eq(["Ah", "Ks"], ["Qs", "Qd"], ["Kd", "7h", "2c", "9s"]), 42 / 44);
  assert.equal(await eq(["Ah", "Ks"], ["Qs", "Qd"], ["Kd", "7h", "2c", "9s"], ["Qh", "Qc"]), 1);
  assert.equal(await eq(["Ah", "Ks"], ["Ad", "Kc"], ["2c", "3d", "7h", "8s", "Kd"]), 0.5);
});
