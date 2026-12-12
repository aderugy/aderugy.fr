import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHandHistory, parseMoney } from "./parse";
import { buildReplay } from "./replay";

const RIVER = `﻿Winamax Poker - CashGame - HandId: #5281577-471-1382586707 - Holdem no limit (0.50€/1€) - 2013/10/24 03:51:47 UTC
Table: 'Gold Coast-Tweed 13' 2-max (real money) Seat #2 is the button
Seat 1: Barthez91 (138.61€)
Seat 2: titi63000 (116.40€)
*** ANTE/BLINDS ***
titi63000 posts small blind 0.50€
Barthez91 posts big blind 1€
Dealt to Barthez91 [8s Td]
*** PRE-FLOP *** 
titi63000 raises 1.50€ to 2.50€
Barthez91 raises 5€ to 7.50€
titi63000 calls 5€
*** FLOP *** [5d Ks 7c]
Barthez91 checks
titi63000 checks
*** TURN *** [5d Ks 7c][Jc]
Barthez91 checks
titi63000 bets 3€
Barthez91 calls 3€
*** RIVER *** [5d Ks 7c Jc] [7d]
Barthez91 checks
titi63000 checks
*** SHOW DOWN ***
Barthez91 shows [8s Td] (One pair : 7)
titi63000 shows [8d Jd] (Two pairs : Jacks and 7)
titi63000 collected 20.02€ from pot
*** SUMMARY ***
Total pot 20.02€ | Rake 0.98€
Board: [5d Ks 7c Jc 7d]
Seat 1: Barthez91 (big blind) showed [8s Td] and lost with One pair : 7
Seat 2: titi63000 (small blind) (button) showed [8d Jd] and won 20.02€ with Two pairs : Jacks and 7`;

const ALLIN = `Winamax Poker - CashGame - HandId: #20382316-165-1733482507 - Holdem no limit (0.25€/0.50€) - 2026/12/06 11:01:47 UTC
Table: 'Nice 15' 6-max (real money) Seat #3 is the button
Seat 1: Incognito 1 (20€)
Seat 2: aderugx (50€)
Seat 3: Bob (31.20€)
Seat 5: Bob 2 (60€)
*** ANTE/BLINDS ***
Bob 2 posts small blind 0.25€
Incognito 1 posts big blind 0.50€
Dealt to aderugx [Ah Kd]
*** PRE-FLOP *** 
aderugx raises 0.75€ to 1.25€
Bob calls 1.25€
Bob 2 folds
Incognito 1 raises 18.50€ to 20€ and is all-in
aderugx raises 30€ to 50€ and is all-in
Bob folds
Uncalled bet (30€) returned to aderugx
*** FLOP *** [Qs 7h 2c]
*** TURN *** [Qs 7h 2c][Kh]
*** RIVER *** [Qs 7h 2c Kh][3d]
*** SHOW DOWN ***
Incognito 1 shows [Jc Jd] (One pair : Jacks)
aderugx shows [Ah Kd] (One pair : Kings)
aderugx collected 41.50€ from pot
*** SUMMARY ***
Total pot 41.50€ | Rake 0€
Board: [Qs 7h 2c Kh 3d]`;

test("money", () => {
  assert.equal(parseMoney("1,234.50€"), 1234.5);
  assert.equal(parseMoney("0,50 €"), 0.5);
  assert.equal(parseMoney("$0.25"), 0.25);
  assert.ok(Number.isNaN(parseMoney("abc")));
});

test("parses a Winamax heads-up hand", () => {
  const h = parseHandHistory(RIVER);
  assert.equal(h.site, "Winamax");
  assert.equal(h.handId, "5281577-471-1382586707");
  assert.equal(h.sb, 0.5);
  assert.equal(h.bb, 1);
  assert.equal(h.currency, "€");
  assert.equal(h.table, "Gold Coast-Tweed 13");
  assert.equal(h.maxSeats, 2);
  assert.equal(h.button, 2);
  assert.deepEqual(h.seats, [
    { seat: 1, name: "Barthez91", stack: 138.61 },
    { seat: 2, name: "titi63000", stack: 116.4 },
  ]);
  assert.equal(h.hero, "Barthez91");
  assert.deepEqual(h.heroCards, ["8s", "Td"]);
  assert.deepEqual(h.board, ["5d", "Ks", "7c", "Jc", "7d"]);
  assert.equal(h.totalPot, 20.02);
  assert.equal(h.rake, 0.98);
  const raise = h.actions.find((a) => a.kind === "raise" && a.name === "Barthez91");
  assert.deepEqual(raise, { kind: "raise", street: "preflop", name: "Barthez91", to: 7.5, allIn: false });
});

