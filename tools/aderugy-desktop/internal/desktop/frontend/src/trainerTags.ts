/**
 * Tagged spots of the Trainer: a decision met in a hand (save, node, hero's
 * combo) with tags of one's own, to find it, study it or play it again. Kept on
 * this computer with what is needed to deal it again. No DOM here.
 */

import type { HandState } from "@/lib/solver/gameState";
import type { PioPlayer, PioPot } from "@/lib/solver/pio";
import type { Grade } from "@/lib/trainer/types";
import { evLoss, type Ask, type PioHand } from "./pioTrainer";

export type TaggedSpot = {
  id: string;
  file: string;
  nodeId: string;
  combo: string;
  hero: PioPlayer;
  /** The table at the decision, and the pot when its street started. */
  state: HandState;
  street: PioPot;
  stack: number;
  tags: string[];
  /** The last answer there. */
  grade: Grade | null;
  /** bb it gave up. */
  loss: number | null;
  at: string;
};

export const spotId = (file: string, nodeId: string, combo: string) => `${file}|${nodeId}|${combo}`;

export function spotOf(h: PioHand, d: Ask): TaggedSpot {
  const { file, hero, stack } = h.table;
  return {
    id: spotId(file, d.nodeId, h.combo!),
    file,
    nodeId: d.nodeId,
    combo: h.combo!,
    hero,
    state: d.state,
    street: d.street,
    stack,
    tags: [],
    grade: d.scored?.grade ?? null,
    loss: evLoss(d),
    at: new Date().toISOString(),
  };
}

export function parseSpots(raw: unknown): TaggedSpot[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s: Partial<TaggedSpot> | null): s is TaggedSpot =>
      !!s && typeof s.id === "string" && typeof s.file === "string" && typeof s.nodeId === "string" && typeof s.combo === "string" && !!s.state && !!s.street && Array.isArray(s.tags),
  );
}

export const cleanTag = (t: string) => t.trim().replace(/\s+/g, " ").slice(0, 30);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Puts a tag on a spot or takes it off; a spot without tags is no longer kept. Most recent first. */
export function toggleTag(spots: TaggedSpot[], spot: TaggedSpot, name: string): TaggedSpot[] {
  const typed = cleanTag(name);
  if (!typed) return spots;
  // "Leak" and "leak" are one tag, written as it was first.
  const tag = tagCounts(spots).find((t) => same(t.tag, typed))?.tag ?? typed;
  const cur = spots.find((s) => s.id === spot.id);
  if (!cur) return [{ ...spot, tags: [tag] }, ...spots];
  const tags = cur.tags.includes(tag) ? cur.tags.filter((t) => t !== tag) : [...cur.tags, tag];
  return tags.length ? spots.map((s) => (s === cur ? { ...s, tags } : s)) : spots.filter((s) => s !== cur);
}

/** The answer given at a spot already tagged. */
export function noteAnswer(spots: TaggedSpot[], spot: TaggedSpot): TaggedSpot[] {
  return spots.some((s) => s.id === spot.id) ? spots.map((s) => (s.id === spot.id ? { ...s, grade: spot.grade, loss: spot.loss } : s)) : spots;
}

/** Every tag in use, the most used first. */
export function tagCounts(spots: TaggedSpot[]): { tag: string; count: number }[] {
  const m = new Map<string, number>();
  for (const s of spots) for (const t of s.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
