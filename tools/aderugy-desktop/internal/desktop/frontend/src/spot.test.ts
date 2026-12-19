import assert from "node:assert/strict";
import { test } from "node:test";
import { comboEquities, engine, evaluate, newDecision, rangeEquity, rootState, type Spot, textToWeights, villainCombos, weightsToFlopzilla, weightsToPio } from "./spot";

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