test("replays a hand step by step", () => {
  const r = buildReplay(parseHandHistory(RIVER));
  const seat = (i: number, n: string) => (i < 0 ? r.start : r.steps[i].state).seats.find((s) => s.name === n)!;
  assert.equal(seat(-1, "titi63000").bet, 0.5);
  assert.equal(seat(-1, "Barthez91").bet, 1);
  assert.equal(seat(0, "titi63000").bet, 2.5);
  assert.equal(seat(1, "Barthez91").bet, 7.5);
  // Flop dealt: bets swept into the pot.
  const flop = r.steps[3];
  assert.equal(flop.kind, "street");
  assert.equal(flop.state.pot, 15);
  assert.deepEqual(flop.state.board, ["5d", "Ks", "7c"]);
  assert.equal(flop.text((x) => `${x}€`), "Flop 5d Ks 7c · pot 15€");
  const kinds = r.steps.map((s) => s.kind).join(",");
  assert.equal(kinds, "action,action,action,street,action,action,street,action,action,action,street,action,action,showdown,collect");
  const sd = r.steps.at(-2)!;
  assert.deepEqual(sd.state.seats.find((s) => s.name === "titi63000")!.shown, ["8d", "Jd"]);
  const end = r.steps.at(-1)!.state;
  assert.equal(end.done, true);
  assert.equal(end.pot, 0);
  assert.equal(seat(r.steps.length - 1, "titi63000").stack, 116.4 - 10.5 + 20.02);
  // The hero's cards are known from the start.
  assert.deepEqual(seat(-1, "Barthez91").shown, ["8s", "Td"]);
  assert.equal(seat(-1, "titi63000").shown, null);
});

test("all-in, uncalled bet, names that start alike", () => {
  const h = parseHandHistory(ALLIN);
  assert.deepEqual(
    h.seats.map((s) => s.name),
    ["Incognito 1", "aderugx", "Bob", "Bob 2"],
  );
  assert.equal(h.actions.filter((a) => a.name === "Bob 2").length, 2);
  const shove = h.actions.find((a) => a.kind === "raise" && a.name === "Incognito 1");
  assert.deepEqual(shove, { kind: "raise", street: "preflop", name: "Incognito 1", to: 20, allIn: true });
  const r = buildReplay(h);
  const back = r.steps.find((s) => s.action?.kind === "return")!;
  const hero = back.state.seats.find((s) => s.name === "aderugx")!;
  assert.equal(hero.bet, 20);
  assert.equal(hero.stack, 30);
  // No action after the preflop: the board is dealt at the showdown.
  const sd = r.steps.find((s) => s.kind === "showdown")!;
  assert.equal(sd.state.board.length, 5);
  assert.equal(sd.state.pot, 41.5);
  const end = r.steps.at(-1)!.state.seats.find((s) => s.name === "aderugx")!;
  assert.equal(end.stack, 71.5);
  assert.equal(end.won, 41.5);
});

test("PokerStars-style text", () => {
  const h = parseHandHistory(`PokerStars Hand #1234567890: Hold'em No Limit ($0.25/$0.50 USD) - 2024/01/01 12:00:00 ET
Table 'Alpha' 6-max Seat #1 is the button
Seat 1: Hero ($50 in chips)
Seat 2: Vil ($48.25 in chips)
Vil: posts small blind $0.25
Hero: posts big blind $0.50
*** HOLE CARDS ***
Dealt to Hero [Tc Td]
Vil: raises $1 to $1.50
Hero: folds
Uncalled bet ($1) returned to Vil
Vil collected $1 from pot
*** SUMMARY ***
Total pot $1 | Rake $0`);
  assert.equal(h.handId, "1234567890");
  assert.equal(h.currency, "$");
  assert.equal(h.bb, 0.5);
  assert.equal(h.button, 1);
  assert.equal(h.seats[1].stack, 48.25);
  assert.deepEqual(h.actions.map((a) => a.kind), ["post", "post", "raise", "fold", "return", "collect"]);
});

