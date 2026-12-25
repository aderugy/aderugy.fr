"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnswerNumbers } from "@/components/poker/trainer/AnswerNumbers";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";
import { ActionRow, EndBanner, ReplayBar } from "@/components/poker/trainer/parts";
import { PokerTable } from "@/components/poker/trainer/PokerTable";
import { quick, QUICK_DEAL, QUICK_END } from "@/components/poker/trainer/quick";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { STREET_LABELS } from "@/lib/solver/types";
import { type Pack, playPacked, startPacked } from "@/lib/trainer/pack";
import {
  accuracy,
  answerTally,
  avgLoss,
  baseName,
  grade,
  handTally,
  NO_TALLY,
  type PioHand,
  rollMiss,
  stopsHand,
  sumTally,
  type Tally,
} from "@/lib/trainer/pioHand";
import { framesAfter, type Frame } from "@/lib/trainer/replay";
import { sceneFromState } from "@/lib/trainer/scene";

/** What this device remembers of a pack: hands already dealt and the results. */
type Progress = { version: string; seen: number[]; tally: Tally };

const progressKey = (id: string) => `trainer-pack:${id}`;

function readProgress(id: string, version: string): Progress {
  try {
    const p = JSON.parse(localStorage.getItem(progressKey(id)) ?? "null") as Progress | null;
    // Sent again: new hands, the results go on.
    if (p) return { version, seen: p.version === version ? p.seen : [], tally: { ...NO_TALLY, ...p.tally } };
  } catch {
    /* storage off, or unreadable */
  }
  return { version, seen: [], tally: NO_TALLY };
}

/** How long a finished hand with nothing to say stays before the next one. */
const NEXT_MS = 700;

type View = "replay" | "deciding" | "stopped" | "over";
type Replay = { frames: Frame[]; i: number; then: () => void };

/**
 * Plays a pack: hands dealt ahead on PioSOLVER saves (`lib/trainer/pack`).
 * Everything is in the pack: nothing is read from the network. Same rules as
 * aderugy-desktop's Trainer: a hand played right never stops, an action the
 * solver doesn't play stops it at once, and an answer against the roll only
 * is shown when the hand is over.
 */
