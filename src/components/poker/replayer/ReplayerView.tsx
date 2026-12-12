"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FeltCenter, LiveTable, type SeatView } from "@/components/poker/live/LiveTable";
import { pt4 } from "@/lib/hud/client";
import type { Pt4Hand } from "@/lib/hud/types";
import { parseHandHistory, type ParsedHand, type Street } from "@/lib/replayer/parse";
import { cardFromPt4, HERO_NAMES } from "@/lib/replayer/pt4";
import { buildReplay, stepsByStreet, type TableState } from "@/lib/replayer/replay";
import { DesktopAppError } from "@/lib/solver/desktopApp";

const STREET_LABEL: Record<Street, string> = { preflop: "Preflop", flop: "Flop", turn: "Turn", river: "River" };

type Load = { state: "loading" } | { state: "error"; code: string; message: string } | { state: "ok"; hand: Pt4Hand };

/**
 * A hand from the local PokerTracker 4 database (through aderugy-desktop),
 * replayed step by step: ← / → move, Home / End jump, space plays.
 */
export function ReplayerView({ handRef }: { handRef: { id: number } | { no: string } }) {
  const key = "id" in handRef ? `id:${handRef.id}` : `no:${handRef.no}`;
  // A new hand starts over from "loading".
  return <HandLoader key={key} handRef={handRef} />;
}

