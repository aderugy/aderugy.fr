import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAnyRange, rangeGrid, toFlopzilla, toPio } from "./rangeFormat";

const pio = (text: string) => toPio(parseAnyRange(text).entries);
const flop = (text: string) => toFlopzilla(parseAnyRange(text).entries);

test("Pio → Flopzilla", () => {
  assert.equal(flop("AA,AKs:0.8"), "AA,[80%]AKs[/80%]");
  assert.equal(flop("QJs:0.5,AA,KK:1,T9s:0.125"), "AA,KK,[50%]QJs[/50%],[12.5%]T9s[/12.5%]");
});

test("Flopzilla → Pio", () => {
  const text =
    "TT,99,AQ,AJs,[25%]AA[/25%],[75%]JJ[/75%],[10%]AKs[/10%],[10%]AJo[/10%],[25%]A5s[/25%],[50%]98s[/50%]";
  assert.equal(pio(text), "TT,99,AQs,AQo,AJs,AA:0.25,JJ:0.75,AKs:0.1,AJo:0.1,A5s:0.25,98s:0.5");
});

test("Flopzilla groups, percent optional, ranges expanded for Pio", () => {
  assert.equal(pio("[50]99,A5s-A3s[/50],KTs+"), "99:0.5,A5s:0.5,A4s:0.5,A3s:0.5,KQs,KJs,KTs");
  assert.equal(pio("[75%]AJo[/75.00%]"), "AJo:0.75");
});

test("round trip keeps the range", () => {
  const start = "AA,KK,[33.33%]AKo[/33.33%],[50%]QJs[/50%]";
  assert.equal(flop(pio(start)), start);
  assert.equal(pio(flop("AA,AKs:0.8,QJs:0.3333")), "AA,AKs:0.8,QJs:0.3333");
});

test("combos are written the same in both, ordered high card first", () => {
  assert.equal(flop("khAh:0.5,AsAh"), "AsAh,[50%]AhKh[/50%]");
  assert.equal(pio("[50%]AhKh[/50%]"), "AhKh:0.5");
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
  const g = rangeGrid(parseAnyRange("AA,AKs:0.5,AhAs:0").entries);
  assert.equal(g.hands.get("AA"), 1);
  assert.equal(g.hands.get("AKs"), 0.5);
  assert.equal(g.combos, 8);
  const c = rangeGrid(parseAnyRange("AA,AsAh:0.5").entries);
  assert.equal(c.combos, 5.5);
});
