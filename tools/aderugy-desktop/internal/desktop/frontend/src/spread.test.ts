import assert from "node:assert/strict";
import { test } from "node:test";
import { groupDistances, restrictCards, spreadByHand, spreadFromRunouts, statsOf, BETS } from "./spread";
import type { PioNode, PioRunouts } from "@/lib/solver/pio";

// Three combos, two turns. OOP checks or bets 2 sizes.
const order = ["AhKh", "AsKs", "AhKd"];
const node = (id: string, card: string): PioNode => ({
  id,
  type: "OOP_DEC",
  player: "OOP",
  board: ["Ad", "Ts", "5h", card],
  pot: { oop: 100, ip: 100, start: 0 },
  children: 3,
  flags: [],
  solved: true,
});
const kids = (id: string): PioNode[] =>
  ["c", "b50", "b200"].map((t) => ({ id: `${id}:${t}`, type: "IP_DEC", player: "IP", last: t, board: [], pot: { oop: 100, ip: 100, start: 0 }, children: 2, flags: [], solved: true }));
const card = (c: string, strategy: number[][], range: number[]) => ({
  card: c,
  node: node(`r:0:c:c:${c}`, c),
  children: kids(`r:0:c:c:${c}`),
  equity: {},
  ev: {},
  notes: [],
  combos: { strategy, range },
});
const r: PioRunouts = {
  file: "x.cfr",
  node: { ...node("r:0:c:c", "2c"), type: "SPLIT_NODE" },
  ms: 0,
  cards: [
    // 2c: AhKh always checks, AsKs always bets small, AhKd 50/50 small/big.
    card("2c", [[1, 0, 0], [0, 1, 0.5], [0, 0, 0.5]], [1, 1, 1]),
    // 3c: everything bets big; AhKd half in range.
    card("3c", [[0, 0, 0], [0, 0, 0], [1, 1, 1]], [1, 1, 0.5]),
  ],
};

test("actions: union plus Bets for two sizes", () => {
  const d = spreadFromRunouts(r, order, 10000);
  assert.deepEqual(d.cards, ["2c", "3c"]);
  assert.equal(d.actions.length, 4);
  assert.equal(d.actions.at(-1)!.label, BETS);
  assert.equal(d.obs.length, 6);
});

test("mean, spread between cards and between combos", () => {
  const d = spreadFromRunouts(r, order, 10000);
  const AKs = spreadByHand(d, null).get("AKs")!;
  const check = 0;
  // AKs: 2 combos × 2 cards, weight 1 each. Check: AhKh on 2c only → 1/4.
  assert.ok(Math.abs(AKs.mu[check] - 0.25) < 1e-9);
  // σ total of {1,0,0,0} = sqrt(0.1875); per card: 2c 0.5, 3c 0 → σ turns 0.25.
  assert.ok(Math.abs(AKs.sd[check] - Math.sqrt(0.1875)) < 1e-9);
  assert.ok(Math.abs(AKs.sdT[check] - 0.25) < 1e-9);
  assert.ok(Math.abs(AKs.sdC[check] - Math.sqrt(0.1875 - 0.0625)) < 1e-9);
  // Check played (≥5 %) on 2c only: half the weight.
  assert.ok(Math.abs(AKs.used[check] - 0.5) < 1e-9);
  // Every AKs combo is pure.
  assert.ok(Math.abs(AKs.mix) < 1e-9);
  assert.equal(AKs.combos, 2);
});

test("Bets sums the sizes, the mix ignores it", () => {
  const d = spreadFromRunouts(r, order, 10000);
  const AKo = spreadByHand(d, null).get("AKo")!;
  const bets = d.actions.length - 1;
  assert.ok(Math.abs(AKo.mu[bets] - 1) < 1e-9);
  assert.ok(Math.abs(AKo.sd[bets]) < 1e-9);
  // 50/50 on 2c (weight 1), pure on 3c (weight 0.5): mix = 0.5 × 1/1.5.
  assert.ok(Math.abs(AKo.mix - 0.5 / 1.5) < 1e-9);
  assert.ok(Math.abs(AKo.combos - 0.75) < 1e-9);
});

test("a group of combos across hands", () => {
  const d = spreadFromRunouts(r, order, 10000);
  const hearts = statsOf(d, d.obs.filter((o) => o.combo.includes("h")))!;
  assert.equal(hearts.perCombo.length, 2);
  assert.equal(hearts.perCard.length, 2);
});

test("similarity between cards, clusters", async () => {
  const { cardDistances, clusterCards } = await import("./spread");
  const d = spreadFromRunouts(r, order, 10000);
  const m = cardDistances(d, d.obs);
  // AhKh: check vs bet big → 1; AsKs: small vs big → 1; AhKd: half shared → 0.5 (weight √0.5).
  const w = Math.sqrt(0.5);
  assert.ok(Math.abs(m[0][1] - (1 + 1 + 0.5 * w) / (2 + w)) < 1e-9);
  assert.equal(m[1][0], m[0][1]);
  assert.equal(m[0][0], 0);
  const four = [
    [0, 0.1, 0.9, 0.8],
    [0.1, 0, 0.85, 0.9],
    [0.9, 0.85, 0, 0.05],
    [0.8, 0.9, 0.05, 0],
  ];
  const c = clusterCards(four, 2);
  assert.deepEqual(c.clusters.map((x) => [...x].sort()).sort(), [[0, 1], [2, 3]]);
  assert.equal(c.order.length, 4);
});

test("cards switched off: the stats count the others only", () => {
  const d = spreadFromRunouts(r, order, 10000);
  const only2c = restrictCards(d, new Set(["3c"]));
  assert.deepEqual(only2c.cards, ["2c"]);
  assert.ok(only2c.obs.every((o) => o.t === 0));
  const AKs = spreadByHand(only2c, null).get("AKs")!;
  // On 2c AhKh checks, AsKs doesn't: check 1/2, no spread between cards.
  assert.ok(Math.abs(AKs.mu[0] - 0.5) < 1e-9);
  assert.ok(Math.abs(AKs.sdT[0]) < 1e-9);
  assert.equal(AKs.combos, 2);
  // Every card off: left whole.
  assert.equal(restrictCards(d, new Set(["2c", "3c"])), d);
});

test("similarity by groups: other combos, same split and play → alike", () => {
  const f = (bet: number) => new Float64Array([1 - bet, bet]);
  const d = {
    actions: [
      { label: "Check", kind: "check", color: "#0f0" },
      { label: "Bet 50%", kind: "bet", color: "#f00" },
    ],
    cards: ["2c", "3c", "4c"],
    boards: [
      ["Ad", "Ts", "5h", "2c"],
      ["Ad", "Ts", "5h", "3c"],
      ["Ad", "Ts", "5h", "4c"],
    ],
    obs: [
      // 2c: AhKh (top pair) bets. 3c: AsKs (top pair) bets. 4c: AsKs checks.
      { t: 0, combo: "AhKh", hand: "AKs", w: 1, f: f(1) },
      { t: 1, combo: "AsKs", hand: "AKs", w: 1, f: f(1) },
      { t: 2, combo: "AsKs", hand: "AKs", w: 1, f: f(0) },
    ],
    missing: [],
  } as unknown as Parameters<typeof groupDistances>[0];
  const g = groupDistances(d, d.obs, "made");
  assert.equal(g[0][1], 0);
  assert.equal(g[1][2], 1);
  // Combo by combo, 2c and 3c share no combo.
  assert.ok(Number.isNaN(groupDistances(d, d.obs, "combo")[0][1]));
});
