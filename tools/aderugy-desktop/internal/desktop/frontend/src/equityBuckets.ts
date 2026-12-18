/** Width of an equity bucket, in equity points. */
export const BUCKET = 5;
export const BUCKETS = 100 / BUCKET;

/** A combo on the equity curve: its value and its slice [x0, x1] of the range, in %. */
export type CurvePoint = { x0: number; x1: number; v: number; combo: string };

/** Bucket of an equity in %: [0,5), [5,10), …, [95,100] (100 goes in the last one). */
export function bucketOf(eq: number): number {
  return Math.max(0, Math.min(BUCKETS - 1, Math.floor(eq / BUCKET)));
}

/**
 * Share of the range (in %, weighted by combos) whose equity falls in each
 * 5 % bucket. The shares add up to 100.
 */
export function equityDensity(pts: CurvePoint[]): number[] {
  const out = new Array<number>(BUCKETS).fill(0);
  for (const q of pts) out[bucketOf(q.v)] += q.x1 - q.x0;
  return out;
}

/**
 * Distribution function at the bucket edges 0, 5, …, 100: the share of the
 * range (in %) with an equity below each edge. 21 values, from 0 to 100.
 */
export function equityCdf(density: number[]): number[] {
  const out = [0];
  for (const d of density) out.push(out[out.length - 1] + d);
  return out;
}