export function PackDrill({ id, version, name, pack, onEnd }: { id: string; version: string; name: string; pack: Pack; onEnd: () => void }) {
  const [progress, setProgress] = useState<Progress>(() => readProgress(id, version));
  const progressRef = useRef(progress);
  const [current, setCurrent] = useState<{ at: number; hand: PioHand } | null>(null);
  const [view, setView] = useState<View>("replay");
  const [replay, setReplay] = useState<Replay | null>(null);
  const replayRef = useRef<Replay | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(
    (p: Progress) => {
      progressRef.current = p;
      setProgress(p);
      try {
        localStorage.setItem(progressKey(id), JSON.stringify(p));
      } catch {
        /* storage off: this session only */
      }
    },
    [id],
  );
  const count = useCallback((t: Tally) => save({ ...progressRef.current, tally: sumTally(progressRef.current.tally, t) }), [save]);

  const finishReplay = useCallback(() => {
    const r = replayRef.current;
    if (!r) return;
    replayRef.current = null;
    setReplay(null);
    r.then();
  }, []);

  useEffect(() => {
    if (!replay) return;
    const t = window.setTimeout(() => {
      if (replayRef.current !== replay) return;
      if (replay.i + 1 < replay.frames.length) {
        const next = { ...replay, i: replay.i + 1 };
        replayRef.current = next;
        setReplay(next);
      } else finishReplay();
    }, replay.frames[replay.i].ms);
    return () => window.clearTimeout(t);
  }, [replay, finishReplay]);

  /** Shows what happened since decision `from`, then hero's turn or the end. */
  const show = useCallback(
    (at: number, h: PioHand, from: number) => {
      setCurrent({ at, hand: h });
      if (h.end) count(handTally(h));
      const then = () => setView(h.end ? "over" : "deciding");
      const frames = quick(framesAfter(h, from));
      if (!frames.length) return then();
      const r = { frames, i: 0, then };
      replayRef.current = r;
      setReplay(r);
      setView("replay");
    },
    [count],
  );

  const deal = useCallback(async () => {
    setPicked(null);
    const { seen } = progressRef.current;
    const done = seen.length >= pack.hands.length ? [] : seen;
    const left = pack.hands.map((_, i) => i).filter((i) => !done.includes(i));
    const at = left[Math.floor(Math.random() * left.length)];
    try {
      const h = await startPacked(pack, pack.hands[at]);
      save({ ...progressRef.current, seen: [...done, at] });
      show(at, h, -1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [pack, save, show]);

  const begun = useRef(false);
  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    // The first hand, once the page is there.
    void Promise.resolve().then(deal);
  }, [deal]);

  const hand = current?.hand ?? null;
  const choose = (i: number) => {
    if (view !== "deciding" || !current?.hand.pending) return;
    const { at } = current;
    const h = grade(current.hand, i);
    const d = h.decisions[h.decisions.length - 1];
    count(answerTally(d));
    if (stopsHand(d)) {
      // Nothing is packed after it: the hand ends here.
      count(handTally(h));
      setCurrent({ at, hand: h });
      setView("stopped");
      return;
    }
    void playPacked(pack, pack.hands[at], h).then(
      (next) => show(at, next, next.decisions.length - 1),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  };

  const miss = view === "over" && hand ? rollMiss(hand) : -1;
  const stopped = view === "stopped" || miss >= 0;
  const goesOn = view === "over" && miss < 0;
  useEffect(() => {
    if (!goesOn) return;
    const t = window.setTimeout(() => void deal(), NEXT_MS);
    return () => window.clearTimeout(t);
  }, [goesOn, deal]);

  const frame = replay ? replay.frames[replay.i] : null;
  const last = hand?.decisions[hand.decisions.length - 1];
  const asked = view === "deciding" ? hand?.pending : view === "stopped" ? last : null;
  const scene = useMemo(
    () =>
      hand &&
      sceneFromState({
        state: frame ? frame.state : asked ? asked.state : hand.state,
        heroSeat: hand.heroSeat,
        villainSeat: hand.villainSeat,
        stackBb: hand.table.stack / CHIPS_PER_BB,
        heroActions: !frame && asked ? asked.actions : [],
      }),
    [hand, frame, asked],
  );

  if (error || !hand || !scene) return <p className="p-4 text-center text-sm text-muted">{error ?? "Loading…"}</p>;

  const terminal = frame ? frame.state.terminal : view === "over" ? hand.state.terminal : null;
  const ended = !!hand.end && (view === "over" || !!frame?.end);
  const showdown = ended && (hand.end!.reason === "showdown" || hand.end!.reason === "allin");
  const shown = hand.decisions[picked ?? (view === "stopped" ? hand.decisions.length - 1 : miss)];
  const { tally, seen } = progress;
  const right = accuracy(tally);
  const lost = avgLoss(tally);

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
      <div className="flex shrink-0 items-center gap-3 text-xs">
        <button type="button" onClick={onEnd} aria-label="Back to the trainers" className="-ml-1 shrink-0 px-1 py-1 text-muted hover:text-foreground">
          ←
        </button>
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <span className="shrink-0 tabular-nums text-muted" title="Hands of this pack already dealt">
          {seen.length} / {pack.hands.length}
        </span>
        <span className="shrink-0 tabular-nums" title={`${tally.correct} / ${tally.decisions} correct · ${tally.blunders} blunders`}>
          <b>{right == null ? "—" : `${Math.round(right)}%`}</b>
        </span>
        <span className="shrink-0 tabular-nums text-muted" title="bb lost per decision">
          {lost == null ? "—" : `−${lost.toFixed(2)}`}
        </span>
      </div>
      <div className="flex shrink-0 justify-between gap-2 text-xs text-muted">
        <span className="truncate">{baseName(hand.table.file)}</span>
        <span className="shrink-0">
          {hand.heroSeat} vs {hand.villainSeat}
        </span>
      </div>
      <div className={`mb-4 flex min-h-0 flex-1 items-center justify-center [container-type:size] ${QUICK_DEAL} ${QUICK_END}`} onClick={frame ? finishReplay : undefined}>
        <PokerTable
          scene={scene}
          combo={hand.combo}
          villainCombo={showdown ? hand.villainCombo : null}
          fit
          handKey={hand.id}
          bubble={frame?.bubble ?? null}
          sweep={frame?.sweep ?? false}
          dealt={frame?.dealt ?? []}
          toAct={frame ? (frame.end ? null : frame.state.toAct) : view === "deciding" ? hand.heroSeat : null}
          winner={ended && terminal?.kind === "fold" ? terminal.winner : null}
        />
      </div>
      <div className="min-h-[3.75rem] shrink-0">
        {frame && replay ? (
          <ReplayBar frame={frame} index={replay.i} count={replay.frames.length} onSkip={finishReplay} />
        ) : asked ? (
          <ActionRow decision={asked} scene={scene} answered={view === "stopped"} onChoose={choose} />
        ) : (
          <EndBanner hand={hand} />
        )}
      </div>
      {stopped && shown && (
        <div className="shrink-0 space-y-2.5">
          {view === "over" && hand.decisions.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {hand.decisions.map((d, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setPicked(i)}
                  aria-pressed={d === shown}
                  className={`rounded-md border px-2 py-1 text-xs ${d === shown ? "border-accent font-semibold" : "border-line text-muted"}`}
                >
                  <span className={`mr-1.5 inline-block size-2 rounded-full ${d.scored ? GRADE_STYLES[d.scored.grade] : ""}`} />
                  {STREET_LABELS[d.state.street]}
                </button>
              ))}
            </div>
          )}
          <AnswerNumbers hand={hand} d={shown} />
          <button type="button" onClick={() => void deal()} className="w-full rounded-lg bg-accent py-3 text-sm font-medium text-white">
            Next hand
          </button>
        </div>
      )}
    </div>
  );
}
