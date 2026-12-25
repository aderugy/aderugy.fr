import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { StrategyGrid } from "@/components/poker/StrategyGrid";
import { BoardCards } from "@/components/poker/trainer/Cards";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";
import { ActionRow, BandBar, EndBanner, fmt, HandLine, ReplayBar } from "@/components/poker/trainer/parts";
import { PokerTable } from "@/components/poker/trainer/PokerTable";
import { comboCards } from "@/lib/solver/cards";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { desktopApp } from "@/lib/solver/desktopApp";
import { totalPot } from "@/lib/solver/gameState";
import { pioWeights } from "@/lib/solver/pio";
import { STREET_LABELS } from "@/lib/solver/types";
import { framesAfter, type Frame } from "@/lib/trainer/replay";
import { sceneFromState } from "@/lib/trainer/scene";
import { normalize } from "@/lib/trainer/score";
import { GRADE_LABELS } from "@/lib/trainer/types";
import {
  accuracy,
  addToStats,
  answerTally,
  type Ask,
  avgLoss,
  baseName,
  evLoss,
  fileBag,
  grade,
  type Group,
  handTally,
  heroHand,
  NO_STATS,
  NO_TALLY,
  parseStats,
  type PioHand,
  playOn,
  rollMiss,
  type Source,
  startHand,
  startSpot,
  stopsHand,
  type Tally,
} from "../pioTrainer";
import { SolverQueue, type Ticket } from "../solverQueue";
import { noteAnswer, spotOf, type TaggedSpot } from "../trainerTags";
import { cx, typing, useLocal } from "./pioShared";
import { errText } from "./pio/common";
import { type HandChoice, TagBar, useSpots } from "./TrainerTags";

export const statsKey = (id: string) => `aderugy-desktop.trainer.stats:${id}`;

const SOURCE: Source = {
  tree: desktopApp.tree,
  node: desktopApp.node,
  // Rivers a no_rivers save lacks are re-solved on the fly.
  decision: (file, id) => desktopApp.decision(file, id, true),
  handOrder: desktopApp.handOrder,
};

/** Opens the Pio page on a node of a save. */
export type OpenPio = (file: string, id: string, hand: string) => void;

