import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_PALETTES, actionColors, actionPalette, setActionPalette } from "./colors";

const bets = [100, 67, 33].map((s) => ({ kind: "bet" as const, sizePct: s, label: `Bet ${s}%` }));
const set = [{ kind: "bet" as const, sizePct: null, label: "All-in" }, ...bets, { kind: "check" as const, sizePct: null, label: "Check" }];

test("the Pio palette is the default", () => {
  setActionPalette(undefined);
  assert.equal(actionPalette(), "pio");
  assert.deepEqual(actionColors(set).slice(0, 4), ACTION_PALETTES.pio.ramp);
});

test("switching palette recolours bets only", () => {
  setActionPalette("vivid");
  const c = actionColors(set);
  assert.deepEqual(c.slice(0, 4), ACTION_PALETTES.vivid.ramp);
  assert.equal(c[4], "#8fbc8b");
  setActionPalette("neon");
  assert.equal(actionPalette(), "pio");
});
