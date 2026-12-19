import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTION_PALETTES,
  actionColors,
  actionPalette,
  cleanCustomPalettes,
  foldColor,
  isCustomPalette,
  newCustomPaletteId,
  setActionPalette,
} from "./colors";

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

test("a custom palette sets bets, check/call and fold", () => {
  const mine = { id: "cmine", label: "Mine", ramp: ["#101010", "#202020", "#303030", "#404040"], passive: "#00aa00", fold: "#0000aa" };
  const custom = cleanCustomPalettes([mine, { ...mine, id: "bad id" }, mine]);
  assert.equal(custom.length, 1);
  setActionPalette("cmine", custom);
  assert.equal(actionPalette(), "cmine");
  const c = actionColors([...set, { kind: "fold" as const, sizePct: null, label: "Fold" }]);
  assert.deepEqual(c, [...mine.ramp, "#00aa00", "#0000aa"]);
  setActionPalette("cmine", []); // deleted
  assert.equal(actionPalette(), "pio");
  assert.equal(foldColor(), "#6da2c0");
});

test("custom palettes are validated", () => {
  const ok = { id: "c1", label: "A", ramp: ["#000000", "#000000", "#000000", "#000000"], passive: "#000000", fold: "#000000" };
  assert.ok(isCustomPalette(ok));
  assert.ok(!isCustomPalette({ ...ok, label: " " }));
  assert.ok(!isCustomPalette({ ...ok, fold: "red" }));
  assert.ok(!isCustomPalette({ ...ok, ramp: ok.ramp.slice(1) }));
  assert.ok(/^c[a-z0-9]{1,16}$/.test(newCustomPaletteId()));
});
