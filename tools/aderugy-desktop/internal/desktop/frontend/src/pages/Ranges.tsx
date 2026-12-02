import { useCallback, useEffect, useMemo, useState } from "react";
import { GRID_HANDS } from "@/lib/solver/cards";
import { api, load, SignedOutError, store } from "../api";
import { buildBook, handCount, rangeShare, type RangeBook, type RangeChart } from "../ranges";

const PICK_KEY = "aderugy-desktop.ranges.pick";
const NONE = "—";

type Pick = { collection: string; hero: string; villain: string; situation: string };

/**
 * Preflop charts from the user's ranges on aderugy.fr: hero's position,
 * villain's (None for an open), then the situations there are for that pair
 * (vs open, vs 3bet…). The grid shows every action's frequency per hand.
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

  const villains = useMemo(() => {
    const vs = new Set(inCollection.filter((c) => c.hero === pick.hero).map((c) => c.villain ?? NONE));
    return [NONE, ...(book?.positions ?? [])].filter((p) => vs.has(p));
  }, [book, inCollection, pick.hero]);

  const charts = useMemo(
    () => inCollection.filter((c) => c.hero === pick.hero && (c.villain ?? NONE) === pick.villain),
    [inCollection, pick.hero, pick.villain],
  );
  const chart: RangeChart | undefined = charts.find((c) => c.situation === pick.situation) ?? charts[0];

  const heroes = useMemo(() => new Set(inCollection.map((c) => c.hero)), [inCollection]);

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <h1 className="text-lg font-semibold tracking-tight">Ranges</h1>
      {book && book.collections.length > 1 ? (
        book.collections.map((c) => (
          <Chip key={c} active={c === collection} onClick={() => choose({ collection: c })}>
            {c}
          </Chip>
        ))
      ) : (
        <span className="text-sm text-muted">{collection}</span>
      )}
      <button
        type="button"
        onClick={fetchRanges}
        title="Read the ranges from aderugy.fr again"
        className="ml-auto rounded-md border border-line px-2.5 py-1 text-xs hover:bg-inset"
      >
        Reload
      </button>
    </div>
  );

  // Two columns, never scrolling: the pickers and the legend on the left, the
  // grid on the right as big as the window lets it be (square, fits both ways).
  return (
    <div className="flex h-full min-h-0 gap-6 overflow-hidden px-5 py-4">
      <div className="flex w-[26rem] shrink-0 flex-col gap-3 overflow-hidden">
        {header}
        {error && <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">{error}</p>}

        {signedOut ? (
          <div className="rounded-xl border border-line bg-surface p-4 text-sm">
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
            <Row label="Hero">
              {book.positions
                .filter((p) => heroes.has(p))
                .map((p) => (
                  <Chip key={p} active={pick.hero === p} onClick={() => choose({ hero: p })}>
                    {p}
                  </Chip>
                ))}
            </Row>
            <Row label="Villain">
              {[NONE, ...book.positions]
                .filter((p) => p !== pick.hero)
                .map((p) => (
                  <Chip
                    key={p}
                    active={pick.villain === p}
                    disabled={!villains.includes(p)}
                    onClick={() => choose({ villain: p })}
                  >
                    {p === NONE ? "None" : p}
                  </Chip>
                ))}
            </Row>
            {charts.length > 1 && (
              <Row label="Situation">
                {charts.map((c) => (
                  <Chip
                    key={c.situation}
                    active={chart?.situation === c.situation}
                    onClick={() => choose({ situation: c.situation })}
                  >
                    {c.situation}
                  </Chip>
                ))}
              </Row>
            )}
            <div className="mt-2 border-t border-line pt-3">
              {chart ? (
                <Legend chart={chart} hover={hover} />
              ) : (
                <p className="text-sm text-muted">
                  No range for {pick.hero}
                  {pick.villain !== NONE ? ` vs ${pick.villain}` : " (open)"}.
                </p>
              )}
            </div>
          </>
        )}
      </div>

      <div className="min-h-0 min-w-0 flex-1" style={{ containerType: "size" }}>
        {chart && !signedOut && (
          <div style={{ width: "min(100cqw, 100cqh)", height: "min(100cqw, 100cqh)" }}>
            <Grid chart={chart} onHover={setHover} />
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-14 text-xs text-muted">{label}</span>
      {children}
    </div>
  );
}

function Chip({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={[
        "min-w-10 rounded-md border px-1.5 py-1 text-sm transition-colors",
        active ? "border-accent bg-accent font-medium text-white" : "border-line hover:bg-inset",
        disabled ? "opacity-30" : "",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

function Grid({ chart, onHover }: { chart: RangeChart; onHover: (h: string | null) => void }) {
  return (
    <div
      className="grid h-full w-full grid-cols-13 grid-rows-13 gap-px overflow-hidden rounded-lg border border-line bg-line"
      onMouseLeave={() => onHover(null)}
    >
      {GRID_HANDS.map((hand) => {
        const parts = chart.actions.map((a) => ({ color: a.color, f: a.hands.get(hand) ?? 0 })).filter((p) => p.f > 0);
        const sum = parts.reduce((s, p) => s + p.f, 0);
        const total = Math.min(1, sum);
        return (
          <div key={hand} className="relative bg-background" onMouseEnter={() => onHover(hand)}>
            {total > 0 && (
              <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${total * 100}%` }}>
                {parts.map((p, i) => (
                  <span key={i} style={{ width: `${(p.f / sum) * 100}%`, backgroundColor: p.color }} />
                ))}
              </span>
            )}
            <span
              className={[
                "absolute inset-0 flex items-center justify-center text-[clamp(9px,1.6cqmin,14px)] font-medium",
                total > 0 ? "text-white [text-shadow:0_0_2px_rgb(0_0_0/0.6)]" : "text-muted",
              ].join(" ")}
            >
              {hand}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Legend({ chart, hover }: { chart: RangeChart; hover: string | null }) {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  return (
    <div className="space-y-3 text-sm">
      <div className="text-xs text-muted">
        {chart.hero}
        {chart.villain ? ` vs ${chart.villain}` : ""} · {chart.situation}
      </div>
      <table className="w-full">
        <tbody>
          {chart.actions.map((a) => (
            <tr key={a.name}>
              <td className="py-0.5 pr-3">
                <span className="mr-2 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ backgroundColor: a.color }} />
                {a.name}
              </td>
              <td className="py-0.5 pr-3 text-right tabular-nums">{pct(rangeShare(a.hands))}</td>
              <td className="py-0.5 text-right tabular-nums text-muted">{hover ? pct(a.hands.get(hover) ?? 0) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hover && (
        <div className="text-xs text-muted">
          {hover} · {handCount(hover)} combos
        </div>
      )}
    </div>
  );
}
