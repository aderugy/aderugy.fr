"use client";

import { useMemo } from "react";
import { StrategyGrid } from "@/components/poker/StrategyGrid";
import { pioWeights } from "@/lib/solver/pio";
import { type Ask, heroHand, type PioHand } from "@/lib/trainer/pioHand";

/** What hero's whole range does at a decision; `isolate` keeps one action. */
export function RangeGrid({ hand, d, isolate = null }: { hand: PioHand; d: Ask; isolate?: number | null }) {
  const weights = useMemo(() => {
    const w = pioWeights(d.data, hand.table.handOrder, d.state.board);
    // Deep in the tree every hand is only partly there: the most present one fills its cell.
    const top = Math.max(0, ...Object.values(w.hands).map((v) => v.reduce((x, y) => x + y, 0)));
    const k = top > 0 ? 100 / top : 1;
    const scale = (r: Record<string, number[]>) => Object.fromEntries(Object.entries(r).map(([h, v]) => [h, v.map((x) => x * k)]));
    return { hands: scale(w.hands), combos: scale(w.combos) };
  }, [d, hand.table.handOrder]);
  return <StrategyGrid actions={d.actions} weights={weights} dead={new Set(d.state.board)} hovered={heroHand(hand)} isolate={isolate} />;
}
