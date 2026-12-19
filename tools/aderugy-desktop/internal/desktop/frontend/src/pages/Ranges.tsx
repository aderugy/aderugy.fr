import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { GRID_HANDS } from "@/lib/solver/cards";
import { api, load, SignedOutError, store } from "../api";
import {
  buildBook,
  handCount,
  heroOpened,
  rangeCombos,
  withFold,
  type ChartWithFold,
  type RangeAction,
  type RangeBook,
  type RangeChart,
} from "../ranges";
import { copyText, entriesFromHands, toFlopzilla, toPio } from "../rangeFormat";

const PICK_KEY = "aderugy-desktop.ranges.pick";
const NONE = "—";

type Pick = { collection: string; hero: string; villain: string; situation: string };

const LABELS: Record<string, string> = { raise: "Raise", call: "Call", fold: "Fold" };
const label = (name: string) => LABELS[name] ?? name;
/** The range he arrives with, by the action that built it: "open", "3bet"… */
const rangeName = (action: string) => (action === "raise" ? "open" : action);

/**
 * Preflop charts from the user's ranges on aderugy.fr. On the left: the set,
 * hero's position, villain's (None for an open), then the situations there
 * are for that pair. In the middle the grid, every action's frequency per
 * hand; on the right what he arrives with and each action's share of it.
 * Fold is computed: the range he arrived with minus what continues (ranges.ts,
 * withFold); hands outside that range stay blank.
 */
