import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesFromHands, parseAnyRange, rangeGrid, toFlopzilla, toPio } from "./rangeFormat";

const pio = (text: string) => toPio(parseAnyRange(text).entries);
const flop = (text: string) => toFlopzilla(parseAnyRange(text).entries);

test("Pio → Flopzilla: one bracket per weight, heaviest first", () => {
  assert.equal(flop("AA,AKs:0.8"), "AA,[80.0000]AKs[/80.0000]");
  assert.equal(flop("AA,AKs:0.8,AcQc:0.8,AdQd:0.8"), "AA,[80.0000]AKs,AcQc,AdQd[/80.0000]");
  assert.equal(
    flop("QJs:0.5,AA,T9s:0.125,KK:1,98s:0.5"),
    "AA,KK,[50.0000]QJs,98s[/50.0000],[12.5000]T9s[/12.5000]",
  );
});

test("Flopzilla → Pio: weights in %", () => {
  const text =
    "TT,99,AQ,AJs,[25%]AA[/25%],[75%]JJ[/75%],[10%]AKs[/10%],[10%]AJo[/10%],[25%]A5s[/25%],[50%]98s[/50%]";
  assert.equal(pio(text), "TT,99,AQs,AQo,AJs,AA:0.25,JJ:0.75,AKs:0.1,AJo:0.1,A5s:0.25,98s:0.5");
});

test("Flopzilla → Pio: Flopzilla's own export, groups and combos", () => {
  const text =
    "TT-99,AhJh,AcJc,[75.0000]JcJh,JsJh,JsJc[/75.0000],[50.0000]88,QhJh[/50.0000],[12.5000]Ac5c,Ad5d[/12.5000],[5.0000]6c5c,6d5d[/5.0000]";
  assert.equal(
    pio(text),
    "TT,99,AhJh,AcJc,JcJh:0.75,JsJh:0.75,JsJc:0.75,88:0.5,QhJh:0.5,Ac5c:0.125,Ad5d:0.125,6c5c:0.05,6d5d:0.05",
  );
  assert.equal(flop(text), text);
});

test("percent optional, ranges expanded for Pio", () => {
  assert.equal(pio("[50]99,A5s-A3s[/50],KTs+"), "99:0.5,A5s:0.5,A4s:0.5,A3s:0.5,KQs,KJs,KTs");
  assert.equal(pio("[75%]AJo[/75.00%]"), "AJo:0.75");
});

test("round trip keeps the range", () => {
  const start = "AA,KK,[50.0000]QJs[/50.0000],[33.3300]AKo[/33.3300]";
  assert.equal(flop(pio(start)), start);
  assert.equal(pio(flop("AA,AKs:0.8,QJs:0.3333")), "AA,AKs:0.8,QJs:0.3333");
});

test("combos stay as written, case fixed", () => {
  assert.equal(flop("khah:0.5,AsAh"), "AsAh,[50.0000]KhAh[/50.0000]");
  assert.equal(pio("[50%]JcJh[/50%]"), "JcJh:0.5");
});

test("case, spaces and new lines", () => {
  assert.equal(pio("aa, aks:0.8\nqjS"), "AA,AKs:0.8,QJs");
});

test("weight 0 drops, a later weight replaces", () => {
  assert.equal(pio("AA,KK:0,AA:0.5"), "AA:0.5");
});

test("unknown tokens are reported, not converted", () => {
  const p = parseAnyRange("AA,XYZ,AKs:abc,[foo]");
  assert.deepEqual(p.invalid, ["XYZ", "AKs:abc", "[foo]"]);
  assert.equal(toPio(p.entries), "AA");
});

test("grid: share of each hand's combos, and the total", () => {
  const g = rangeGrid(parseAnyRange("AA,AKs:0.5").entries);
  assert.equal(g.hands.get("AA"), 1);
  assert.equal(g.hands.get("AKs"), 0.5);
  assert.equal(g.combos, 8);
  // JcJh is JhJc in handCombos' order: it replaces that combo, not a seventh.
  const c = rangeGrid(parseAnyRange("JJ,JcJh:0.5").entries);
  assert.equal(c.combos, 5.5);
  assert.equal(rangeGrid(parseAnyRange("AcQc:0.8,AdQd:0.8").entries).hands.get("AQs"), 0.4);
});

test("Ranges page copy: grid order, float noise rounded, both formats", () => {
  const hands = new Map([
    ["AKs", 0.30000000000000004],
    ["AA", 1],
    ["72o", 0],
    ["KK", 0.9778],
  ]);
  const entries = entriesFromHands(hands);
  assert.equal(toPio(entries), "AA,AKs:0.3,KK:0.9778");
  assert.equal(toFlopzilla(entries), "AA,[97.7800]KK[/97.7800],[30.0000]AKs[/30.0000]");
});
