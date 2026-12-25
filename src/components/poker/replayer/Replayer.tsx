"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Pt4Hand } from "@/lib/hud/types";
import { allInSpot, equities } from "@/lib/replayer/allin";
import { parseHandHistory, type ParsedHand, type Street } from "@/lib/replayer/parse";
import { cardFromPt4, HERO_NAMES } from "@/lib/replayer/pt4";
import { buildReplay, stepsByStreet, type Replay } from "@/lib/replayer/replay";
import { actionLabel, betShare, decisionKind, fromHero, lastActions, totalPot } from "@/lib/replayer/view";
import { colorForKind } from "@/lib/solver/colors";
import { InlineCards } from "./ReplayCard";
import { ReplayTable, type ReplaySeat } from "./ReplayTable";

const STREET_LABEL: Record<Street, string> = { preflop: "Preflop", flop: "Flop", turn: "Turn", river: "River" };
const PLAY_MS = 900;

export type ReplayerPrefs = { inBb: boolean; reveal: boolean };

const cardsOf = (ns: number[]) => ns.map(cardFromPt4).filter((c): c is string => c !== null);

export const signed = (x: number, money: (x: number) => string) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${money(Math.abs(x))}`;
export const wonClass = (x: number) =>
  x > 0 ? "text-emerald-600 dark:text-emerald-400" : x < 0 ? "text-red-600 dark:text-red-400" : "text-muted";

/**
 * One hand, step by step: the table, the transport bar under it and the
 * written action beside it. Once the players are all-in their cards are turned
 * over, with each one's equity on the board so far. ← → step, Home End jump, space plays, C turns the
 * known cards over, P N go to the neighbour hands at the same table.
 */
export function Replayer({
  hand,
  active,
  prefs,
  onPrefs,
  onHand,
  actions,
}: {
  hand: Pt4Hand;
  /** Listens to the keyboard (the desktop window keeps hidden pages mounted). */
  active: boolean;
  prefs: ReplayerPrefs;
  onPrefs: (p: ReplayerPrefs) => void;
  onHand: (id: number) => void;
  /** Extra buttons at the end of the bar. */
  actions?: ReactNode;
}) {
  const { hh, error } = useMemo<{ hh: ParsedHand | null; error: string | null }>(() => {
    if (!hand.history) return { hh: null, error: "PokerTracker kept no hand history for this hand." };
    try {
      return { hh: parseHandHistory(hand.history), error: null };
    } catch (e) {
      return { hh: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [hand.history]);
  const replay = useMemo(() => (hh ? buildReplay(hh) : null), [hh]);
  const total = replay?.steps.length ?? 0;
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);

  const bb = hh?.bb || hand.bb;
  const currency = hh?.currency || "€";
  const { inBb, reveal } = prefs;
  const money = useCallback(
    (x: number) => {
      if (inBb && bb) return `${Math.round((x / bb) * 10) / 10} bb`;
      const s = Number.isInteger(x) ? String(x) : x.toFixed(2);
      return currency === "$" ? `$${s}` : `${s}${currency}`;
    },
    [inBb, bb, currency],
  );

  const go = useCallback(
    (n: number) => {
      setPlaying(false);
      setStep(Math.max(0, Math.min(total, n)));
    },
    [total],
  );
  const toggle = useCallback(() => {
    if (!playing && step >= total) setStep(0);
    setPlaying(!playing);
  }, [playing, step, total]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select")) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === "ArrowRight") go(step + 1);
      else if (key === "ArrowLeft") go(step - 1);
      else if (key === "Home") go(0);
      else if (key === "End") go(total);
      else if (key === " ") toggle();
      else if (key === "c") onPrefs({ inBb, reveal: !reveal });
      else if (key === "n" && hand.next) onHand(hand.next);
      else if (key === "p" && hand.prev) onHand(hand.prev);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, step, total, go, toggle, hand.next, hand.prev, onHand, onPrefs, inBb, reveal]);

  useEffect(() => {
    if (!playing || !active) return;
    const t = setTimeout(() => {
      setStep(Math.min(total, step + 1));
      if (step + 1 >= total) setPlaying(false);
    }, PLAY_MS);
    return () => clearTimeout(t);
  }, [playing, active, step, total]);

  const byName = useMemo(() => new Map(hand.players.map((p) => [p.name, p])), [hand.players]);
  const heroName =
    hh?.hero ??
    hh?.seats.find((s) => HERO_NAMES.includes(s.name.toLowerCase()))?.name ??
    hand.players.find((p) => HERO_NAMES.includes(p.name.toLowerCase()))?.name ??
    null;
  const hero = heroName ? byName.get(heroName) : undefined;
  const heroCards = hh?.heroCards.length ? hh.heroCards : cardsOf(hero?.cards ?? []);

  const state = replay ? (step === 0 ? replay.start : replay.steps[step - 1].state) : null;
  const atEnd = step === total;

  const allIn = useAllIn(replay, hand);
  const runout = allIn !== null && step >= allIn.step;
  const last = replay ? lastActions(replay, step) : null;
  const seats: ReplaySeat[] = fromHero(state?.seats ?? [], heroName).map((s) => {
    const p = byName.get(s.name);
    const isHero = s.name === heroName;
    const known = isHero && heroCards.length ? heroCards : (allIn?.cards.get(s.seat) ?? cardsOf(p?.cards ?? []));
    // PT4 knows the cards shown down: face up at the end, once all-in, or whenever asked for.
    const up = isHero || reveal || ((atEnd || runout) && !s.folded);
    const act = last?.get(s.seat);
    const kind = act ? decisionKind(act) : null;
    return {
      seat: s.seat,
      name: s.name,
      hero: isHero,
      position: p?.position ?? "",
      stack: s.stack,
      bet: s.bet,
      folded: s.folded,
      allIn: s.allIn,
      cards: s.shown ?? (up && known.length ? known : null),
      action: act && kind ? { label: actionLabel(act), color: colorForKind(kind) } : null,
      won: s.won,
      equity: runout && !state!.done ? (allIn.equity.get(state!.board.length)?.get(s.seat) ?? null) : null,
    };
  });

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-1.5">
        {heroCards.length > 0 && <InlineCards cards={heroCards} className="text-[17px]" />}
        {hero?.position && <span className="text-sm font-semibold">{hero.position}</span>}
        {hero && <span className={`text-[15px] font-semibold tabular-nums ${wonClass(hero.won)}`}>{signed(hero.won, money)}</span>}
        <span className="text-xs text-muted" title={`Table ${hand.table} · #${hand.handNo} · PT4 id ${hand.id}`}>
          {[hand.limit, hand.site, hand.played.replace("T", " ").slice(0, 16)].filter(Boolean).join(" · ")}
        </span>
        {hand.tags.map((t) => (
          <span key={t.id} className="rounded-full border border-line px-2 py-px text-[11px]">
            {t.name}
          </span>
        ))}
        <span className="ml-auto flex items-center gap-1">
          <BarButton onClick={() => onPrefs({ inBb, reveal: !reveal })} pressed={reveal} title="Turn every known card over (C)">
            <EyeIcon />
          </BarButton>
          <BarButton onClick={() => onPrefs({ inBb: !inBb, reveal })} title="Switch between bb and money">
            {inBb ? "bb" : currency}
          </BarButton>
          <span className="ml-1 text-[11px] text-muted">Table</span>
          <BarButton onClick={() => onHand(hand.prev)} disabled={!hand.prev} title="Previous hand at this table (P)">
            ‹
          </BarButton>
          <BarButton onClick={() => onHand(hand.next)} disabled={!hand.next} title="Next hand at this table (N)">
            ›
          </BarButton>
          {actions}
        </span>
      </header>

      {error && (
        <div className="overflow-y-auto p-4 text-sm">
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">This hand can&apos;t be replayed: {error}</p>
          {hand.history && <RawHistory text={hand.history} />}
        </div>
      )}

      {replay && state && hh && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          <div className="flex min-w-0 shrink-0 flex-col lg:min-h-0 lg:flex-1 lg:shrink">
            <div className="h-[118vw] max-h-[70dvh] p-2 lg:h-auto lg:max-h-none lg:min-h-0 lg:flex-1 lg:p-4">
              <ReplayTable
                seats={seats}
                button={hh.button}
                actor={state.actor}
                board={state.board}
                pot={state.done ? state.seats.reduce((t, s) => t + s.won, 0) : totalPot(state)}
                money={money}
                onPot={() => onPrefs({ inBb: !inBb, reveal })}
              />
            </div>
            <Transport replay={replay} step={step} playing={playing} go={go} toggle={toggle} money={money} />
          </div>
          <Log replay={replay} hh={hh} hand={hand} step={step} go={go} money={money} heroName={heroName} heroCards={heroCards} />
        </div>
      )}
    </div>
  );
}

