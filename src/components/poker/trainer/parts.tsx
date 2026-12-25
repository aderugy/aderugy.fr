"use client";

/**
 * The pieces of a drill that know nothing about where its hands come from:
 * the site's trainers (Practice, spots in Supabase) and aderugy-desktop's
 * Trainer page (PioSOLVER saves) both use them.
 */

import { comboCards } from "@/lib/solver/cards";
import { fmtBb, totalPot } from "@/lib/solver/gameState";
import { STREET_LABELS } from "@/lib/solver/types";
import { streetLines } from "@/lib/trainer/labels";
import type { Decision, Hand } from "@/lib/trainer/play";
import type { Frame } from "@/lib/trainer/replay";
import type { Scene } from "@/lib/trainer/scene";
import { bands, playableFreqs } from "@/lib/trainer/score";
import { GRADE_LABELS, type Grade } from "@/lib/trainer/types";
import { BoardCards, PlayingCard } from "@/components/poker/trainer/Cards";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";

export const fmt = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(x < 10 ? 2 : 1).replace(/\.?0+$/, ""));

export function ActionRow({
  decision,
  scene,
  answered,
  onChoose,
}: {
  decision: Decision;
  scene: Scene;
  answered: boolean;
  onChoose: (i: number) => void;
}) {
  return (
    <div className="flex shrink-0 gap-2">
      <RngBadge value={decision.rng} />
      <div
        className="grid flex-1 gap-2"
        style={{ gridTemplateColumns: `repeat(${Math.min(scene.actions.length, 4)}, minmax(0, 1fr))` }}
      >
        {scene.actions.map((a, i) => {
          const picked = answered && decision.chosenIndex === i;
          const expected = answered && decision.scored?.expectedIndex === i;
          return (
            <button
              key={a.id}
              type="button"
              disabled={answered}
              onClick={() => onChoose(i)}
              className={[
                "relative touch-manipulation rounded-lg px-2 py-3 text-sm font-semibold text-white shadow transition",
                answered && !picked && !expected ? "opacity-40" : "",
                expected ? "ring-4 ring-emerald-400" : "",
                picked && !expected ? "ring-4 ring-red-500" : "",
              ].join(" ")}
              style={{ backgroundColor: a.color }}
            >
              <span className="absolute left-1.5 top-1 hidden text-[10px] font-normal opacity-70 sm:inline">{i + 1}</span>
              {a.label}
              {a.amountBb != null && (
                <span className="block text-[11px] font-normal opacity-90">
                  {a.allIn ? "all-in " : ""}
                  {fmt(a.amountBb)} bb
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Under the table while it plays out: what is happening, and a way to skip. Same height as the action row. */
export function ReplayBar({ frame, index, count, onSkip }: { frame: Frame; index: number; count: number; onSkip: () => void }) {
  return (
    <div className="flex h-[3.75rem] shrink-0 items-center gap-3 rounded-lg border border-line bg-surface px-3">
      <div className="min-w-0 flex-1">
        <p key={`${index}-${frame.caption}`} className="trn-pop truncate text-sm font-semibold">
          {frame.caption}
        </p>
        <div className="mt-1 flex gap-1" aria-hidden>
          {Array.from({ length: count }, (_, i) => (
            <span key={i} className={`h-1 w-4 rounded-full transition-colors ${i <= index ? "bg-accent" : "bg-foreground/10"}`} />
          ))}
        </div>
      </div>
      <button
        type="button"
        onClick={onSkip}
        className="shrink-0 rounded-md border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-foreground"
      >
        Skip <span className="hidden opacity-70 sm:inline">(space)</span>
      </button>
    </div>
  );
}

export function RngBadge({ value }: { value: number }) {
  return (
    <div className="flex w-16 shrink-0 flex-col items-center justify-center rounded-lg border-2 border-foreground/80 bg-surface">
      <span className="text-[9px] uppercase tracking-wide text-muted">RNG</span>
      <span className="text-2xl font-bold tabular-nums leading-none">{value}</span>
    </div>
  );
}

export function GradeCounts({ counts }: { counts: Record<Grade, number> }) {
  return (
    <div className="mt-2 flex flex-wrap justify-center gap-1.5">
      {(Object.keys(GRADE_LABELS) as Grade[]).map((g) => (
        <span key={g} className={`rounded px-1.5 py-0.5 text-[11px] ${GRADE_STYLES[g]}`}>
          {GRADE_LABELS[g]} {counts[g]}
        </span>
      ))}
    </div>
  );
}

/** The combo's bands as one bar in the button colours, with the roll marked. */
export function BandBar({
  vector,
  colors,
  labels,
  rng,
}: {
  vector: number[];
  colors: string[];
  labels: string[];
  rng: number;
}) {
  const play = playableFreqs(vector) ?? vector.map(() => 0);
  const b = bands(play);
  return (
    <div>
      <div className="relative flex h-7 overflow-hidden rounded">
        {play.map((f, i) =>
          b[i].end > b[i].start ? (
            <div
              key={i}
              className="flex items-center justify-center overflow-hidden text-[10px] font-medium text-white"
              style={{ width: `${b[i].end - b[i].start}%`, backgroundColor: colors[i] }}
              title={`${labels[i]} ${b[i].start}–${b[i].end - 1}`}
            >
              {b[i].end - b[i].start >= 12 ? labels[i] : ""}
            </div>
          ) : null,
        )}
        <div className="absolute inset-y-0 w-0.5 bg-black dark:bg-white" style={{ left: `${rng + 0.5}%` }} />
      </div>
      <div className="relative mt-0.5 h-4 text-[10px] tabular-nums text-muted">
        <span className="absolute -translate-x-1/2 font-semibold text-foreground" style={{ left: `${rng + 0.5}%` }}>
          {rng}
        </span>
      </div>
    </div>
  );
}

/** How the hand ended, in one sentence. */
export function endSentence(hand: Hand): string {
  const end = hand.end;
  if (!end) return "";
  const t = hand.state.terminal;
  switch (end.reason) {
    case "fold":
      if (t?.kind === "fold") {
        const loser = t.winner === hand.heroSeat ? hand.villainSeat : hand.heroSeat;
        return `${loser === hand.heroSeat ? "You fold" : `${loser} folds`} — ${t.winner === hand.heroSeat ? "you win" : `${t.winner} wins`} ${fmtBb(t.potBb)} bb.`;
      }
      return "Hand over.";
    case "showdown":
      return `Showdown — pot ${fmtBb(t?.potBb ?? totalPot(hand.state))} bb.`;
    case "allin":
      return `All-in and called — pot ${fmtBb(t?.potBb ?? totalPot(hand.state))} bb.`;
    case "end_of_solution":
      return "End of solution: the tree has nothing after this point.";
    case "branch_not_developed":
      return "Branch not developed: your option has no branch in the tree.";
    case "off_range":
      return "Off range: the solution has no strategy for this hand here.";
    case "no_runout":
      return "No runout in the tree is possible with your cards.";
    case "end_of_street":
      return "End of street: the betting round is over.";
  }
}

export function EndBanner({ hand }: { hand: Hand }) {
  const villain = hand.villainCombo ? comboCards(hand.villainCombo) : null;
  return (
    <div className="rounded-lg border border-line bg-background/50 px-3 py-2 text-sm">
      <p className="font-medium">{endSentence(hand)}</p>
      {villain && (
        <p className="mt-1 flex items-center gap-2 text-xs text-muted">
          {hand.villainSeat} shows
          <span className="flex gap-0.5">
            <PlayingCard card={villain[0]} size="sm" />
            <PlayingCard card={villain[1]} size="sm" />
          </span>
        </p>
      )}
    </div>
  );
}

export function HandLine({ hand }: { hand: Hand }) {
  const rows = streetLines(hand.state.log, hand.state.board);
  if (rows.length === 0) return null;
  const who = (seat: string) => (seat === hand.heroSeat ? "You" : seat);
  return (
    <div className="space-y-1 text-xs">
      {rows.map((r) => (
        <div key={r.street} className="grid grid-cols-[3.25rem_1fr] items-start gap-x-2">
          <span className="text-muted">{STREET_LABELS[r.street]}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {r.cards.length > 0 && <BoardCards cards={r.cards} size="xs" />}
            <span>
              {r.actions
                .map((a) => `${who(a.seat)} ${a.label.toLowerCase()}${a.amountBb != null && a.kind !== "call" ? ` (${fmt(a.amountBb)})` : ""}`)
                .join(" · ")}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}
