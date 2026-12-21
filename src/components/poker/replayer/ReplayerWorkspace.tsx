"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pt4 } from "@/lib/hud/client";
import type { Pt4Hand, Pt4HandSummary } from "@/lib/hud/types";
import { handRef, MAX_HANDS, parseHandIds } from "@/lib/replayer/ids";
import { cardFromPt4 } from "@/lib/replayer/pt4";
import { DesktopAppError } from "@/lib/solver/desktopApp";
import { InlineCards } from "./ReplayCard";
import { Replayer, signed, wonClass, type ReplayerPrefs } from "./Replayer";

const LIST_KEY = "aderugy.replayer.list";
const PREFS_KEY = "aderugy.replayer.prefs";

type Saved = { refs: string[]; current: string | null };
type Loaded = { ref: string; hand: Pt4Hand } | { ref: string; error: string };

function read<T>(key: string, ok: (x: unknown) => x is T, fallback: T): T {
  try {
    const x: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return ok(x) ? x : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, x: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(x));
  } catch {
    // storage full or off: just not remembered
  }
}
const isSaved = (x: unknown): x is Saved =>
  typeof x === "object" && x !== null && Array.isArray((x as Saved).refs) && (x as Saved).refs.every((r) => typeof r === "string");
const isPrefs = (x: unknown): x is ReplayerPrefs =>
  typeof x === "object" && x !== null && typeof (x as ReplayerPrefs).inBb === "boolean" && typeof (x as ReplayerPrefs).reveal === "boolean";

const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])].slice(-MAX_HANDS);

/** Hands someone asked to open; `n` tells one request from the next. */
export type ReplayRequest = { refs: string[]; n: number };

/** One hand joins the list; several are a list of their own and replace it. */
const withRequest = (cur: Saved, refs: string[]): Saved =>
  refs.length === 0 ? cur : { refs: refs.length > 1 ? refs : merge(cur.refs, refs), current: refs[0] };

/**
 * The replayer: a list of hands (pasted ids, kept between visits) and the
 * hand picked in it. ↑ ↓ go through the list; the rest of the keys are the
 * replayer's. Hands come from aderugy-desktop on this computer.
 */
export function ReplayerWorkspace({
  active = true,
  request = null,
  onCurrent,
  openInApp = false,
}: {
  active?: boolean;
  request?: ReplayRequest | null;
  /** The hand on screen changed (the site keeps it in the address). */
  onCurrent?: (ref: string | null) => void;
  /** Offer to open the hand in the desktop app (on the site). */
  openInApp?: boolean;
}) {
  const [{ refs, current }, setList] = useState<Saved>(() => {
    const saved = read(LIST_KEY, isSaved, { refs: [], current: null });
    return request ? withRequest(saved, request.refs) : saved;
  });
  const [seen, setSeen] = useState(request?.n);
  if (request && request.n !== seen) {
    setSeen(request.n);
    setList((cur) => withRequest(cur, request.refs));
  }
  const [prefs, setPrefs] = useState<ReplayerPrefs>(() => read(PREFS_KEY, isPrefs, { inBb: true, reveal: false }));
  const [appError, setAppError] = useState<string | null>(null);

  useEffect(() => write(LIST_KEY, { refs, current }), [refs, current]);
  useEffect(() => write(PREFS_KEY, prefs), [prefs]);
  useEffect(() => {
    onCurrent?.(current);
  }, [current, onCurrent]);

  const pick = useCallback((ref: string) => setList((cur) => ({ ...cur, current: ref })), []);
  const add = (more: string[]) => setList((cur) => ({ refs: merge(cur.refs, more), current: more[0] ?? cur.current }));
  const remove = (ref: string) =>
    setList((cur) => {
      const i = cur.refs.indexOf(ref);
      const rest = cur.refs.filter((r) => r !== ref);
      return { refs: rest, current: cur.current === ref ? (rest[Math.min(i, rest.length - 1)] ?? null) : cur.current };
    });

  const at = current ? refs.indexOf(current) : -1;
  const move = useCallback(
    (by: number) => {
      // From a hand outside the list (a neighbour at the table), start at its top.
      const next = refs[at < 0 ? 0 : at + by];
      if (next) pick(next);
    },
    [refs, at, pick],
  );
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select")) return;
      move(e.key === "ArrowDown" ? 1 : -1);
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, move]);

  const { summaries, listError, retry } = useSummaries(refs, active);
  const { loaded, loading } = useHand(current, refs[at + 1] ?? null, active);
  const openHand = useCallback((id: number) => pick(String(id)), [pick]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      <HandList
        refs={refs}
        current={current}
        summaries={summaries}
        error={listError}
        onRetry={retry}
        onPick={pick}
        onAdd={add}
        onRemove={remove}
        onClear={() => setList((cur) => ({ refs: [], current: cur.current }))}
      />
      <main className={`min-w-0 transition-opacity lg:min-h-0 lg:flex-1 ${loading && loaded ? "opacity-60" : ""}`}>
        {loaded && "hand" in loaded ? (
          <Replayer
            key={loaded.hand.id}
            hand={loaded.hand}
            active={active}
            prefs={prefs}
            onPrefs={setPrefs}
            onHand={openHand}
            actions={
              openInApp && (
                <button
                  type="button"
                  title={appError ?? "Open this hand in aderugy-desktop"}
                  onClick={() =>
                    pt4
                      .openInApp([String(loaded.hand.id)])
                      .then(() => setAppError(null))
                      .catch((e) => setAppError(e instanceof DesktopAppError && e.code.startsWith("http_") ? "Update aderugy-desktop to open hands in it" : String(e.message ?? e)))
                  }
                  className={`ml-1 h-7 rounded-md border px-2 text-xs ${appError ? "border-red-500/50 text-red-500" : "border-line hover:bg-line/60"}`}
                >
                  {appError ? "Couldn’t open" : "Open in app"}
                </button>
              )
            }
          />
        ) : loaded && "error" in loaded ? (
          <Message>{loaded.error}</Message>
        ) : loading ? (
          <Message>Loading…</Message>
        ) : (
          <Message>Paste hand ids to replay them.</Message>
        )}
      </main>
    </div>
  );
}