/**
 * The all-in, if the hand comes to one: when, every card known, and the
 * equities by board length and seat. They are worked out as soon as the hand
 * opens, so they are there when the all-in is reached (preflop takes a
 * second or two); there are none when a player still in never showed.
 */
function useAllIn(replay: Replay | null, hand: Pt4Hand) {
  const spot = useMemo(() => {
    const at = replay && allInSpot(replay);
    if (!at) return null;
    const seats = replay.steps.at(-1)!.state.seats;
    const cards = new Map<number, string[]>();
    for (const s of seats) {
      const known = s.shown ?? cardsOf(hand.players.find((p) => p.name === s.name)?.cards ?? []);
      if (known.length === 2) cards.set(s.seat, known);
    }
    return { ...at, cards };
  }, [replay, hand.players]);
  const [equity, setEquity] = useState<Map<number, Map<number, number>>>(() => new Map());

  useEffect(() => {
    if (!spot || !spot.seats.every((s) => spot.cards.has(s))) return;
    let stop = false;
    const holes = new Map(spot.seats.map((s) => [s, spot.cards.get(s)!]));
    const dead = [...spot.cards].flatMap(([s, c]) => (holes.has(s) ? [] : c));
    const pause = () => new Promise<void>((resolve, reject) => setTimeout(() => (stop ? reject(new Error("stopped")) : resolve())));
    void (async () => {
      // The longest boards first: they take no time.
      for (const board of [...spot.boards].reverse()) {
        const eq = await equities(holes, board, dead, pause);
        if (stop) return;
        setEquity((cur) => new Map(cur).set(board.length, eq));
      }
    })().catch(() => {});
    return () => {
      stop = true;
    };
  }, [spot]);

  return spot && { ...spot, equity };
}