export const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x)}%`);
export const loss = (x: number | null) => (x == null ? "—" : x.toFixed(2));

/**
 * `loading`: the solver is being read. `replay`: the table plays out what
 * happened. `deciding`: hero must act. `feedback`: stopped on an
 * action the solver doesn't play. `over`: the hand is finished; the next one
 * follows by itself unless an answer went against the roll.
 */
type View = "loading" | "replay" | "deciding" | "feedback" | "over";

type Replay = { frames: Frame[]; i: number; then: () => void };

/** A hand's next part, asked before it is needed. */
type Ahead = { ticket: Ticket; hand: Promise<PioHand> };

type Draw = { file: string; start: (src: Source) => Promise<PioHand> };

/** Saves tried in a row before giving up on dealing a hand. */
const TRIES = 5;

/** Keys are ignored this long after the focus moved by itself: they were meant for the table before. */
const GUARD_MS = 250;

/** Dealing a hand and showing how it ended tell nothing of its play: these frames go fast. */
const AROUND_MS = 120;

/** How long a finished hand with nothing to say stays before the next one. */
const NEXT_MS = 700;

/** The frames of a hand, its deal, its end and the last bets going in the pot cut short. */
function quick(frames: Frame[]): Frame[] {
  const over = frames[frames.length - 1]?.end;
  return frames.map((f, i) => {
    const deal = i === 0 && !f.bubble && f.caption.startsWith("New hand");
    const last = f.end || (over && i >= frames.length - 3 && (f.sweep || !f.bubble) && f.dealt.length === 0);
    return deal || last ? { ...f, ms: Math.min(f.ms, AROUND_MS) } : f;
  });
}

/** The same for the table's own animations. */
const QUICK_END = "[&_.trn-pot-win]:![animation-duration:200ms] [&_.trn-muck]:![animation-duration:120ms] [&_.trn-flip]:![animation-delay:0ms] [&_.trn-flip]:![animation-duration:120ms]";
const QUICK_DEAL = "[&_.trn-deal-hole]:![animation-duration:100ms] [&_.trn-deal-hole]:![animation-delay:0ms]";
const QUICK_BOARD = "[&_.trn-deal]:![animation-duration:100ms] [&_.trn-deal]:![animation-delay:0ms]";

/** A table's size before it is scaled to its cell, and with its solution under it in a tall cell. */
const PANE = { width: 800, height: 580, tall: 1010 };

/** What a session deals: hands from the start of saves, or from tagged spots. */
export type Deck = { files: string[] } | { spots: TaggedSpot[]; hand: HandChoice };

/**
 * A session on a group: one table with its solution on the right, or two to four
 * that each show their own in their cell. The focus goes by itself to the table that has waited the
 * longest, once the one in focus needs nothing more.
 */
export function Drill({
  active,
  group,
  deck,
  notice,
  onEnd,
  onOpenPio,
}: {
  active: boolean;
  group: Group;
  deck: Deck;
  notice: string | null;
  onEnd: () => void;
  onOpenPio: OpenPio;
}) {
  const [stats, setStats] = useLocal(statsKey(group.id), NO_STATS, parseStats);
  const statsRef = useRef(stats);
  const [session] = useState(() => ({ id: crypto.randomUUID(), at: new Date().toISOString() }));
  const [size] = useState(() => ("files" in deck ? deck.files.length : deck.spots.length));
  /** Something to deal next: its save's name, and how. */
  const [draw] = useState(() => {
    if ("files" in deck) {
      const next = fileBag(deck.files);
      return (): Draw | null => {
        const file = next();
        return file === null ? null : { file, start: (src) => startHand(src, file, group.hero, { oneStreet: group.oneStreet }) };
      };
    }
    const byId = new Map(deck.spots.map((s) => [s.id, s]));
    const next = fileBag([...byId.keys()]);
    return (): Draw | null => {
      const s = byId.get(next() ?? "");
      return s ? { file: s.file, start: (src) => startSpot(src, s, { anyHand: deck.hand === "range", oneStreet: group.oneStreet }) } : null;
    };
  });
  const [queue] = useState(() => new SolverQueue(SOURCE));
  const [skipped, setSkipped] = useState<string | null>(notice);
  const [side, setSide] = useState<HTMLElement | null>(null);
  const [focus, setFocus] = useState(0);
  const focusRef = useRef(0);
  const guard = useRef(0);
  /** Tables waiting for hero, the longest first. */
  const [waiting, setWaiting] = useState<number[]>([]);
  const waitingRef = useRef<number[]>([]);
  const n = group.tables;

  const record = useCallback(
    (file: string, t: Tally) => {
      statsRef.current = addToStats(statsRef.current, session, file, t);
      setStats(statsRef.current);
    },
    [session, setStats],
  );

  const focusOn = useCallback((i: number, byItself: boolean) => {
    if (focusRef.current === i) return;
    focusRef.current = i;
    guard.current = byItself ? performance.now() + GUARD_MS : 0;
    setFocus(i);
  }, []);

  const onWait = useCallback(
    (i: number, on: boolean) => {
      const rest = waitingRef.current.filter((x) => x !== i);
      const next = !on ? rest : waitingRef.current.includes(i) ? waitingRef.current : [...rest, i];
      waitingRef.current = next;
      setWaiting(next);
      if (next.length > 0 && !next.includes(focusRef.current)) focusOn(next[0], true);
    },
    [focusOn],
  );

  useEffect(() => {
    if (!active || n < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      focusOn((focusRef.current + (e.shiftKey ? n - 1 : 1)) % n, false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, n, focusOn]);

  const end = () => {
    queue.close();
    onEnd();
  };
  const mine = stats.sessions.find((s) => s.id === session.id)?.tally ?? NO_TALLY;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-5 border-b border-line px-4 text-xs">
        <span className="font-semibold">{group.name}</span>
        <Figure label="Hands" value={String(mine.hands)} />
        <Figure label="Correct" value={pct(accuracy(mine))} title={`${mine.correct} / ${mine.decisions}`} />
        <Figure label="Blunders" value={String(mine.blunders)} />
        <Figure label="EV lost" value={loss(avgLoss(mine))} title="bb per decision, against the best action of each combo" />
        {skipped && (
          <button type="button" onClick={() => setSkipped(null)} title="Dismiss" className="min-w-0 truncate text-amber-600">
            {skipped}
          </button>
        )}
        <button type="button" onClick={end} className="ml-auto shrink-0 rounded-md border border-line px-3 py-1 hover:border-red-500 hover:text-red-500">
          End
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        <main className={cx("grid min-w-0 flex-1", n > 1 && "grid-cols-2 gap-1.5 p-1.5", n > 2 && "grid-rows-2")}>
          {Array.from({ length: n }, (_, i) => (
            <Table
              key={i}
              index={i}
              many={n > 1}
              active={active}
              focused={focus === i}
              waiting={waiting.includes(i)}
              guard={guard}
              group={group}
              tries={Math.min(TRIES, size)}
              draw={draw}
              queue={queue}
              side={side}
              onFocus={focusOn}
              onWait={onWait}
              onSkip={setSkipped}
              record={record}
              onOpenPio={onOpenPio}
            />
          ))}
        </main>
        {n === 1 && <aside ref={setSide} className="flex w-[25rem] shrink-0 flex-col border-l border-line" />}
      </div>
    </div>
  );
}

/** How much the table must shrink to fit its cell, and whether the cell is tall enough for the solution under it. */
function useFit(many: boolean): [(el: HTMLElement | null) => void, { zoom: number; tall: boolean }] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [fitted, setFitted] = useState({ zoom: 1, tall: false });
  useEffect(() => {
    if (!el) return;
    const fit = () => {
      const { width, height } = el.getBoundingClientRect();
      // Hidden (another page is shown): keep the size.
      if (!width || !height) return;
      const tall = many && height >= width;
      const zoom = Math.min(1, width / PANE.width, height / (tall ? PANE.tall : PANE.height));
      setFitted((cur) => (cur.zoom === zoom && cur.tall === tall ? cur : { zoom, tall }));
    };
    fit();
    const o = new ResizeObserver(fit);
    o.observe(el);
    return () => o.disconnect();
  }, [el, many]);
  return [setEl, fitted];
}

/** One table: its hands, one after the other. In focus, it takes the keys. */
function Table({
  index: at,
  many,
  active,
  focused,
  waiting,
  guard,
  group,
  tries,
  draw,
  queue,
  side,
  onFocus,
  onWait,
  onSkip,
  record,
  onOpenPio,
}: {
  index: number;
  many: boolean;
  active: boolean;
  focused: boolean;
  waiting: boolean;
  /** Keys before this time are ignored. */
  guard: { current: number };
  group: Group;
  tries: number;
  draw: () => Draw | null;
  queue: SolverQueue;
  side: HTMLElement | null;
  onFocus: (i: number, byItself: boolean) => void;
  onWait: (i: number, on: boolean) => void;
  onSkip: (why: string) => void;
  record: (file: string, t: Tally) => void;
  onOpenPio: OpenPio;
}) {
  const [fitRef, { zoom, tall }] = useFit(many);
  const changeSpots = useSpots()[1];
  const changeRef = useRef(changeSpots);
  useEffect(() => {
    changeRef.current = changeSpots;
  });
  const [hand, setHand] = useState<PioHand | null>(null);
  const [view, setView] = useState<View>("loading");
  const [replay, setReplay] = useState<Replay | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The decision looked at in the panel (null: the last one). */
  const [picked, setPicked] = useState<number | null>(null);
  /** The solution in place of the table, or not, once chosen (null: by default). */
  const [flipped, setFlipped] = useState<boolean | null>(null);
  const opts = useMemo(() => ({ oneStreet: group.oneStreet }), [group.oneStreet]);

  const alive = useRef(true);
  /** The next hand, dealt while this one is being reviewed. */
  const upcoming = useRef<Ahead | null>(null);
  /** The rest of the hand after the last answer. */
  const rest = useRef<Ahead | null>(null);
  /** The rest of the hand after each possible answer, read while hero thinks. */
  const branches = useRef<Ahead[]>([]);
  /** What to do again after an error. */
  const again = useRef<() => void>(() => {});
  const replayRef = useRef<Replay | null>(null);

  const dealOne = useCallback(async (source: Source): Promise<PioHand> => {
    let why: unknown = null;
    for (let i = 0; i < tries; i++) {
      const next = draw();
      if (!next) break;
      try {
        return await next.start(source);
      } catch (e) {
        why = e;
        // A solver that is off or busy fails for every save: say it at once.
        const code = (e as { code?: string }).code;
        if (code && !["not_found", "not_cfr", "forbidden_path", "solver_error"].includes(code)) throw e;
        if (alive.current) onSkip(`${baseName(next.file)}: ${errText(e)}`);
      }
    }
    throw why ?? new Error("No save to play");
  }, [tries, draw, onSkip]);

  const prepare = useCallback(() => {
    if (upcoming.current) return;
    const ticket = { urgent: false };
    upcoming.current = { ticket, hand: dealOne(queue.for(ticket)) };
    // Handled when it is dealt.
    upcoming.current.hand.catch(() => {});
  }, [dealOne, queue]);

  /** The hand after its last answer. */
  const goAhead = useCallback(
    (h: PioHand, urgent: boolean): Ahead => {
      const ticket = { urgent };
      const next = playOn(queue.for(ticket), h, opts);
      next.catch(() => {});
      return { ticket, hand: next };
    },
    [queue, opts],
  );

  const play = useCallback((frames: Frame[], then: () => void) => {
    const r = frames.length ? { frames, i: 0, then } : null;
    replayRef.current = r;
    setReplay(r);
    if (r) setView("replay");
    else then();
  }, []);

  const finishReplay = useCallback(() => {
    const r = replayRef.current;
    if (!r) return;
    replayRef.current = null;
    setReplay(null);
    r.then();
  }, []);

  useEffect(() => {
    if (!replay) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(
      () => {
        if (replayRef.current !== replay) return;
        if (replay.i + 1 < replay.frames.length) {
          const next = { ...replay, i: replay.i + 1 };
          replayRef.current = next;
          setReplay(next);
        } else finishReplay();
      },
      replay.frames[replay.i].ms * (reduce ? 0.5 : 1),
    );
    return () => window.clearTimeout(t);
  }, [replay, finishReplay]);

  /** Shows a hand that moved: what happened since `from`, then hero's turn or the end. */
  const show = useCallback(
    (h: PioHand, from: number) => {
      setHand(h);
      if (h.end) {
        record(h.table.file, handTally(h));
        prepare();
      } else if (h.pending) {
        branches.current = h.pending.actions.map((_, i) => goAhead(grade(h, i), false));
      }
      play(quick(framesAfter(h, from)), () => setView(h.end ? "over" : "deciding"));
    },
    [play, prepare, record, goAhead],
  );

  const deal = useCallback(() => {
    setError(null);
    setPicked(null);
    setFlipped(null);
    setView("loading");
    prepare();
    const p = upcoming.current!;
    p.ticket.urgent = true;
    void p.hand
      .then((h) => {
        if (!alive.current || upcoming.current !== p) return;
        upcoming.current = null;
        show(h, -1);
      })
      .catch((e) => {
        if (!alive.current || upcoming.current !== p) return;
        upcoming.current = null;
        again.current = deal;
        setError(errText(e));
      });
  }, [prepare, show]);

  const goOn = useCallback(
    (h: PioHand) => {
      setError(null);
      setPicked(null);
      setFlipped(null);
      setView("loading");
      const p = (rest.current ??= goAhead(h, true));
      p.ticket.urgent = true;
      void p.hand
        .then((next) => {
          if (!alive.current || rest.current !== p) return;
          rest.current = null;
          show(next, next.decisions.length - 1);
        })
        .catch((e) => {
          if (!alive.current || rest.current !== p) return;
          rest.current = null;
          again.current = () => goOn(h);
          setError(errText(e));
        });
    },
    [goAhead, show],
  );

  const begun = useRef(false);
  useEffect(() => {
    alive.current = true;
    if (!begun.current) {
      begun.current = true;
      deal();
    }
    return () => {
      alive.current = false;
    };
  }, [deal]);

  const choose = useCallback(
    (i: number) => {
      if (view !== "deciding" || !hand?.pending || !hand.pending.actions[i]) return;
      // Its rest is already there, or on its way: played from the same answer.
      const ahead = branches.current[i];
      branches.current.forEach((b) => (b.ticket.dropped = b !== ahead));
      branches.current = [];
      const h = grade(hand, i);
      record(h.table.file, answerTally(h.decisions[h.decisions.length - 1]));
      changeRef.current((cur) => noteAnswer(cur, spotOf(h, h.decisions[h.decisions.length - 1])));
      setHand(h);
      rest.current = ahead ?? goAhead(h, false);
      if (stopsHand(h.decisions[h.decisions.length - 1])) setView("feedback");
      else goOn(h);
    },
    [view, hand, goOn, goAhead, record],
  );

  const proceed = useCallback(() => {
    if (error) again.current();
    else if (view === "replay") finishReplay();
    else if (view === "feedback" && hand) goOn(hand);
    else if (view === "over") deal();
  }, [error, view, hand, finishReplay, goOn, deal]);

  const over = view === "over";
  const miss = over && hand ? rollMiss(hand) : -1;
  /** Hero has a solution to look at. */
  const stopped = view === "feedback" || miss >= 0;
  const goesOn = over && miss < 0 && !error;
  useEffect(() => {
    if (!goesOn || !active) return;
    const t = window.setTimeout(deal, NEXT_MS);
    return () => window.clearTimeout(t);
  }, [goesOn, active, deal]);

  // Several tables: the solution takes the place of the felt.
  const canFlip = many && !tall && !error && stopped;
  const flip = canFlip && (flipped ?? true);

  useEffect(() => {
    if (!active || !focused) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (performance.now() < guard.current) return e.preventDefault();
      const n = Number(e.key);
      if (n >= 1 && view === "deciding") {
        e.preventDefault();
        choose(n - 1);
      } else if (e.key === " " || e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault();
        if (!e.repeat) proceed();
      } else if (canFlip && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setFlipped(!flip);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, focused, guard, view, choose, proceed, canFlip, flip]);

  const needsHero = !!error || view === "deciding" || stopped;
  useEffect(() => onWait(at, needsHero), [at, needsHero, onWait]);

  const frame = replay ? replay.frames[replay.i] : null;
  const last = hand?.decisions[hand.decisions.length - 1];
  const asked = view === "deciding" ? hand?.pending : view === "feedback" ? last : null;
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

  // Only where the hand stops: before its end, nothing says that an answer went against the roll.
  const solved = !hand ? [] : view === "feedback" ? hand.decisions.slice(-1) : miss >= 0 ? hand.decisions : [];
  // The decision hero is on comes last: no solution yet, only its tags.
  const pending = view === "deciding" ? (hand?.pending ?? null) : null;
  const steps: Ask[] = [...solved, ...(pending ? [pending] : [])];
  const index = Math.min(picked ?? (miss >= 0 ? miss : steps.length - 1), steps.length - 1);
  const shown: Ask | undefined = steps[index];
  const terminal = frame ? frame.state.terminal : over ? hand?.state.terminal : null;
  const ended = !!hand?.end && (over || !!frame?.end);
  const villain = ended && (hand.end!.reason === "showdown" || hand.end!.reason === "allin") ? hand.villainCombo : null;

  const goLabel = !error && (view === "feedback" ? "Continue" : miss >= 0 ? "Next hand" : null);
  const tags = hand && shown && <TagBar key={shown.nodeId} spot={spotOf(hand, shown)} active={active && focused} />;
  const review = (
    <>
      {hand && <HandLine hand={frame ? { ...hand, state: frame.state } : hand} />}
      {steps.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {steps.map((d, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setPicked(i)}
              aria-pressed={i === index}
              title={d.scored ? GRADE_LABELS[d.scored.grade] : "This decision"}
              className={cx("rounded-md border px-2 py-0.5 text-xs", i === index ? "border-accent font-semibold" : "border-line text-muted hover:text-foreground")}
            >
              <span className={cx("mr-1.5 inline-block size-2 rounded-full", d.scored ? GRADE_STYLES[d.scored.grade] : "bg-foreground/40")} />
              {STREET_LABELS[d.state.street]}
            </button>
          ))}
        </div>
      )}
      {!many && tags}
    </>
  );
  const solution =
    hand && shown?.scored ? (
      <Solution hand={hand} d={shown} wide={many} onOpenPio={onOpenPio}>
        {review}
      </Solution>
    ) : (
      <div className="space-y-3">{review}</div>
    );

  return (
    <div
      ref={fitRef}
      onPointerDownCapture={() => onFocus(at, false)}
      className={cx(
        "flex min-h-0 min-w-0 items-center justify-center overflow-hidden",
        many && "rounded-lg border-2",
        many && (focused ? "border-accent" : waiting ? "border-amber-500/70" : "border-line"),
      )}
      title={many && !focused ? "Click or Tab" : undefined}
    >
      <div style={{ width: PANE.width, zoom }} className="shrink-0 px-4">
        {hand && scene && (
          <>
            <div className={cx("mx-auto mb-2 flex w-full max-w-3xl items-center gap-3 text-xs text-muted", many ? "h-7" : "justify-between")}>
              <span className="truncate" title={hand.table.file}>
                {baseName(hand.table.file)}
              </span>
              {many && (
                <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&>div]:flex-nowrap [&_button]:shrink-0 [&_input]:order-first [&_input]:shrink-0">
                  {tags}
                </div>
              )}
              <span className="shrink-0">
                {hand.heroSeat} vs {hand.villainSeat}
              </span>
              {canFlip && (
                <button
                  type="button"
                  onClick={() => setFlipped(!flip)}
                  title={`${flip ? "Show the table" : "Show the solution"} (S)`}
                  className="shrink-0 rounded-md border border-line px-2 py-1 hover:border-accent hover:text-foreground"
                >
                  {flip ? "Table" : "Solution"}
                </button>
              )}
              {many && goLabel && (
                <button type="button" onClick={proceed} title="Space" className="shrink-0 rounded-md bg-accent px-3 py-1 font-medium text-white">
                  {goLabel}
                </button>
              )}
            </div>
            <div className="relative">
              <div
                onClick={frame ? finishReplay : undefined}
                className={cx(
                  // Kept under the solution, so that nothing moves.
                  flip && "invisible",
                  QUICK_DEAL,
                  QUICK_END,
                  hand.decisions.length === 0 && scene.board.length === hand.startState.board.length && QUICK_BOARD,
                )}
              >
                <PokerTable
                  scene={scene}
                  combo={hand.combo}
                  villainCombo={villain}
                  handKey={hand.id}
                  bubble={frame?.bubble ?? null}
                  sweep={frame?.sweep ?? false}
                  dealt={frame?.dealt ?? []}
                  toAct={frame ? (frame.end ? null : frame.state.toAct) : view === "deciding" ? hand.heroSeat : null}
                  winner={ended && terminal?.kind === "fold" ? terminal.winner : null}
                />
              </div>
              {flip && <div className="absolute inset-0">{solution}</div>}
            </div>
          </>
        )}
        <div className="mx-auto mt-5 h-[5.25rem] w-full max-w-3xl">
          {error ? (
            <div className="flex items-center gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">{error}</span>
              <button type="button" onClick={proceed} className="rounded-md border border-line px-2 py-0.5 text-xs hover:bg-inset">
                Retry
              </button>
            </div>
          ) : frame && replay ? (
            <ReplayBar frame={frame} index={replay.i} count={replay.frames.length} onSkip={finishReplay} />
          ) : asked && scene ? (
            <ActionRow decision={asked} scene={scene} answered={view === "feedback"} onChoose={choose} />
          ) : over && hand ? (
            <EndBanner hand={hand} />
          ) : (
            <p className="py-4 text-center text-xs text-muted">{hand ? "Solver…" : "Loading the save…"}</p>
          )}
        </div>
        {many && tall && <div className="mt-3 h-[25rem]">{solution}</div>}
      </div>
      {side &&
        createPortal(
          <>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">{solution}</div>
            {goLabel && (
              <div className="border-t border-line p-3">
                <button type="button" onClick={proceed} title="Space" className="w-full rounded-lg bg-accent py-2 text-sm font-medium text-white">
                  {goLabel}
                </button>
              </div>
            )}
          </>,
          side,
        )}
    </div>
  );
}

function Figure({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className="shrink-0" title={title}>
      <span className="text-muted">{label}</span> <b className="tabular-nums">{value}</b>
    </span>
  );
}

/**
 * What the solver does with hero's combo at a decision answered, and with the
 * whole range. `wide`: the grid on the left, as high as its box.
 */
function Solution({
  hand,
  d,
  wide,
  onOpenPio,
  children,
}: {
  hand: PioHand;
  d: Ask;
  wide: boolean;
  onOpenPio: OpenPio;
  children: React.ReactNode;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const weights = useMemo(() => {
    const w = pioWeights(d.data, hand.table.handOrder, d.state.board);
    // Deep in the tree every hand is only partly there: the most present one fills its cell.
    const top = Math.max(0, ...Object.values(w.hands).map((v) => v.reduce((x, y) => x + y, 0)));
    const k = top > 0 ? 100 / top : 1;
    const scale = (r: Record<string, number[]>) => Object.fromEntries(Object.entries(r).map(([h, v]) => [h, v.map((x) => x * k)]));
    return { hands: scale(w.hands), combos: scale(w.combos) };
  }, [d, hand.table.handOrder]);
  const scored = d.scored;
  if (!scored) return null;
  const freqs = normalize(d.vector) ?? [];
  const lost = evLoss(d);
  const cls = heroHand(hand);
  const numbers = (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2 text-sm">
        <span className={cx("rounded px-1.5 py-0.5 text-xs font-semibold", GRADE_STYLES[scored.grade])}>{GRADE_LABELS[scored.grade]}</span>
        {hand.combo && <BoardCards cards={[...comboCards(hand.combo)]} size="xs" />}
        {lost != null && (
          <span className="tabular-nums text-muted" title={`Against the best action · pot ${fmt(totalPot(d.state))} bb`}>
            {lost < 0.005 ? "no EV lost" : `−${lost.toFixed(2)} bb`}
          </span>
        )}
        <button
          type="button"
          onClick={() => onOpenPio(hand.table.file, d.nodeId, cls)}
          title="Study this decision in the Pio page"
          className="ml-auto rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-foreground"
        >
          Pio ↗
        </button>
      </div>
      <BandBar vector={d.vector} colors={d.actions.map((a) => a.color)} labels={d.actions.map((a) => a.label)} rng={d.rng} />
      <table className="w-full text-xs tabular-nums">
        <thead className="text-muted">
          <tr>
            <th />
            <th className="text-right font-normal">Freq</th>
            <th className="text-right font-normal">EV (bb)</th>
          </tr>
        </thead>
        <tbody onPointerLeave={() => setHover(null)}>
          {d.actions.map((a, i) => (
            <tr key={a.id} onPointerEnter={() => setHover(i)} className={i === scored.expectedIndex ? "font-semibold" : ""}>
              <td className="py-0.5">
                <span className="mr-1.5 inline-block size-2.5 rounded-sm align-middle" style={{ backgroundColor: a.color }} />
                {a.label}
                {i === d.chosenIndex && <span className={cx("ml-1.5 font-normal", i === scored.expectedIndex ? "text-emerald-600" : "text-red-500")}>you</span>}
              </td>
              <td className="text-right">{fmt(Math.round((freqs[i] ?? 0) * 10) / 10)}%</td>
              <td className="text-right">{loss(d.evs[i])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const grid = <StrategyGrid actions={d.actions} weights={weights} dead={new Set(d.state.board)} hovered={cls} isolate={hover} />;
  if (wide) {
    return (
      <div className="flex h-full gap-4">
        <div className="aspect-square h-full shrink-0 [&_.aspect-square]:text-[12px]">{grid}</div>
        <div className="min-w-0 flex-1 space-y-3 overflow-y-auto">
          {children}
          {numbers}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {children}
      {numbers}
      <div className="[&_.aspect-square]:text-[10px]">{grid}</div>
    </div>
  );
}