function Message({ children }: { children: string }) {
  return <p className="flex h-full min-h-40 items-center justify-center px-6 text-center text-sm text-muted">{children}</p>;
}

/** The list's lines, asked for once per hand. */
function useSummaries(refs: string[], active: boolean) {
  const [summaries, setSummaries] = useState<Map<string, Pt4HandSummary | null>>(() => new Map());
  const [listError, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const missing = useMemo(() => refs.filter((r) => !summaries.has(r)), [refs, summaries]);
  useEffect(() => {
    if (!active || missing.length === 0) return;
    const ctl = new AbortController();
    pt4
      .handList(missing, ctl.signal)
      .then((hands) => {
        setError(null);
        setSummaries((cur) => {
          const next = new Map(cur);
          for (const r of missing) next.set(r, null); // PT4 doesn't have it
          for (const h of hands) next.set(h.ref, h);
          return next;
        });
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof DesktopAppError && e.code === "http_404" ? "Update aderugy-desktop to see the list's details." : String(e.message ?? e));
      });
    return () => ctl.abort();
  }, [missing, active, tries]);
  const retry = useCallback(() => {
    // Also asks again for hands PT4 hadn't imported yet.
    setSummaries((cur) => new Map([...cur].filter(([, h]) => h)));
    setTries((n) => n + 1);
  }, []);
  return { summaries, listError, retry };
}

/** The hand on screen, and the next one of the list ahead of time. The last hand stays until the new one is there. */
function useHand(ref: string | null, next: string | null, active: boolean) {
  const cache = useRef(new Map<string, Pt4Hand>());
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!ref || !active) return;
    const ctl = new AbortController();
    const get = async (r: string) => {
      const known = cache.current.get(r);
      if (known) return known;
      const hand = await pt4.hand(handRef(r), ctl.signal);
      if (cache.current.size > 200) cache.current.clear();
      cache.current.set(r, hand);
      return hand;
    };
    get(ref)
      .then((hand) => {
        if (ctl.signal.aborted) return;
        setLoaded({ ref, hand });
        if (next) get(next).catch(() => {});
      })
      .catch((e) => {
        if (ctl.signal.aborted) return;
        setLoaded({ ref, error: e instanceof DesktopAppError && e.code === "not_found" ? `Hand ${ref} isn’t in PokerTracker.` : String(e.message ?? e) });
      });
    return () => ctl.abort();
  }, [ref, next, active]);
  if (!ref) return { loaded: null, loading: false };
  return { loaded, loading: loaded?.ref !== ref };
}

/* -------------------------------------------------------------------- list */