test("PT4 cards", async () => {
  const { cardFromPt4 } = await import("./pt4");
  assert.equal(cardFromPt4(52), "As");
  assert.equal(cardFromPt4(39), "Ah");
  assert.equal(cardFromPt4(25), "Kd");
  assert.equal(cardFromPt4(1), "2c");
  assert.equal(cardFromPt4(0), null);
});

const BETCLIC = `*** HEADER ***
Site: Betclic.fr
Game Mode: Cash Game
Game Type: NL Texas Hold'em
Game Name: NLHE 0.02/0.05 6 Max
Game ID: 01M986K8KCF2CRK5WPXV12V2XJ
Hand ID: 01M98K79N6HXPK1Q4TFCMF7MMJ
Date & Time: 2026-12-07 15:51:09 (UTC)
Table ID: 01M986K8KCZ577C9EWGKMAK8XS
Blinds: €0.02/€0.05
Total Pot: €1.11
Rake: €0.06
*** PLAYERS ***
Seat 1: maestro18 (€6.63) [BTN]
Seat 2: MaxDr644 (€5.00) [SB Hero]
Seat 4: driktony (€5.37) [BB]
Seat 5: Soupat69 (€6.28)
Seat 6: BesTCliK (€9.45)
*** HOLE CARDS ***
maestro18: [Ks 8d]
MaxDr644: [Qs Kh]
*** PRE-FLOP ***
15:51:09 - MaxDr644: Posts SB €0.02
15:51:09 - driktony: Posts BB €0.05
15:51:30 - Soupat69: Sits out
15:51:30 - Soupat69: Folds
15:51:31 - Soupat69: Sits in
15:51:33 - BesTCliK: Folds
15:51:37 - maestro18: Calls €0.05
15:51:48 - MaxDr644: Raises to €0.21
15:51:53 - driktony: Sits in
15:52:00 - driktony: Folds
15:52:01 - maestro18: Calls €0.16
*** FLOP *** [Tc 9s 3d]
15:52:09 - MaxDr644: Checks
15:52:10 - maestro18: Checks
*** TURN *** [Tc 9s 3d 4s]
15:52:18 - MaxDr644: Bets €0.16
15:52:20 - maestro18: Raises to €0.32
15:52:24 - MaxDr644: Calls €0.16
*** RIVER *** [Tc 9s 3d 4s Qh]
15:52:27 - MaxDr644: Checks
15:52:31 - maestro18: All-in
15:52:40 - MaxDr644: Folds
*** SUMMARY ***
maestro18 wins main pot of €1.05

------------

*** HEADER ***
Site: Betclic.fr`;

test("Betclic's own format", () => {
  const h = parseHandHistory(BETCLIC);
  assert.equal(h.site, "Betclic");
  assert.equal(h.handId, "01M98K79N6HXPK1Q4TFCMF7MMJ");
  assert.equal(h.sb, 0.02);
  assert.equal(h.bb, 0.05);
  assert.equal(h.currency, "€");
  assert.equal(h.maxSeats, 6);
  assert.equal(h.button, 1);
  assert.equal(h.hero, "MaxDr644");
  assert.deepEqual(h.heroCards, ["Qs", "Kh"]);
  assert.deepEqual(h.board, ["Tc", "9s", "3d", "4s", "Qh"]);
  assert.equal(h.totalPot, 1.11);
  assert.equal(h.rake, 0.06);
  assert.equal(h.seats[1].stack, 5);
  // maestro18: 6.63 − 0.21 − 0.32 = 6.10 behind on the river: the bare all-in is a bet of 6.10.
  assert.deepEqual(h.actions.find((a) => a.name === "maestro18" && a.street === "river"), {
    kind: "bet",
    street: "river",
    name: "maestro18",
    amount: 6.1,
    allIn: true,
  });
  const r = buildReplay(h);
  const end = r.steps.at(-1)!.state;
  assert.equal(end.done, true);
  assert.equal(end.seats.find((s) => s.name === "MaxDr644")!.stack, 5 - 0.21 - 0.32);
});
