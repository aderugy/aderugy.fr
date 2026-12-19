import assert from "node:assert/strict";
import { test } from "node:test";
import { zillaCats } from "./zillaCats";

const has = (combo: string, board: string, ...cats: string[]) => {
  const got = zillaCats(combo, board.match(/../g)!);
  for (const c of cats) assert.ok(got.includes(c as never), `${combo} on ${board}: ${c} missing in ${got.join(", ")}`);
  return got;
};

test("made hands and pairs", () => {
  has("AhKd", "AcQd5s", "m:top_pair");
  has("QhJh", "AcQd5s", "m:middle_pair");
  has("5h4h", "AcQd5s", "m:bottom_pair");
  has("KhKd", "AcQd5s", "m:pp_below_top");
  has("3h3d", "AcQd5s", "m:underpair");
  has("KhJd", "AcQd5s", "m:nothing", "d:gs2");
  has("AsKs", "QsJsTs", "m:royal_flush");
});

test("flush draws: 2 cards vs 1 card, with a pair", () => {
  has("Kh9h", "Ah7h2c", "d:fd2", "m:nothing");
  has("Ah7d", "Kh8h2h", "d:fd1", "m:ace_high");
  has("Ah7h", "Kh7c2h", "d:fd2", "m:middle_pair", "c:fd_pair");
});

test("straight draws: 2 cards vs 1 card, combos", () => {
  has("9h8d", "7c6s2d", "d:oesd2");
  has("9h2c", "8c7s6d", "d:oesd1");
  has("Th7c", "9c8s7d", "d:oesd1", "m:bottom_pair", "c:oesd_pair");
  has("9h8h", "7h6s2h", "d:fd2", "d:oesd2", "c:fd_oesd");
});

test("overcards and backdoors on the flop only", () => {
  has("AhKd", "9c7s2d", "d:over");
  has("AhKh", "Qh7s2d", "d:bdfd2");
  const t = has("Ah5c", "Qh7h2d", "d:bdfd1h");
  assert.ok(!t.includes("d:bdfd1l"));
  has("6h5c", "Qh7h2d", "d:bdfd1l");
  const turn = zillaCats("AhKh", ["Qh", "7s", "2d", "3c"]);
  assert.ok(!turn.some((c) => c.startsWith("d:bdfd")));
  const river = zillaCats("9h8h", ["7h", "6s", "2h", "Kc", "Kd"]);
  assert.deepEqual(river, ["m:nothing"]);
});