/* --------------------------------------------------------------- transport */

/** Every step as a tick in its action's colour, by street, over the buttons. */
function Transport({
  replay,
  step,
  playing,
  go,
  toggle,
  money,
}: {
  replay: Replay;
  step: number;
  playing: boolean;
  go: (n: number) => void;
  toggle: () => void;
  money: (x: number) => string;
}) {
  const total = replay.steps.length;
  return (
    <div className="shrink-0 px-4 pb-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-2.5">
        <div className="flex gap-2">
          {stepsByStreet(replay.steps).map((g) => (
            <div key={g.street} className="flex min-w-0 flex-col gap-1" style={{ flexGrow: g.items.length, flexBasis: 0 }}>
              <button
                type="button"
                onClick={() => go(g.street === "preflop" ? 0 : g.items[0].index + 1)}
                className="truncate text-left text-[11px] text-muted hover:text-foreground"
              >
                {STREET_LABEL[g.street]}
              </button>
              <div className="flex gap-[3px]">
                {g.items.map(({ index, step: s }) => {
                  const kind = decisionKind(s.action);
                  const done = index < step;
                  return (
                    <button
                      key={index}
                      type="button"
                      onClick={() => go(index + 1)}
                      title={s.text(money)}
                      aria-label={s.text(money)}
                      aria-current={index + 1 === step ? "step" : undefined}
                      className="group min-w-0 flex-1 py-1"
                    >
                      <span
                        className={`block h-1.5 rounded-full transition-opacity group-hover:opacity-100 ${done ? "" : "opacity-25"} ${
                          index + 1 === step ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : ""
                        }`}
                        style={{ background: kind ? colorForKind(kind) : "var(--muted)" }}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-center gap-1.5">
          <RoundButton onClick={() => go(0)} disabled={step === 0} label="Start (Home)">
            <path d="M6 5v10M15 5l-7 5 7 5z" />
          </RoundButton>
          <RoundButton onClick={() => go(step - 1)} disabled={step === 0} label="Back (←)">
            <path d="M13 5l-7 5 7 5z" />
          </RoundButton>
          <button
            type="button"
            onClick={toggle}
            aria-label={playing ? "Pause" : "Play"}
            title={`${playing ? "Pause" : "Play"} (space)`}
            className="mx-1 flex size-11 items-center justify-center rounded-full bg-accent text-white hover:brightness-110 dark:text-black"
          >
            <svg viewBox="0 0 20 20" className="size-5" fill="currentColor" aria-hidden>
              {playing ? <path d="M5.5 4h3v12h-3zM11.5 4h3v12h-3z" /> : <path d="M6.5 3.8v12.4L16 10z" />}
            </svg>
          </button>
          <RoundButton onClick={() => go(step + 1)} disabled={step === total} label="Forward (→)">
            <path d="M7 5l7 5-7 5z" />
          </RoundButton>
          <RoundButton onClick={() => go(total)} disabled={step === total} label="End (End)">
            <path d="M14 5v10M5 5l7 5-7 5z" />
          </RoundButton>
        </div>
      </div>
    </div>
  );
}

function RoundButton({ onClick, disabled, label, children }: { onClick: () => void; disabled: boolean; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="flex size-9 items-center justify-center rounded-full text-foreground hover:bg-line/60 disabled:opacity-30"
    >
      <svg viewBox="0 0 20 20" className="size-5" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
        {children}
      </svg>
    </button>
  );
}

function BarButton({
  onClick,
  disabled,
  pressed,
  title,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={title}
      title={title}
      className={`flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-sm disabled:opacity-30 ${
        pressed ? "bg-accent/15 text-accent" : "text-muted hover:bg-line/60 hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z" strokeLinejoin="round" />
      <circle cx="10" cy="10" r="2.4" />
    </svg>
  );
}

/* --------------------------------------------------------------------- log */

function Log({
  replay,
  hh,
  hand,
  step,
  go,
  money,
  heroName,
  heroCards,
}: {
  replay: Replay;
  hh: ParsedHand;
  hand: Pt4Hand;
  step: number;
  go: (n: number) => void;
  money: (x: number) => string;
  heroName: string | null;
  heroCards: string[];
}) {
  const [tab, setTab] = useState<"action" | "text">("action");
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Only on wide screens, where the log scrolls on its own.
    if (window.matchMedia("(min-width: 64rem)").matches) current.current?.scrollIntoView({ block: "nearest" });
  }, [step, tab]);
  const position = new Map(hand.players.map((p) => [p.name, p.position]));

  return (
    <aside className="flex shrink-0 flex-col border-t border-line bg-surface lg:min-h-0 lg:w-72 lg:border-l lg:border-t-0">
      <div role="tablist" className="flex shrink-0 gap-4 border-b border-line px-4">
        {(["action", "text"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={t === tab}
            onClick={() => setTab(t)}
            className={`py-2 text-xs ${t === tab ? "font-semibold shadow-[inset_0_-2px_0_var(--accent)]" : "text-muted hover:text-foreground"}`}
          >
            {t === "action" ? "Action" : "History"}
          </button>
        ))}
      </div>
      {tab === "text" ? (
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          <RawHistory text={hand.history} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 px-2 pb-3 lg:overflow-y-auto">
          {stepsByStreet(replay.steps).map((g) => {
            const dealt = g.items.find((x) => x.step.kind === "street");
            const start = dealt ? totalPot(dealt.step.state) : totalPot(replay.start);
            const board = dealt?.step.state.board ?? [];
            const at = dealt ? dealt.index + 1 : 0;
            return (
              <section key={g.street} className="mt-3">
                <button
                  ref={step === at ? current : undefined}
                  type="button"
                  onClick={() => go(at)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left ${step === at ? "bg-accent/15" : "hover:bg-inset"}`}
                >
                  <span className="text-xs font-semibold">{STREET_LABEL[g.street]}</span>
                  <InlineCards cards={g.street === "flop" ? board : board.slice(-1)} />
                  <span className="ml-auto text-[11px] tabular-nums text-muted">{money(start)}</span>
                </button>
                {g.items
                  .filter((x) => x.step.kind === "action")
                  .map(({ index, step: s }) => {
                    const a = s.action!;
                    const kind = decisionKind(a);
                    const share = betShare(replay, index);
                    const amount = a.kind === "raise" ? a.to : "amount" in a ? a.amount : null;
                    const on = index + 1 === step;
                    return (
                      <button
                        key={index}
                        ref={on ? current : undefined}
                        type="button"
                        onClick={() => go(index + 1)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-[3px] text-left text-xs ${on ? "bg-accent/15" : "hover:bg-inset"} ${
                          index + 1 > step ? "opacity-55" : ""
                        }`}
                      >
                        <span className="w-7 shrink-0 text-[11px] font-semibold text-muted">{position.get(a.name)}</span>
                        <span className={`min-w-0 flex-1 truncate ${a.name === heroName ? "font-semibold" : ""}`} title={a.name}>
                          {a.name === heroName ? "You" : a.name}
                        </span>
                        {kind && <span className="size-2 shrink-0 rounded-[2px]" style={{ background: colorForKind(kind) }} />}
                        <span className="shrink-0 tabular-nums">
                          {kind ? actionLabel(a) : "Uncalled"}
                          {amount !== null && ` ${money(amount)}`}
                          {share !== null && <span className="text-muted"> {Math.round(share * 100)}%</span>}
                        </span>
                      </button>
                    );
                  })}
              </section>
            );
          })}

          <section className="mt-3 border-t border-line px-2 pt-2.5">
            <button
              ref={step === replay.steps.length ? current : undefined}
              type="button"
              onClick={() => go(replay.steps.length)}
              className="mb-1 flex w-full items-center text-xs font-semibold"
            >
              Result
              {hh.totalPot !== null && (
                <span className="ml-auto text-[11px] font-normal tabular-nums text-muted">
                  pot {money(hh.totalPot)}
                  {hh.rake ? ` · rake ${money(hh.rake)}` : ""}
                </span>
              )}
            </button>
            {[...hand.players]
              .sort((a, b) => b.won - a.won)
              .map((p) => (
                <div key={p.id} className="flex h-6 items-center gap-2 text-xs">
                  <span className="w-7 shrink-0 text-[11px] font-semibold text-muted">{p.position}</span>
                  <span className={`min-w-0 flex-1 truncate ${p.name === heroName ? "font-semibold" : ""}`} title={p.name}>
                    {p.name === heroName ? "You" : p.name}
                  </span>
                  <InlineCards cards={p.name === heroName ? heroCards : cardsOf(p.cards)} />
                  <span className={`w-16 shrink-0 text-right tabular-nums ${wonClass(p.won)}`}>{signed(p.won, money)}</span>
                </div>
              ))}
          </section>
        </div>
      )}
    </aside>
  );
}

function RawHistory({ text }: { text: string }) {
  return <pre className="mt-3 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted select-text">{text}</pre>;
}
