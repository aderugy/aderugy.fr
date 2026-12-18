import { test } from "node:test";
import assert from "node:assert/strict";
import { bucketOf, equityCdf, equityDensity } from "./equityBuckets";

test("bucketOf: 5 % buckets, 100 in the last one", () => {
  assert.equal(bucketOf(0), 0);
  assert.equal(bucketOf(4.99), 0);
  assert.equal(bucketOf(5), 1);
  assert.equal(bucketOf(99.9), 19);
  assert.equal(bucketOf(100), 19);
});

test("density weights by combos and sums to 100; cdf ends at 100", () => {
  const pts = [
    { x0: 0, x1: 25, v: 3, combo: "a" },
    { x0: 25, x1: 50, v: 4, combo: "b" },
    { x0: 50, x1: 100, v: 100, combo: "c" },
  ];
  const d = equityDensity(pts);
  assert.equal(d.length, 20);
  assert.equal(d[0], 50);
  assert.equal(d[19], 50);
  const f = equityCdf(d);
  assert.equal(f.length, 21);
  assert.equal(f[0], 0);
  assert.equal(f[1], 50);
  assert.equal(f[19], 50);
  assert.equal(f[20], 100);
});