function HandList({
  refs,
  current,
  summaries,
  error,
  onRetry,
  onPick,
  onAdd,
  onRemove,
  onClear,
}: {
  refs: string[];
  current: string | null;
  summaries: Map<string, Pt4HandSummary | null>;
  error: string | null;
  onRetry: () => void;
  onPick: (ref: string) => void;
  onAdd: (refs: string[]) => void;
  onRemove: (ref: string) => void;
  onClear: () => void;
}) {
  const [text, setText] = useState("");
  const [none, setNone] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const submit = (t: string) => {
    const ids = parseHandIds(t);
    setNone(ids.length === 0 && t.trim() !== "");
    if (ids.length === 0) return;
    onAdd(ids);
    setText("");
    box.current?.blur(); // the arrows go to the replayer
  };

  const found = refs.map((r) => summaries.get(r)).filter((h): h is Pt4HandSummary => Boolean(h));
  const net = found.reduce((t, h) => t + (h.bb > 0 ? h.won / h.bb : 0), 0);
  const lost = refs.some((r) => summaries.get(r) === null);
  const bb = (x: number) => `${Math.round(x * 10) / 10}`;

  return (
    <aside className="flex shrink-0 flex-col border-b border-line bg-surface lg:min-h-0 lg:w-64 lg:border-b-0 lg:border-r">
      <form
        className="shrink-0 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <textarea
          ref={box}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setNone(false);
          }}
          onPaste={(e) => {
            // A paste into the empty box opens straight away.
            const t = e.clipboardData.getData("text");
            if (text.trim() || parseHandIds(t).length === 0) return;
            e.preventDefault();
            submit(t);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey) return;
            e.preventDefault();
            submit(text);
          }}
          rows={2}
          spellCheck={false}
          placeholder="Paste hand ids"
          aria-label="Hand ids"
          title="PT4 ids, Winamax or Betclic hand numbers, or replayer links, separated by anything"
          className={`block w-full resize-none rounded-lg border bg-background px-2.5 py-2 font-mono text-xs outline-none placeholder:font-sans ${
            none ? "border-red-500/60" : "border-line focus:border-accent"
          }`}
        />
        {none && <p className="mt-1 text-[11px] text-red-500">No hand id in there.</p>}
      </form>

      {refs.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 pb-2 text-[11px] text-muted">
          <span className="tabular-nums">
            {refs.length} {refs.length === 1 ? "hand" : "hands"}
          </span>
          {found.length > 1 && <span className={`font-semibold tabular-nums ${wonClass(net)}`}>{signed(net, bb)} bb</span>}
          <span className="ml-auto flex gap-2">
            {(lost || error) && (
              <button type="button" onClick={onRetry} className="hover:text-foreground" title="Ask PokerTracker again">
                Retry
              </button>
            )}
            <button type="button" onClick={onClear} className="hover:text-foreground">
              Clear
            </button>
          </span>
        </div>
      )}
      {error && <p className="px-3 py-2 text-[11px] text-red-500">{error}</p>}

      <ul className="max-h-48 overflow-y-auto p-1.5 lg:max-h-none lg:min-h-0 lg:flex-1">
        {refs.map((r) => {
          const h = summaries.get(r);
          const on = r === current;
          return (
            <li key={r} ref={on ? row : undefined} className="group relative">
              <button
                type="button"
                onClick={() => onPick(r)}
                aria-current={on ? "true" : undefined}
                className={`flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left ${on ? "bg-accent/12 shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-inset"}`}
              >
                {h ? (
                  <>
                    <span className="flex w-full items-center gap-2 text-xs">
                      <InlineCards cards={cards(h.cards)} />
                      <span className="font-semibold">{h.position}</span>
                      <span className={`ml-auto font-semibold tabular-nums ${wonClass(h.won)}`}>{h.bb > 0 ? signed(h.won / h.bb, bb) : ""}</span>
                    </span>
                    <span className="flex w-full items-center gap-2 text-[11px] text-muted">
                      <InlineCards cards={cards(h.board)} className="text-[12px]" />
                      <span className="ml-auto truncate tabular-nums" title={`${h.limit} · #${h.handNo}`}>
                        {h.limit} · {h.played.slice(8, 10)}/{h.played.slice(5, 7)} {h.played.slice(11, 16)}
                      </span>
                    </span>
                  </>
                ) : (
                  <span className="flex w-full items-center gap-2 text-xs text-muted">
                    <span className="truncate font-mono">{r}</span>
                    {h === null && <span className="ml-auto shrink-0 text-red-500">not in PT4</span>}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => onRemove(r)}
                aria-label={`Remove hand ${r} from the list`}
                title="Remove from the list"
                className="invisible absolute right-1 top-1 flex size-5 items-center justify-center rounded bg-surface text-[10px] text-muted shadow hover:text-foreground group-hover:visible"
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

const cards = (ns: number[]) => ns.map(cardFromPt4).filter((c): c is string => c !== null);
