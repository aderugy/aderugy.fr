import assert from "node:assert/strict";
import { test } from "node:test";
import { fromPt4Card, offset, parseHoleCards, pt4Card, wallTime } from "./handNotes";

test("PT4 card numbers", () => {
  // Checked on the user's database: 39 = Ah, 22 = Td, 4 = 5c, 16 = 4d, 52 = As.
  assert.equal(pt4Card("Ah"), 39);
  assert.equal(pt4Card("Td"), 22);
  assert.equal(pt4Card("5c"), 4);
  assert.equal(pt4Card("4d"), 16);
  assert.equal(pt4Card("As"), 52);
  assert.equal(pt4Card("2c"), 1);
  assert.equal(pt4Card("Xx"), null);
  for (let n = 1; n <= 52; n++) assert.equal(pt4Card(fromPt4Card(n)), n);
});

test("typed hole cards", () => {
  assert.deepEqual(parseHoleCards("AhKd"), ["Ah", "Kd"]);
  assert.deepEqual(parseHoleCards("kd ah"), ["Ah", "Kd"]);
  assert.deepEqual(parseHoleCards("Td,Ah"), ["Ah", "Td"]);
  assert.deepEqual(parseHoleCards("7c7s"), ["7s", "7c"]);
  assert.equal(parseHoleCards("AhAh"), null);
  assert.equal(parseHoleCards("AK"), null);
  assert.equal(parseHoleCards("AhKdQc"), null);
  assert.equal(parseHoleCards("1h2d"), null);
});

test("wall time and offsets", () => {
  assert.equal(wallTime(new Date(2026, 11, 9, 7, 5, 3)), "2026-12-09T07:05:03");
  assert.equal(offset("2026-12-09T22:00:00", "2026-12-09T22:03:10"), "+3 min");
  assert.equal(offset("2026-12-09T22:00:00", "2026-12-09T20:55:00"), "−1 h 05");
  assert.equal(offset("2026-12-09T22:00:00", "2026-12-09T22:00:20"), "+20 s");
});
