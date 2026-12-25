"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnswerNumbers } from "@/components/poker/trainer/AnswerNumbers";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";
import { ActionRow, EndBanner, ReplayBar } from "@/components/poker/trainer/parts";
import { PokerTable } from "@/components/poker/trainer/PokerTable";
import { quick, QUICK_DEAL, QUICK_END } from "@/components/poker/trainer/quick";
import { RangeGrid } from "@/components/poker/trainer/RangeGrid";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { STREET_LABELS } from "@/lib/solver/types";
import type { PioPlayer } from "@/lib/solver/pio";
import { fileBag } from "@/lib/trainer/deal";
import {
  accuracy,
  answerTally,
  avgLoss,
  baseName,
  grade,
  handTally,
  NO_TALLY,
  type HeroSide,
  type PioHand,
  playOn,
  type PlayOptions,
  rollMiss,
  type Source,
  startHand,
  stopsHand,
  sumTally,
  type Tally,
} from "@/lib/trainer/pioHand";
import { framesAfter, type Frame } from "@/lib/trainer/replay";
import { type SavedTree, treeSource } from "@/lib/trainer/savedTree";
import { sceneFromState } from "@/lib/trainer/scene";
import type { TreeMeta } from "@/lib/trainer/types";

const tallyKey = (id: string) => `trainer-pack:${id}`;

/** The results on a pack, kept on this device. */
function readTally(id: string): Tally {
  try {
    const p = JSON.parse(localStorage.getItem(tallyKey(id)) ?? "null") as { tally?: Partial<Tally> } | null;
    return { ...NO_TALLY, ...p?.tally };
  } catch {
    /* storage off, or unreadable */
    return NO_TALLY;
  }
}

/** How long a finished hand with nothing to say stays before the next one. */
const NEXT_MS = 700;

type View = "loading" | "replay" | "deciding" | "stopped" | "over";
type Replay = { frames: Frame[]; i: number; then: () => void };

/** A tree on its way to the table, with its two players' views of it. */
type Ready = { tree: SavedTree; views: Partial<Record<PioPlayer, Source>> };

/** The hand on the table and how it goes on. */
type Current = { hand: PioHand; source: Source; opts: PlayOptions };

/**
 * Plays a pack: saves cut down to a flop and a few turns by aderugy-desktop
 * (`lib/trainer/savedTree`). Once a board is there, nothing is read from the
 * network. Same rules as aderugy-desktop's Trainer: a hand played right never
 * stops, an action the solver doesn't play stops it at once, and an answer
 * against the roll only is shown when the hand is over.
 */