function HandLoader({ handRef }: { handRef: { id: number } | { no: string } }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });

  useEffect(() => {
    const ctl = new AbortController();
    pt4
      .hand(handRef, ctl.signal)
      .then((hand) => setLoad({ state: "ok", hand }))
      .catch((e) => {
        if (ctl.signal.aborted) return;
        setLoad(
          e instanceof DesktopAppError
            ? { state: "error", code: e.code, message: e.message }
            : { state: "error", code: "error", message: String(e) },
        );
      });
    return () => ctl.abort();
    // Mounted once per hand (keyed by the parent).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (load.state === "loading") return <p className="p-5 text-sm text-muted">Loading the hand from PokerTracker…</p>;
  if (load.state === "error") {
    return (
      <main className="mx-auto max-w-lg px-5 py-12 text-sm">
        <p className="font-medium">{load.code === "not_found" ? "No such hand in PokerTracker." : "Couldn't load the hand."}</p>
        <p className="mt-1 text-muted">{load.message}</p>
        <HandSearch className="mt-6" />
      </main>
    );
  }
  return <Replayer key={load.hand.id} hand={load.hand} />;
}

function Replayer({ hand }: { hand: Pt4Hand }) {
  const router = useRouter();
  const parsed = useMemo<{ hh: ParsedHand | null; error: string | null }>(() => {
    if (!hand.history) return { hh: null, error: "PokerTracker kept no hand history for this hand." };
    try {
      return { hh: parseHandHistory(hand.history), error: null };
    } catch (e) {
      return { hh: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [hand.history]);
  const hh = parsed.hh;
  const replay = useMemo(() => (hh ? buildReplay(hh) : null), [hh]);
  const total = replay?.steps.length ?? 0;
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [inBb, setInBb] = useState(true);

  const bb = hh?.bb || hand.bb;
  const cur = hh?.currency ?? "€";
  const money = useCallback(
    (x: number) => {
      if (inBb && bb) {
        const v = Math.round((x / bb) * 10) / 10;
        return `${v} bb`;
      }
      const s = Number.isInteger(x) ? String(x) : x.toFixed(2);
      return cur === "$" ? `$${s}` : `${s}${cur}`;
    },
    [inBb, bb, cur],
  );

  const go = useCallback((n: number) => setStep(Math.max(0, Math.min(total, n))), [total]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight") go(step + 1);
      else if (e.key === "ArrowLeft") go(step - 1);
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(total);
      else if (e.key === " ") setPlaying((p) => !p);
      else if (e.key === "n" && hand.next) router.push(`/poker/replayer/${hand.next}`);
      else if (e.key === "p" && hand.prev) router.push(`/poker/replayer/${hand.prev}`);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, total, go, hand.next, hand.prev, router]);

  useEffect(() => {
    if (!playing || step >= total) return;
    const t = setTimeout(() => {
      setStep((s) => s + 1);
      if (step + 1 >= total) setPlaying(false);
    }, 900);
    return () => clearTimeout(t);
  }, [playing, step, total]);

  const byName = useMemo(() => new Map(hand.players.map((p) => [p.name, p])), [hand.players]);
  const heroName = hh?.hero ?? hh?.seats.find((s) => HERO_NAMES.includes(s.name.toLowerCase()))?.name ?? null;
  const heroRow = heroName ? byName.get(heroName) : hand.players.find((p) => HERO_NAMES.includes(p.name.toLowerCase()));

  const state: TableState | null = replay ? (step === 0 ? replay.start : replay.steps[step - 1].state) : null;
  const last = replay && step > 0 ? replay.steps[step - 1] : null;
  const atEnd = step === total;

  const views: SeatView[] = (state?.seats ?? []).map((s) => {
    const p = byName.get(s.name);
    const pt4Cards = p?.cards.map(cardFromPt4).filter((c): c is string => Boolean(c)) ?? [];
    const isHero = s.name === heroName;
    // PT4 knows the cards shown at the showdown; they're turned over at the end.
    const known = s.shown ?? (atEnd && !s.folded && pt4Cards.length === 2 ? pt4Cards : null);
    const cards = isHero ? (s.shown ?? (pt4Cards.length === 2 ? pt4Cards : null)) : known;
    const acted = last?.kind === "action" && last.state.actor === s.seat;
    return {
      seat: s.seat,
      kind: isHero ? "hero" : "player",
      name: s.name,
      position: p?.position || undefined,
      bet: s.bet,
      out: s.folded,
      cards: cards ? cards.join("") : null,
      hidden: !cards && !s.folded,
      sub: acted
        ? last!.text(money)
        : s.won > 0
          ? `wins ${money(s.won)}`
          : s.allIn
            ? "all-in"
            : money(s.stack),
    };
  });

  const potShown = state ? state.pot + state.seats.reduce((t, s) => t + s.bet, 0) : 0;
  const note = !state
    ? null
    : state.done
      ? "Hand over"
      : last?.kind === "showdown"
        ? "Showdown"
        : STREET_LABEL[state.street];
  const heroWon = heroRow ? heroRow.won : null;

  return (
    <main className="mx-auto h-full w-full max-w-5xl overflow-y-auto px-3 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>
          {hand.site} · {hand.limit} · {hand.table}
        </span>
        <span>{hand.played.replace("T", " ")}</span>
        <span className="font-mono">#{hand.handNo}</span>
        <span className="ml-auto flex gap-3">
          {hand.prev ? (
            <Link href={`/poker/replayer/${hand.prev}`} title="Previous hand at this table (p)">
              ‹ Previous
            </Link>
          ) : (
            <span className="opacity-30">‹ Previous</span>
          )}
          {hand.next ? (
            <Link href={`/poker/replayer/${hand.next}`} title="Next hand at this table (n)">
              Next ›
            </Link>
          ) : (
            <span className="opacity-30">Next ›</span>
          )}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold tracking-tight">Hand {hand.id}</h1>
        {hand.tags.map((t) => (
          <span key={t.id} className="rounded-full border border-line px-2 py-0.5 text-[11px]">
            {t.name}
          </span>
        ))}
        {heroWon !== null && (
          <span className={`ml-auto text-base font-semibold tabular-nums ${heroWon > 0 ? "text-emerald-600 dark:text-emerald-400" : heroWon < 0 ? "text-red-600 dark:text-red-400" : ""}`}>
            {heroWon > 0 ? "+" : heroWon < 0 ? "−" : ""}
            {money(Math.abs(heroWon))}
          </span>
        )}
      </div>

      {parsed.error && (
        <p className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          This hand can&apos;t be replayed: {parsed.error}
        </p>
      )}

      {replay && state && hh && (
        <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div>
            <LiveTable
              size={Math.max(hh.maxSeats, ...hh.seats.map((s) => s.seat))}
              seats={views}
              button={hh.button}
              money={money}
              toAct={state.actor}
              center={
                <FeltCenter
                  board={state.board}
                  pot={potShown}
                  money={money}
                  onPot={() => setInBb((x) => !x)}
                  note={note}
                />
              }
            />
            <div className="mt-2 flex items-center gap-2">
              <button type="button" onClick={() => go(0)} className="h-10 w-10 rounded-lg border border-line" aria-label="Start" title="Start (Home)">
                ⏮
              </button>
              <button type="button" onClick={() => go(step - 1)} className="h-10 flex-1 rounded-lg border border-line" aria-label="Back" title="Back (←)">
                ◀
              </button>
              <button
                type="button"
                onClick={() => {
                  if (step >= total) setStep(0);
                  setPlaying((p) => !p);
                }}
                className="h-10 w-14 rounded-lg border border-line"
                aria-label={playing ? "Pause" : "Play"}
                title="Play / pause (space)"
              >
                {playing ? "⏸" : "⏵"}
              </button>
              <span className="w-14 text-center text-xs tabular-nums text-muted">
                {step}/{total}
              </span>
              <button type="button" onClick={() => go(step + 1)} className="h-10 flex-1 rounded-lg border border-line" aria-label="Forward" title="Forward (→)">
                ▶
              </button>
              <button type="button" onClick={() => go(total)} className="h-10 w-10 rounded-lg border border-line" aria-label="End" title="End (End)">
                ⏭
              </button>
            </div>
            <p className="mt-1 text-center text-[11px] text-muted">Tap the pot to switch between bb and {cur || "money"}.</p>
          </div>

          <section className="rounded-lg border border-line bg-surface p-3 text-sm">
            <button
              type="button"
              onClick={() => go(0)}
              className={`mb-1 block w-full rounded px-1.5 py-0.5 text-left text-xs ${step === 0 ? "bg-accent/15 font-medium" : "text-muted hover:bg-inset"}`}
            >
              Blinds: {hh.stakes}
            </button>
            {stepsByStreet(replay.steps).map((g) => (
              <div key={g.street} className="mt-1">
                <h3 className="text-[11px] font-semibold tracking-wide text-muted uppercase">{STREET_LABEL[g.street]}</h3>
                <ol>
                  {g.items.map(({ index, step: st }) => {
                    const actorName =
                      st.kind === "action" || st.kind === "collect" ? st.state.seats.find((x) => x.seat === st.state.actor)?.name : null;
                    const pos = actorName ? byName.get(actorName)?.position : null;
                    const text = st.text(money);
                    return (
                      <li key={index}>
                        <button
                          type="button"
                          onClick={() => go(index + 1)}
                          className={[
                            "block w-full rounded px-1.5 py-0.5 text-left text-xs",
                            index + 1 === step ? "bg-accent/15 font-medium" : index + 1 > step ? "text-muted" : "",
                            "hover:bg-inset",
                          ].join(" ")}
                        >
                          {st.kind === "action" && actorName ? (
                            <>
                              <span className={actorName === heroName ? "font-semibold" : ""}>
                                {pos ? `${pos} ` : ""}
                                {actorName === heroName ? "You" : actorName}
                              </span>{" "}
                              {text}
                            </>
                          ) : (
                            text
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
            {(hh.totalPot !== null || hh.rake !== null) && (
              <p className="mt-2 border-t border-line pt-2 text-xs text-muted">
                {hh.totalPot !== null && `Total pot ${money(hh.totalPot)}`}
                {hh.rake ? ` · rake ${money(hh.rake)}` : ""}
              </p>
            )}
          </section>
        </div>
      )}

      <section className="mt-4 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">Position</th>
              <th className="py-1 pr-3 font-medium">Player</th>
              <th className="py-1 pr-3 font-medium">Cards</th>
              <th className="py-1 text-right font-medium">Result</th>
            </tr>
          </thead>
          <tbody>
            {[...hand.players]
              .sort((a, b) => b.won - a.won)
              .map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td className="py-1 pr-3">{p.position}</td>
                  <td className={`py-1 pr-3 ${p.name === heroName ? "font-semibold" : ""}`}>{p.name}</td>
                  <td className="py-1 pr-3 font-mono">{p.cards.map(cardFromPt4).join(" ")}</td>
                  <td className="py-1 text-right tabular-nums">
                    {p.won > 0 ? "+" : p.won < 0 ? "−" : ""}
                    {money(Math.abs(p.won))}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>

      {hand.history && (
        <details className="mt-4">
          <summary className="cursor-pointer text-xs text-muted">Hand history</summary>
          <pre className="mt-2 overflow-x-auto rounded-md border border-line bg-inset p-3 text-[11px] leading-relaxed">{hand.history}</pre>
        </details>
      )}
    </main>
  );
}

/** Open a hand by PT4 id or by the room's hand number. */
export function HandSearch({ className = "" }: { className?: string }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  return (
    <form
      className={`flex gap-2 ${className}`}
      onSubmit={(e) => {
        e.preventDefault();
        const v = value.trim().replace(/^#/, "");
        if (v) router.push(`/poker/replayer/${encodeURIComponent(v)}`);
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="PT4 hand id or the room’s hand number"
        className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm"
      />
      <button type="submit" className="rounded-lg border border-line px-4 py-2 text-sm font-medium">
        Open
      </button>
    </form>
  );
}
