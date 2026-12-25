import type { Frame } from "@/lib/trainer/replay";

/** Dealing a hand and showing how it ended tell nothing of its play: these frames go fast. */
const AROUND_MS = 120;

/** The frames of a hand, its deal, its end and the last bets going in the pot cut short. */
export function quick(frames: Frame[]): Frame[] {
  const over = frames[frames.length - 1]?.end;
  return frames.map((f, i) => {
    const deal = i === 0 && !f.bubble && f.caption.startsWith("New hand");
    const last = f.end || (over && i >= frames.length - 3 && (f.sweep || !f.bubble) && f.dealt.length === 0);
    return deal || last ? { ...f, ms: Math.min(f.ms, AROUND_MS) } : f;
  });
}

/** The same for the table's own animations. */
export const QUICK_END = "[&_.trn-pot-win]:![animation-duration:200ms] [&_.trn-muck]:![animation-duration:120ms] [&_.trn-flip]:![animation-delay:0ms] [&_.trn-flip]:![animation-duration:120ms]";
export const QUICK_DEAL = "[&_.trn-deal-hole]:![animation-duration:100ms] [&_.trn-deal-hole]:![animation-delay:0ms]";
export const QUICK_BOARD = "[&_.trn-deal]:![animation-duration:100ms] [&_.trn-deal]:![animation-delay:0ms]";