export function PackDrill({
  id,
  name,
  trees,
  hero,
  load,
  onEnd,
}: {
  id: string;
  name: string;
  trees: TreeMeta[];
  hero: HeroSide;
  load: (t: TreeMeta) => Promise<SavedTree>;
  onEnd: () => void;
}) {
  const [tally, setTally] = useState<Tally>(() => readTally(id));
  const tallyRef = useRef(tally);
  const [current, setCurrent] = useState<Current | null>(null);
  const [view, setView] = useState<View>("loading");
  const [replay, setReplay] = useState<Replay | null>(null);
  const replayRef = useRef<Replay | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  /** The range in place of the table, once the hand stops: stays as chosen. */
  const [range, setRange] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = useCallback(
    (t: Tally) => {
      tallyRef.current = sumTally(tallyRef.current, t);
      setTally(tallyRef.current);
      try {
        localStorage.setItem(tallyKey(id), JSON.stringify({ tally: tallyRef.current }));
      } catch {
        /* storage off: this session only */
      }
    },
    [id],
  );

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
    (c: Current, from: number) => {
      const h = c.hand;
      setCurrent(c);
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

  const [next] = useState(() => {
    const byId = new Map(trees.map((t) => [t.id, t]));
    const bag = fileBag([...byId.keys()]);
    return () => byId.get(bag()!)!;
  });
  /** The board of the next hand, fetched while this one is played. */
  const upcoming = useRef<Promise<Ready> | null>(null);
  const prepare = useCallback(() => {
    upcoming.current ??= load(next()).then((tree) => ({ tree, views: {} }));
    upcoming.current.catch(() => {});
    return upcoming.current;
  }, [load, next]);

  const deal = useCallback(async () => {
    setPicked(null);
    setError(null);
    const ahead = prepare();
    try {
      const { tree, views } = await ahead;
      upcoming.current = null;
      const side: PioPlayer = hero === "both" ? (Math.random() < 0.5 ? "OOP" : "IP") : hero;
      const source = (views[side] ??= treeSource(tree, side));
      const { file, board, turns } = tree.header;
      const opts: PlayOptions = { streets: turns.length || board.length > 3 ? "turn" : "one" };
      show({ hand: await startHand(source, file, side, opts), source, opts }, -1);
      prepare();
    } catch (e) {
      upcoming.current = null;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [hero, prepare, show]);

  const begun = useRef(false);
  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    // The first hand, once the page is there.
    void Promise.resolve().then(deal);
  }, [deal]);

  const hand = current?.hand ?? null;
  const goOn = (c: Current) =>
    void playOn(c.source, c.hand, c.opts).then(
      (h) => show({ ...c, hand: h }, h.decisions.length - 1),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  const choose = (i: number) => {
    if (view !== "deciding" || !current?.hand.pending) return;
    const c = { ...current, hand: grade(current.hand, i) };
    const d = c.hand.decisions[c.hand.decisions.length - 1];
    count(answerTally(d));
    if (stopsHand(d)) {
      setCurrent(c);
      setView("stopped");
    } else goOn(c);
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

  if (error || !hand || !scene)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-sm text-muted">
        <p>{error ?? "Loading the board…"}</p>
        {error && (
          <button type="button" onClick={() => void deal()} className="rounded-lg bg-accent px-5 py-2.5 font-medium text-white">
            Retry
          </button>
        )}
        <button type="button" onClick={onEnd} className="px-3 py-2">
          Back
        </button>
      </div>
    );

  const terminal = frame ? frame.state.terminal : view === "over" ? hand.state.terminal : null;
  const ended = !!hand.end && (view === "over" || !!frame?.end);
  const showdown = ended && (hand.end!.reason === "showdown" || hand.end!.reason === "allin");
  const shown = hand.decisions[picked ?? (view === "stopped" ? hand.decisions.length - 1 : miss)];
  const gridOn = range && stopped && !!shown;
  const right = accuracy(tally);
  const lost = avgLoss(tally);

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
      <div className="flex shrink-0 items-center gap-3 text-xs">
        <button type="button" onClick={onEnd} aria-label="End" className="-ml-1 shrink-0 px-1 py-1 text-muted hover:text-foreground">
          ←
        </button>
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <span className="shrink-0 tabular-nums text-muted" title="Hands played on this device">
          {tally.hands}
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
        {gridOn ? (
          <div className="max-h-full w-[min(100cqw,max(100cqh,20rem))] overflow-y-auto [&_.aspect-square]:text-[10px]">
            <RangeGrid hand={hand} d={shown} />
          </div>
        ) : (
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
        )}
      </div>
      <div className={`min-h-[3.75rem] shrink-0 ${gridOn ? "hidden" : ""}`}>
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
          <AnswerNumbers hand={hand} d={shown}>
            <button
              type="button"
              onClick={() => setRange(!range)}
              aria-pressed={range}
              className="ml-auto rounded-md border border-line px-3 py-1.5 text-xs text-muted hover:text-foreground"
            >
              {range ? "Table" : "Range"}
            </button>
          </AnswerNumbers>
          <button type="button" onClick={() => (view === "stopped" && current ? goOn(current) : void deal())} className="w-full rounded-lg bg-accent py-3 text-sm font-medium text-white">
            {view === "stopped" ? "Continue" : "Next hand"}
          </button>
        </div>
      )}
    </div>
  );
}