export function RangesPage({ active, onSignIn }: { active: boolean; onSignIn: () => void }) {
  const [book, setBook] = useState<RangeBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pick, setPick] = useState<Pick>(() =>
    load(PICK_KEY, { collection: "", hero: "BTN", villain: NONE, situation: "" }),
  );
  const [hover, setHover] = useState<string | null>(null);

  const fetchRanges = useCallback(async () => {
    setLoading(true);
    try {
      setBook(buildBook(await api.ranges()));
      setSignedOut(false);
      setError(null);
    } catch (e) {
      if (e instanceof SignedOutError) setSignedOut(true);
      else setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Loaded when the page is first shown, and again after signing in.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!active || (loaded && !signedOut)) return;
    setLoaded(true);
    fetchRanges();
  }, [active, loaded, signedOut, fetchRanges]);

  const choose = (p: Partial<Pick>) =>
    setPick((cur) => {
      const next = { ...cur, ...p };
      store(PICK_KEY, next);
      return next;
    });

  const collection = book?.collections.includes(pick.collection) ? pick.collection : (book?.collections[0] ?? "");
  const inCollection = useMemo(() => book?.charts.filter((c) => c.collection === collection) ?? [], [book, collection]);

  const heroes = useMemo(() => new Set(inCollection.map((c) => c.hero)), [inCollection]);
  const positions = book?.positions ?? [];
  // A saved pick can point at a position that no longer has ranges (a renamed
  // range): fall back to the first hero, then to the first villain he has.
  const hero = heroes.has(pick.hero) ? pick.hero : (positions.find((p) => heroes.has(p)) ?? pick.hero);

  const villains = useMemo(() => {
    const vs = new Set(inCollection.filter((c) => c.hero === hero).map((c) => c.villain ?? NONE));
    return [NONE, ...(book?.positions ?? [])].filter((p) => vs.has(p));
  }, [book, inCollection, hero]);
  const villain = villains.includes(pick.villain) ? pick.villain : (villains[0] ?? pick.villain);

  const charts = useMemo(
    () => inCollection.filter((c) => c.hero === hero && (c.villain ?? NONE) === villain),
    [inCollection, hero, villain],
  );
  const chart: RangeChart | undefined = charts.find((c) => c.situation === pick.situation) ?? charts[0];
  const shown = useMemo(() => (book && chart ? withFold(book, chart) : null), [book, chart]);

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-66 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line bg-surface p-3.5">
        {book && book.collections.length > 1 ? (
          <label className="flex flex-col gap-1.5">
            <Label>Range set</Label>
            <select
              value={collection}
              onChange={(e) => choose({ collection: e.target.value })}
              className="h-8 rounded-md border border-line bg-background px-2 text-sm"
            >
              {book.collections.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Label>Range set</Label>
            <span className="text-sm">{collection || "—"}</span>
          </div>
        )}

        {signedOut ? (
          <div className="rounded-lg border border-line bg-background p-3 text-sm">
            <p>Your ranges are on aderugy.fr, visible to you only. Sign in to see them here.</p>
            <button
              type="button"
              onClick={onSignIn}
              className="mt-3 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white"
            >
              Sign in in Settings
            </button>
          </div>
        ) : loading && !book ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : !book || book.charts.length === 0 ? (
          <p className="text-sm text-muted">No ranges on your aderugy.fr account yet.</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <Label>Hero</Label>
              <Segments>
                {positions
                  .filter((p) => heroes.has(p))
                  .map((p) => (
                    <Segment
                      key={p}
                      active={hero === p}
                      title="Shift-click: his open range (villain None)"
                      onClick={(e) => choose(e.shiftKey ? { hero: p, villain: NONE } : { hero: p })}
                    >
                      {p}
                    </Segment>
                  ))}
              </Segments>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Villain</Label>
              <Segments>
                {[NONE, ...positions]
                  .filter((p) => p !== hero)
                  .map((p) => (
                    <Segment
                      key={p}
                      active={villain === p}
                      disabled={!villains.includes(p)}
                      onClick={() => choose({ villain: p })}
                    >
                      {p === NONE ? "None" : p}
                    </Segment>
                  ))}
              </Segments>
            </div>
            {charts.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Label>Situation</Label>
                <div className="flex flex-col gap-0.5">
                  {charts.map((c) => {
                    const on = chart?.situation === c.situation;
                    const from = withFold(book, c).from;
                    return (
                      <button
                        key={c.situation}
                        type="button"
                        aria-pressed={on}
                        onClick={() => choose({ situation: c.situation })}
                        className={[
                          "flex h-8 items-center justify-between gap-2 rounded-md px-2.5 text-left text-[13px]",
                          on ? "bg-accent/10 font-semibold" : "hover:bg-inset",
                        ].join(" ")}
                      >
                        <span className="truncate">{c.situation}</span>
                        {from && (
                          <span className={["shrink-0 text-xs font-normal", on ? "text-accent" : "text-muted"].join(" ")}>
                            from {rangeName(from.action)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        <div className="mt-auto flex items-center justify-between gap-2 pt-2 text-[11px] text-muted">
          <span>From aderugy.fr</span>
          <button
            type="button"
            onClick={fetchRanges}
            title="Read the ranges from aderugy.fr again"
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-foreground hover:bg-inset"
          >
            Reload
          </button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 gap-5 overflow-hidden px-5 py-4">
        {error && <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">{error}</p>}
        {chart && shown && !signedOut ? (
          <>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <h1 className="text-[15px] font-semibold tracking-tight">
                  {chart.hero}
                  {chart.villain ? ` vs ${chart.villain}` : ""} · {chart.situation}
                </h1>
                <span className="text-xs text-muted">{story(chart)}</span>
              </div>
              <Grid actions={shown.actions} hover={hover} onHover={setHover} />
            </div>
            <div className="flex w-72 shrink-0 flex-col gap-3 overflow-y-auto pt-8">
              <Arriving shown={shown} hero={chart.hero} />
              {hover && <Hovered hand={hover} actions={shown.actions} arriving={shown.arriving} />}
            </div>
          </>
        ) : (
          !signedOut &&
          book &&
          book.charts.length > 0 && (
            <p className="text-sm text-muted">
              No range for {hero}
              {villain !== NONE ? ` vs ${villain}` : " (open)"}.
            </p>
          )
        )}
      </main>
    </div>
  );
}

/** Who did what before this decision, heads-up. */
function story(c: RangeChart): string {
  const h = c.hero;
  const v = c.villain ?? "";
  switch (c.order) {
    case 0:
      return `${h} first in`;
    case 1:
      return `${v} opened`;
    case 2:
      return `${h} opened, ${v} 3-bet`;
    case 3:
      return `${v} opened, ${h} 3-bet, ${v} 4-bet`;
    case 4:
      return heroOpened(c)
        ? `${h} opened, ${v} 3-bet, ${h} 4-bet, ${v} all-in`
        : `${v} opened, ${h} 3-bet, ${v} 4-bet, ${h} 5-bet, ${v} all-in`;
    default:
      return "";
  }
}

function Label({ children }: { children: ReactNode }) {
  return <span className="text-[11px] uppercase tracking-wide text-muted">{children}</span>;
}

function Segments({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(2.6rem,1fr))] gap-0.5 rounded-[7px] bg-inset p-0.5">
      {children}
    </div>
  );
}

function Segment({
  active,
  disabled,
  title,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  title?: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={[
        "h-6.5 rounded-[5px] text-[11px]",
        active ? "bg-surface font-semibold text-foreground shadow-sm" : "text-muted hover:text-foreground",
        disabled ? "opacity-35 hover:text-muted" : "",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

export function Grid({
  actions,
  hover,
  onHover,
}: {
  actions: RangeAction[];
  hover: string | null;
  onHover: (h: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useCrispFit(box);
  return (
    <div ref={box} className="min-h-0 flex-1">
    {fit && (
    <div className="relative" style={{ width: fit.size / fit.dpr, height: fit.size / fit.dpr }}>
    <div
      className="absolute left-0 top-0 grid overflow-hidden bg-line"
      style={{
        // Laid out in device pixels (1 CSS px here = 1 device px), then
        // scaled back: every edge lands on a whole pixel.
        gridTemplateColumns: `repeat(13, ${fit.cell}px)`,
        gridTemplateRows: `repeat(13, ${fit.cell}px)`,
        gap: fit.line,
        padding: fit.line,
        borderRadius: 8 * fit.dpr,
        fontSize: fit.font,
        transformOrigin: "0 0",
        transform: `translate(${fit.dx}px, ${fit.dy}px) scale(${1 / fit.dpr})`,
      }}
      onMouseLeave={() => onHover(null)}
    >
      {GRID_HANDS.map((hand) => {
        const parts = actions.map((a) => ({ color: a.color, f: a.hands.get(hand) ?? 0 })).filter((p) => p.f > 0);
        const sum = parts.reduce((s, p) => s + p.f, 0);
        const total = Math.min(1, sum);
        return (
          <div
            key={hand}
            className="relative bg-background"
            onMouseEnter={() => onHover(hand)}
          >
            {total > 0 && (
              // Whole pixels too: a fill a fraction of a pixel short of the
              // top left a blurred strip that read as a thicker line.
              <span className="absolute inset-x-0 bottom-0 flex" style={{ height: Math.round(total * fit.cell) }}>
                {pixelWidths(
                  parts.map((p) => p.f / sum),
                  fit.cell,
                ).map((w, i) => (
                  <span key={i} className="shrink-0" style={{ width: w, backgroundColor: parts[i].color }} />
                ))}
              </span>
            )}
            <span
              className={[
                "absolute inset-0 flex items-center justify-center font-medium",
                total > 0 ? "text-white [text-shadow:0_0_2px_rgb(0_0_0/0.6)]" : "text-muted",
              ].join(" ")}
            >
              {hand}
            </span>
            {hover === hand && (
              <span
                className="pointer-events-none absolute inset-0"
                style={{ boxShadow: `inset 0 0 0 ${2 * fit.line}px var(--foreground)` }}
              />
            )}
          </div>
        );
      })}
    </div>
    </div>
    )}
    </div>
  );
}

/** Shares of a width in whole pixels that add up to it (cumulative rounding). */
function pixelWidths(shares: number[], width: number): number[] {
  let acc = 0;
  let prev = 0;
  return shares.map((f) => {
    acc += f;
    const edge = Math.round(acc * width);
    const w = edge - prev;
    prev = edge;
    return w;
  });
}

/**
 * The grid's sizes in whole device pixels, so every line between cells is
 * the same width. With a fluid square (100cqmin / 13) the cells fall on
 * fractions of a pixel and the browser snaps each edge on its own: some lines
 * came out 1 px, others 2 (worse at 125 % or 150 % Windows scaling). Here a
 * cell is a whole number of device pixels, a line is one (two from 200 %),
 * and the grid is nudged onto the device pixel grid.
 */
function useCrispFit(box: React.RefObject<HTMLDivElement | null>) {
  const [fit, setFit] = useState<{
    /** In device pixels. */
    cell: number;
    line: number;
    size: number;
    font: number;
    dpr: number;
    /** In CSS pixels: what puts the grid on the device pixel grid. */
    dx: number;
    dy: number;
  } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const line = Math.max(1, Math.round(dpr)); // device px
      const cell = Math.floor((Math.min(r.width, r.height) * dpr - 14 * line) / 13);
      if (cell <= 0) return setFit(null);
      // Chromium first rounds a transformed box's position to a whole CSS
      // pixel; at 125 % or 150 % that can still fall between two device
      // pixels: nudge it onto the next one.
      const snap = (v: number) => {
        const dev = Math.round(v) * dpr;
        return (Math.ceil(dev - 1e-6) - dev) / dpr;
      };
      const size = 13 * cell + 14 * line;
      // Hand labels: 1.6 % of the grid, 9–14 px (CSS), in device pixels.
      const font = Math.round(Math.min(14, Math.max(9, (size / dpr) * 0.016)) * dpr);
      const next = { cell, line, size, font, dpr, dx: snap(r.left), dy: snap(r.top) };
      setFit((cur) =>
        cur && (Object.keys(next) as (keyof typeof next)[]).every((k) => cur[k] === next[k]) ? cur : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    // Moving the window to a screen with another scaling changes the ratio.
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener("change", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      mq.removeEventListener("change", measure);
    };
  }, [box]);
  return fit;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function Arriving({ shown, hero }: { shown: ChartWithFold; hero: string }) {
  const base = rangeCombos(shown.arriving);
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-semibold">He arrives with</h2>
        <span className="flex items-center gap-2 text-xs tabular-nums text-muted">
          {Math.round(base)} combos · {pct(base / 1326)}
          {shown.arriving && <CopyRange hands={shown.arriving} what={`his ${rangeName(shown.from!.action)} range`} />}
        </span>
      </div>
      <p className="mb-2.5 mt-1 text-xs text-muted">
        {shown.from
          ? `${hero}'s ${rangeName(shown.from.action)} range (${shown.from.chart.villain ? `vs ${shown.from.chart.villain} · ` : ""}${shown.from.chart.situation}). Hands outside it are blank.`
          : shown.missing
            ? "His previous range isn't in your ranges: fold is counted from every hand."
            : "Every hand: his first decision in the pot."}
      </p>
      <div className="mb-2 flex h-2 overflow-hidden rounded-full">
        {shown.actions.map((a) => (
          <span key={a.name} style={{ width: pct(rangeCombos(a.hands) / base), backgroundColor: a.color }} />
        ))}
      </div>
      <table className="w-full text-[13px]">
        <tbody>
          {shown.actions.map((a) => {
            const c = rangeCombos(a.hands);
            return (
              <tr key={a.name}>
                <td className="py-1 pr-2">
                  <span className="mr-2 inline-block h-3 w-3 rounded-[3px] align-[-1px]" style={{ backgroundColor: a.color }} />
                  {label(a.name)}
                </td>
                <td className="py-1 pr-2 text-right text-xs tabular-nums text-muted">{Math.round(c)} combos</td>
                <td className="py-1 text-right font-semibold tabular-nums">{pct(c / base)}</td>
                <td className="py-1 pl-2 text-right">
                  <CopyRange hands={a.hands} what={`the ${label(a.name).toLowerCase()} range`} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 border-t border-line pt-2 text-[11px] text-muted">
        Fold = {shown.from ? `his ${rangeName(shown.from.action)} range` : "every hand"}
        {shown.actions
          .filter((a) => a.name !== "fold")
          .map((a) => ` − ${label(a.name).toLowerCase()}`)
          .join("")}
      </p>
    </section>
  );
}

/**
 * Two small buttons copying a range to the clipboard: Pio ("AA,AKs:0.8") and
 * Flopzilla ("AA,[80.0000]AKs[/80.0000]"), the formats of Study → Converter.
 */
function CopyRange({ hands, what }: { hands: Map<string, number>; what: string }) {
  const [done, setDone] = useState<"pio" | "fz" | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const empty = hands.size === 0;
  const copy = async (kind: "pio" | "fz") => {
    const entries = entriesFromHands(hands);
    await copyText(kind === "pio" ? toPio(entries) : toFlopzilla(entries));
    setDone(kind);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(null), 1200);
  };
  const button = (kind: "pio" | "fz", text: string, format: string) => (
    <button
      type="button"
      disabled={empty}
      onClick={() => copy(kind)}
      title={`Copy ${what}, ${format} format`}
      className={[
        "h-5 rounded px-1.5 text-[10px] font-medium leading-none disabled:opacity-35",
        done === kind ? "bg-accent/15 text-accent" : "text-muted hover:bg-inset hover:text-foreground",
      ].join(" ")}
    >
      {done === kind ? "✓" : text}
    </button>
  );
  return (
    <span className="inline-flex items-center gap-0.5 align-middle">
      <CopyIcon />
      {button("pio", "Pio", "PioSOLVER")}
      {button("fz", "FZ", "Flopzilla")}
    </span>
  );
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3 w-3 text-muted" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
      <path d="M10.5 5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5" />
    </svg>
  );
}

function Hovered({
  hand,
  actions,
  arriving,
}: {
  hand: string;
  actions: RangeAction[];
  arriving: Map<string, number> | null;
}) {
  const start = arriving ? (arriving.get(hand) ?? 0) : 1;
  const parts = actions.map((a) => ({ a, f: a.hands.get(hand) ?? 0 })).filter((p) => p.f > 0);
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-lg font-semibold">{hand}</span>
        <span className="text-[11px] text-muted">{handCount(hand)} combos</span>
      </div>
      {start <= 0 ? (
        <p className="text-xs text-muted">Not in the range he arrives with.</p>
      ) : (
        <>
          <div className="mb-2 flex h-2 overflow-hidden rounded-full bg-inset">
            {parts.map(({ a, f }) => (
              <span key={a.name} style={{ width: pct(f), backgroundColor: a.color }} />
            ))}
          </div>
          {parts.map(({ a, f }) => (
            <div key={a.name} className="flex justify-between py-0.5 text-[13px]">
              <span>{label(a.name)}</span>
              <span className="font-semibold tabular-nums">{pct(f / start)}</span>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
