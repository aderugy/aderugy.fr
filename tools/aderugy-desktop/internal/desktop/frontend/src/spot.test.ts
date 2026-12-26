import assert from "node:assert/strict";
import { test } from "node:test";
import { after, answerTo, comboEquities, type DecisionNode, engine, evaluate, newDecision, rangeEquity, repaired, rootState, type Spot, type SpotNode, textToWeights, villainCombos, weightsToFlopzilla, weightsToPio } from "./spot";

/** Hero's two usual lines (a new hero node has none: Arthur picks them). */
const lines = () => [
  { id: "bet75", kind: "bet" as const, size: 75, next: null },
  { id: "check", kind: "check" as const, next: null },
];

const base = (over: Partial<Spot>): Spot => {
  const root = newDecision("hero", false, ["Ac", "Qd", "5s"], lines());
  return {
    name: "t",
    board: ["Ac", "Qd", "5s"],
    hero: "AsAh",
    villainRange: "KK",
    heroIp: false,
    potBb: 10,
    stackBb: 100,
    rake: { pct: 0, capBb: 0 },
    eqr: 100,
    root: root.id,
    nodes: { [root.id]: root },
    ...over,
  };
};

test("equity: a set against an underpair on the flop", () => {
  const spot = base({});
  const combos = villainCombos(spot);
  assert.equal(combos.length, 6);
  const eq = rangeEquity(comboEquities(spot.hero, spot.board, combos), Float64Array.from(combos, () => 1));
  assert.ok(eq > 0.95 && eq < 1, String(eq));
});

test("river: equity is exact, check with nothing after = equity × pot", () => {
  const board = ["Ac", "Qd", "5s", "2h", "9c"];
  const root = newDecision("hero", false, board, lines());
  const spot = base({ board, root: root.id, nodes: { [root.id]: root }, hero: "7s6s", villainRange: "KK" });
  const e = engine(spot);
  // Check: no villain node → showdown; KK beats 76 always.
  const out = evaluate(e, root.id, rootState(e), "hero");
  const check = out.actions![root.actions.findIndex((a) => a.kind === "check")];
  assert.equal(check, 0);
});

test("villain folding everything: a bet wins the pot, rake taken", () => {
  const root = newDecision("hero", false, ["Ac", "Qd", "5s"], lines());
  const vil = newDecision("villain", true, ["Ac", "Qd", "5s"]);
  vil.split = { rows: {}, combos: Object.fromEntries(["KsKh", "KsKd", "KsKc", "KhKd", "KhKc", "KdKc"].map((c) => [c, [1, 0, 0]])) };
  const bet = root.actions.find((a) => a.kind === "bet")!;
  bet.next = vil.id;
  const spot = base({ root: root.id, nodes: { [root.id]: root, [vil.id]: vil }, rake: { pct: 5, capBb: 4 } });
  const e = engine(spot);
  const out = evaluate(e, root.id, rootState(e), "hero");
  const i = root.actions.indexOf(bet);
  assert.ok(Math.abs(out.actions![i] - 9.5) < 1e-9, String(out.actions![i]));
});

test("ranges: text with weights and single combos → combo weights → Pio text", () => {
  const w = textToWeights("KK,AsKs:0.5,[50]QQ[/50]");
  assert.equal(w.KsKh, 1);
  assert.equal(w.AsKs, 0.5);
  assert.equal(w.AhKh, undefined);
  assert.equal(w.QsQh, 0.5);
  assert.equal(weightsToPio(w), "AsKs:0.5,KK,QQ:0.5"); // grid order
  // An edited range wins over the text.
  const spot = base({ range: { KsKh: 1 } });
  assert.deepEqual(villainCombos(spot).map((c) => c.combo), ["KsKh"]);
});

test("EQR set on a node applies to lines that stop after it", () => {
  const board = ["Ac", "Qd", "5s"];
  const root = newDecision("hero", false, board, lines());
  const spot = base({ root: root.id, nodes: { [root.id]: root }, eqr: 100 });
  const check = root.actions.findIndex((a) => a.kind === "check");
  const v100 = evaluate(engine(spot), root.id, rootState(engine(spot)), "hero").actions![check];
  const half = { ...spot, nodes: { [root.id]: { ...root, eqr: 50 } } };
  const v50 = evaluate(engine(half), root.id, rootState(engine(half)), "hero").actions![check];
  assert.ok(v100 > 0 && Math.abs(v50 - v100 / 2) < 1e-9, `${v50} ${v100}`);
});

test("Flopzilla export: full hands first, then one bracket per weight", () => {
  const w = textToWeights("KK,QQ:0.5,AsKs:0.25");
  assert.equal(weightsToFlopzilla(w), "KK,[50.0000]QQ[/50.0000],[25.0000]AsKs[/25.0000]");
});

const kinds = (n: SpotNode) => (n as DecisionNode).actions.map((a) => a.kind);

test("after a check the other player checks or bets; after a bet he folds, calls or raises", () => {
  const [bet, check] = lines();
  assert.deepEqual(kinds(answerTo(check, "hero", [])[0]), ["check", "bet"]);
  assert.deepEqual(kinds(answerTo(bet, "hero", [])[0]), ["fold", "call", "raise"]);
  assert.deepEqual(kinds(answerTo(check, "villain", [])[0]), ["bet"]);
  assert.deepEqual(kinds(answerTo(bet, "villain", [])[0]), ["fold", "call"]);
});

test("check, villain bets a third of the pot: hero faces it", () => {
  const spot = base({ potBb: 9 });
  const checked = after(lines()[1], "hero", rootState(engine(spot)));
  assert.equal(checked.closes, false);
  const { state, closes } = after({ id: "b", kind: "bet", size: 100 / 3, next: null }, "villain", checked.state);
  assert.equal(closes, false);
  assert.ok(Math.abs(state.vil - 3) < 1e-9);
});

/** A study as built before the fix: `n` sits after a check by the other player. */
const old = (n: DecisionNode): Spot => {
  const root = newDecision(n.actor === "villain" ? "hero" : "villain", false, [], [{ id: "c", kind: "check", next: n.id }]);
  return base({ heroIp: n.actor === "hero", root: root.id, nodes: { [root.id]: root, [n.id]: n } });
};

test("an old study's fold / call / raise after hero's check becomes check / bet, painting and tree kept", () => {
  const v = newDecision("villain", true, []);
  v.split!.combos = { KsKh: [0.2, 0.3, 0.5] };
  v.actions[1].next = "card";
  v.actions[2].next = "hero";
  const spot = old(v);
  const fixed = repaired(spot);
  const n = fixed.nodes[v.id] as DecisionNode;
  assert.deepEqual(n.actions.map((a) => [a.kind, a.size, a.next]), [["check", undefined, "card"], ["bet", undefined, "hero"]]);
  assert.deepEqual(n.split!.combos.KsKh, [0.5, 0.5]);
  assert.equal(repaired(fixed), fixed); // nothing left to repair
});

test("an old study's fold / call after villain's check becomes a real hero decision", () => {
  const untouched = newDecision("hero", true, []);
  const a = repaired(old(untouched));
  const n = a.nodes[untouched.id] as DecisionNode;
  assert.deepEqual(kinds(n), ["bet"]);
  assert.ok(a.nodes[n.actions[0].next!]);

  const called = newDecision("hero", true, []);
  called.actions[1].next = "card";
  called.pick = 1;
  const m = repaired(old(called)).nodes[called.id] as DecisionNode;
  assert.deepEqual([kinds(m), m.actions[0].next, m.pick], [["check"], "card", 0]);
});
