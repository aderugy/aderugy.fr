import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBook, rangeCombos, withFold, type RangeRow } from "./ranges";

const row = (grp: string, hero: string, villain: string | null, range: string, variant = ""): RangeRow => ({
  collection: "NL25-50",
  grp,
  name: hero,
  hero,
  villain,
  variant,
  range,
  sort: 0,
});

const book = buildBook([
  row("OR", "BTN", null, "AA,KK,QQ,AKs,A3s,72o"),
  row("C3bet", "BTN", "BB", "QQ,[50]A3s[/50]"),
  row("4bet", "BTN", "BB", "AA,KK"),
  row("Call", "BB", "BTN", "QQ,AQs"),
  row("3bet", "BB", "BTN", "AA,KK,AKs,A5s"),
  row("C4bet", "BB", "BTN", "KK"),
  row("5bet", "BB", "BTN", "AA,A5s"),
  row("CAI", "BB", "BTN", "AA"),
]);
const chart = (hero: string, villain: string | null, order: number) =>
  book.charts.find((c) => c.hero === hero && c.villain === villain && c.order === order)!;
const fold = (f: ReturnType<typeof withFold>) => f.actions.find((a) => a.name === "fold")!.hands;

test("open: fold is every other hand", () => {
  const f = withFold(book, chart("BTN", null, 0));
  assert.equal(f.arriving, null);
  assert.equal(f.from, null);
  assert.equal(fold(f).get("AA"), undefined);
  assert.equal(fold(f).get("T9s"), 1);
  assert.equal(fold(f).size, 169 - 6);
});

test("vs open: first decision, he arrives with every hand", () => {
  const f = withFold(book, chart("BB", "BTN", 1));
  assert.equal(f.arriving, null);
  assert.equal(fold(f).get("AA"), undefined);
  assert.equal(fold(f).get("QQ"), undefined);
  assert.equal(fold(f).get("72o"), 1);
});

test("vs 3bet: his open minus what continues", () => {
  const f = withFold(book, chart("BTN", "BB", 2));
  assert.equal(f.from?.chart.order, 0);
  assert.equal(f.from?.action, "raise");
  const h = fold(f);
  assert.deepEqual([...h.keys()].sort(), ["72o", "A3s", "AKs"]);
  assert.equal(h.get("A3s"), 0.5);
  assert.equal(h.get("T9s"), undefined, "not in his open: no fold either");
  assert.equal(rangeCombos(f.arriving), 6 * 3 + 4 * 2 + 12);
});

test("vs 4bet: his 3bet against that villain minus what continues", () => {
  const f = withFold(book, chart("BB", "BTN", 3));
  assert.equal(f.from?.action, "3bet");
  assert.deepEqual([...fold(f).keys()].sort(), ["AKs"]);
});

test("vs all-in: his 5bet minus the call", () => {
  const f = withFold(book, chart("BB", "BTN", 4));
  assert.equal(f.from?.action, "5bet");
  assert.deepEqual([...fold(f).keys()], ["A5s"]);
});

test("vs all-in after his 4bet: he opened (SB vs BB), fold = his 4bet minus the call", () => {
  const bvb = buildBook([
    row("OR", "SB", null, "AA,KK,QQ,AKs,A5s,72o"),
    row("4bet", "SB", "BB", "AA,KK,QQ,AKs,[50]A5s[/50]"),
    row("5bet", "SB", "BTN", "AA,KK,QQ,JJ"),
    row("CAI", "SB", "BB", "AA,KK,AKs"),
  ]);
  const c = bvb.charts.find((x) => x.hero === "SB" && x.villain === "BB" && x.order === 4)!;
  const f = withFold(bvb, c);
  assert.equal(f.from?.chart.order, 2);
  assert.equal(f.from?.action, "4bet");
  assert.equal(f.missing, false);
  assert.deepEqual([...fold(f).keys()].sort(), ["A5s", "QQ"]);
  assert.equal(fold(f).get("A5s"), 0.5);
  assert.equal(fold(f).get("72o"), undefined, "not in his 4bet: no fold");
});

test("previous decision missing: every hand, flagged", () => {
  const lone = buildBook([row("C3bet", "CO", "BTN", "QQ")]);
  const f = withFold(lone, lone.charts[0]);
  assert.equal(f.missing, true);
  assert.equal(f.arriving, null);
  assert.equal(fold(f).get("AA"), 1);
});
