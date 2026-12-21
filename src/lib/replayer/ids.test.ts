import assert from "node:assert/strict";
import { test } from "node:test";
import { handRef, MAX_HANDS, parseHandIds } from "./ids";

test("ids in any layout, once each, in order", () => {
  assert.deepEqual(parseHandIds("384120\n384121, 384125;384120\t#384130"), ["384120", "384121", "384125", "384130"]);
  assert.deepEqual(parseHandIds("1. 384120\n2. 384121"), ["384120", "384121"]);
  assert.deepEqual(parseHandIds("5,6"), []); // a decimal, not two hands
  assert.deepEqual(parseHandIds(""), []);
});

test("room numbers and links", () => {
  assert.deepEqual(parseHandIds("#20382316-165-1733482507 01M98K79N6HXPK1Q4TFCMF7MMJ 20382316000165"), [
    "20382316-165-1733482507",
    "01M98K79N6HXPK1Q4TFCMF7MMJ",
    "20382316000165",
  ]);
  assert.deepEqual(parseHandIds("[main](http://127.0.0.1:7878/replay/12,15) https://aderugy.fr/poker/replayer/99."), ["12", "15", "99"]);
  assert.deepEqual(parseHandIds("http://127.0.0.1:7878/replay/12%2C15"), ["12", "15"]);
});

test("the rest of a table is skipped", () => {
  assert.deepEqual(parseHandIds("id_hand | date | stake | bb\n384120 | 2026-12-09 22:20:30 | NL50 | +12.5 bb"), ["384120"]);
});

test("at most MAX_HANDS", () => {
  assert.equal(parseHandIds(Array.from({ length: 700 }, (_, i) => String(1000 + i)).join(" ")).length, MAX_HANDS);
});

test("id or number", () => {
  assert.deepEqual(handRef("384120"), { id: 384120 });
  assert.deepEqual(handRef("20382316000165"), { no: "20382316000165" });
});
