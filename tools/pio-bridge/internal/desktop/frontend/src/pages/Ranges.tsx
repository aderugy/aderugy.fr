import { useEffect, useMemo, useRef, useState } from "react";
import { GRID_HANDS } from "@/lib/solver/cards";
import { api, load, store } from "../api";
import { handCount, parseRanges, rangeShare, type RangeBook, type RangeChart } from "../ranges";

const PICK_KEY = "piobridge.ranges.pick";
const NONE = "—";

type Pick = { hero: string; villain: string; situation: string };

/**
 * Preflop charts: hero's position, villain's (— for an unopened pot), then
 * the situations the file has for that pair (RFI, vs open, vs 3bet…). The
 * grid shows every action's frequency per hand.
 */
export function RangesPage() {
  const [book, setBook] = useState<RangeBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pick, setPick] = useState<Pick>(() => load(PICK_KEY, { hero: "BTN", villain: NONE, situation: "" }));
  const [hover, setHover] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .ranges()
      .then((text) => {
        if (text !== null) setBook(parseRanges(text));
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const choose = (p: Partial<Pick>) =>
    setPick((cur) => {
      const next = { ...cur, ...p };
      store(PICK_KEY, next);
      return next;
    });

  const importFile = async (f: File) => {
    const text = await f.text();
    try {
      const b = parseRanges(text); // refuse a file the page can't read
      await api.saveRanges(text);
      setBook(b);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const villains = useMemo(() => {
    if (!book) return [];
    const vs = new Set(book.charts.filter((c) => c.hero === pick.hero).map((c) => c.villain ?? NONE));
    return [NONE, ...book.positions].filter((p) => vs.has(p));
  }, [book, pick.hero]);

  const situations = useMemo(
    () =>
      book?.charts.filter((c) => c.hero === pick.hero && (c.villain ?? NONE) === pick.villain).map((c) => c.situation) ??
      [],
    [book, pick.hero, pick.villain],
  );

  const chart: RangeChart | undefined = useMemo(() => {
    if (!book) return undefined;
    const list = book.charts.filter((c) => c.hero === pick.hero && (c.villain ?? NONE) === pick.villain);
    return list.find((c) => c.situation === pick.situation) ?? list[0];
  }, [book, pick]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto px-6 py-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold tracking-tight">Ranges</h1>
        <div className="ml-auto flex items-center gap-2">
          <input
            ref={file}
            type="file"
            accept=".json,.txt,application/json,text/plain"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importFile(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => file.current?.click()}
            className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-inset"
          >
            {book ? "Replace ranges file…" : "Import ranges file…"}
          </button>
        </div>
      </div>

      {error && <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">{error}</p>}

      {loading ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !book ? (
        <p className="text-sm text-muted">No ranges yet: import your ranges file.</p>
      ) : (
        <>
          <Row label="Hero">
            {book.positions.map((p) => (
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
          {situations.length > 1 && (
            <Row label="Situation">
              {situations.map((s) => (
                <Chip key={s} active={chart?.situation === s} onClick={() => choose({ situation: s })}>
                  {s}
                </Chip>
              ))}
            </Row>
          )}

          {!chart ? (
            <p className="text-sm text-muted">No chart for {pick.hero}{pick.villain !== NONE ? ` vs ${pick.villain}` : ""}.</p>
          ) : (
            <div className="flex flex-wrap items-start gap-6">
              <Grid chart={chart} onHover={setHover} />
              <Legend chart={chart} hover={hover} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-16 text-xs text-muted">{label}</span>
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
        "min-w-12 rounded-md border px-2.5 py-1 text-sm transition-colors",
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
      className="grid w-[min(100%,36rem)] grid-cols-13 gap-px overflow-hidden rounded-lg border border-line bg-line"
      onMouseLeave={() => onHover(null)}
    >
      {GRID_HANDS.map((hand) => {
        const parts = chart.actions.map((a) => ({ color: a.color, f: a.hands.get(hand) ?? 0 })).filter((p) => p.f > 0);
        const total = Math.min(1, parts.reduce((s, p) => s + p.f, 0));
        return (
          <div
            key={hand}
            className="relative aspect-square bg-background"
            onMouseEnter={() => onHover(hand)}
          >
            {total > 0 && (
              <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${total * 100}%` }}>
                {parts.map((p, i) => (
                  <span key={i} style={{ width: `${(p.f / total) * 100}%`, backgroundColor: p.color }} />
                ))}
              </span>
            )}
            <span
              className={[
                "absolute inset-0 flex items-center justify-center text-[11px] font-medium",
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
    <div className="min-w-56 space-y-3 text-sm">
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
              <td className="py-0.5 text-right tabular-nums text-muted">
                {hover ? pct(a.hands.get(hover) ?? 0) : ""}
              </td>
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
