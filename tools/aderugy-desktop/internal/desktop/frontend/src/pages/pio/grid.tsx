import { useMemo } from "react";
import { formatFrequency } from "@/components/poker/format";
import { GRID_HANDS } from "@/lib/solver/cards";
import type { RangeCombo } from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import type { PioNode, PioPlayer } from "@/lib/solver/pio";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { cx } from "../pioShared";
import { bb, type Ctx } from "./common";
import { actionTotals, eqrOf, type GridMode, type HandAgg, MODE_METRIC, rangeTotals, type Side, type View } from "./view";

export function HandGrid({
  view,
  agg,
  isolate,
  hard = false,
  focus,
  onHover,
  onPin,
  mode = "strategyEv",
  compact = false,
}: {
  view: View;
  agg: Map<string, HandAgg>;
  isolate: number | null;
  /** The isolated action is a filter (clicked), not a hover preview: other actions hidden. */
  hard?: boolean;
  focus: string | null;
  onHover: (h: string | null) => void;
  onPin?: (h: string) => void;
  mode?: GridMode | "range";
  compact?: boolean;
}) {
  const metric = MODE_METRIC[mode] ?? null;
  const heatMode = mode === "ev" || mode === "eq" || mode === "eqr";
  const value = (a: HandAgg): number | null =>
    metric === "ev" ? a.ev : metric === "eq" ? a.eq : metric === "eqr" ? eqrOf(a.ev, a.eq, view.potBb) : null;
  const fmt = (v: number) => (metric === "ev" ? fmtBb(v) : `${Math.round(v)}${metric === "eq" ? "%" : ""}`);
  // Heat views: red (low) → green (high). EQ on a fixed 0–100 scale, EV and EQR
  // from the lowest to the highest value among the hands shown (EQR clamped to 0–200).
  let lo = Infinity;
  let hi = -Infinity;
  if (heatMode) {
    for (const a of agg.values()) {
      const v = a.reach > 0.005 ? value(a) : null;
      if (v == null) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    if (mode === "eq") [lo, hi] = [0, 100];
    if (mode === "eqr") [lo, hi] = [Math.max(0, lo), Math.min(200, hi)];
  }
  const heat = (v: number) => evHeat(hi > lo ? (v - lo) / (hi - lo) : 1);
  return (
    <div
      className="grid grid-cols-13 gap-px overflow-hidden rounded-md bg-line"
      style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))", maxWidth: compact ? undefined : "calc((100vh - 200px) * 1.45)" }}
      onMouseLeave={() => onHover(null)}
    >
      {GRID_HANDS.map((hand) => {
        const a = agg.get(hand);
        const reach = a ? Math.min(1, a.reach) : 0;
        const on = reach > 0.005;
        return (
          <button
            key={hand}
            type="button"
            onMouseEnter={() => onHover(hand)}
            onClick={() => onPin?.(hand)}
            className={cx(
              "relative overflow-hidden bg-surface text-left",
              compact ? "aspect-[1.25]" : "aspect-[1.45]",
              focus === hand && "z-10 outline outline-2 outline-accent",
            )}
          >
            {on && (
              <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${Math.max(8, reach * 100)}%` }}>
                {mode === "range" ? (
                  <span className="h-full w-full bg-accent/70" />
                ) : heatMode ? (
                  <span className="h-full w-full" style={{ backgroundColor: value(a!) != null ? heat(value(a!)!) : "rgb(113 113 122 / 0.5)" }} />
                ) : (
                  a!.strategy.map((f, i) => (
                    <span
                      key={i}
                      className="h-full"
                      style={{
                        // Filtered on an action: only its share, from the left.
                        width: `${hard && isolate !== i ? 0 : f}%`,
                        backgroundColor: view.colors[i],
                        opacity: isolate == null || isolate === i ? 1 : 0.12,
                      }}
                    />
                  ))
                )}
              </span>
            )}
            <span
              className={cx(
                "absolute left-1 top-0.5 font-semibold leading-none",
                compact ? "text-[10px]" : "text-[12px]",
                !on ? "text-muted/50" : reach > 0.8 ? "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.55)]" : "text-foreground",
              )}
            >
              {hand}
            </span>
            {metric && on && value(a!) != null && !compact && (
              <span className={cx("absolute bottom-0.5 right-1 text-[11px] font-medium leading-none tabular-nums", reach > 0.25 ? "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]" : "text-foreground")}>
                {fmt(value(a!)!)}
              </span>
            )}
            {mode === "range" && on && a!.eq != null && !compact && (
              <span className="absolute bottom-0.5 right-1 text-[10px] tabular-nums text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">
                {Math.round(a!.eq)}%
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** 0 = lowest EV (red) → orange → yellow → 1 = highest EV (green). */
function evHeat(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  return `hsl(${Math.round(x * 125)} 65% ${Math.round(46 - x * 10)}%)`;
}

export function SpotInfo({
  ctx,
  node,
  actor,
  view,
  pass,
}: {
  ctx: Ctx;
  node: PioNode;
  actor: PioPlayer;
  view: View;
  pass: ((c: RangeCombo) => boolean) | null;
}) {
  const { tree, name } = ctx;
  const potBb = view.potBb;
  const mine = actor === "OOP" ? node.pot.oop : node.pot.ip;
  const theirs = actor === "OOP" ? node.pot.ip : node.pot.oop;
  const behind = (p: PioPlayer) => bb(tree.effectiveStack - (p === "OOP" ? node.pot.oop : node.pot.ip));
  const call = Math.max(0, theirs - mine) / CHIPS_PER_BB;
  // Both ranges cut by the filters, like the Ranges tab's centre stats.
  const totals = useMemo(() => {
    const t = rangeTotals(view, actor, actor === "OOP" ? "IP" : "OOP", pass);
    return { [actor]: t.actor, [actor === "OOP" ? "IP" : "OOP"]: t.villain } as Record<PioPlayer, Side | null>;
  }, [view, actor, pass]);
  const eq = (p: PioPlayer) => totals[p]?.eq;
  const ev = (p: PioPlayer) => totals[p]?.ev;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
      {(["OOP", "IP"] as PioPlayer[]).map((p) => (
        <div
          key={p}
          className={cx(
            "flex min-w-[64px] flex-col items-center rounded-md px-2 py-1 text-[11px] leading-tight",
            p === actor ? "bg-accent/15 ring-1 ring-accent" : "bg-inset",
          )}
        >
          <span className="font-semibold">{name(p)}</span>
          <span className="tabular-nums text-muted">{behind(p)}bb</span>
        </div>
      ))}
      <div className="flex flex-col text-[11px] leading-tight">
        <span className="font-semibold tabular-nums">Pot {fmtBb(potBb)}bb</span>
        <span className="tabular-nums text-muted">
          {call > 0 ? `Call ${fmtBb(call)} · ${Math.round((call / (potBb + call)) * 100)}%` : ""}
        </span>
      </div>
      <div className="ml-auto flex flex-col items-end text-[11px] leading-tight tabular-nums text-muted">
        <span>
          Eq {name("OOP")} {eq("OOP") != null ? `${fmtBb(eq("OOP")!)}%` : "–"} · {name("IP")} {eq("IP") != null ? `${fmtBb(eq("IP")!)}%` : "–"}
        </span>
        <span>
          EV {name("OOP")} {ev("OOP") != null ? fmtBb(ev("OOP")!) : "–"} · {name("IP")} {ev("IP") != null ? fmtBb(ev("IP")!) : "–"}
        </span>
      </div>
    </div>
  );
}

export function Actions({
  view,
  actor,
  name,
  isolate,
  pinned,
  onIsolate,
  onChoose,
  onPick,
  pass,
}: {
  view: View;
  actor: PioPlayer;
  name: (p: PioPlayer) => string;
  isolate: number | null;
  pinned: number | null;
  onIsolate: (i: number | null) => void;
  onChoose: (i: number) => void;
  onPick: (i: number) => void;
  pass: ((c: RangeCombo) => boolean) | null;
}) {
  // Global frequencies, combos and EVs of the combos the filters keep.
  const { freqs, total, evs } = useMemo(() => actionTotals(view, pass), [view, pass]);
  return (
    <div className="shrink-0 p-3">
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(view.pa.length, 4)}, minmax(0, 1fr))` }}>
        {view.pa.map((a, i) => {
          const f = freqs[i] ?? 0;
          return (
            <button
              key={a.childId}
              type="button"
              title={pinned === i ? "Click: clear the filter · Double-click: play it" : "Click: filter on it · Double-click: play it"}
              onClick={() => onChoose(i)}
              onDoubleClick={() => onPick(i)}
              onPointerEnter={() => onIsolate(i)}
              onPointerLeave={() => onIsolate(null)}
              className={cx(
                "relative flex min-h-[92px] select-none flex-col justify-between overflow-hidden rounded-md p-2 text-left text-white transition",
                pinned === i ? "ring-2 ring-foreground ring-offset-2 ring-offset-surface" : isolate === i && "ring-2 ring-foreground/60",
                pinned != null && pinned !== i && isolate !== i && "opacity-45",
              )}
              style={{ backgroundColor: view.colors[i] }}
            >
              <span className="text-[10px] opacity-70">{i < 9 ? i + 1 : ""}</span>
              <span className="text-sm font-semibold leading-tight [text-shadow:0_1px_2px_rgb(0_0_0/0.35)]">
                {a.label}
                {a.sizeBb != null && a.kind === "bet" && <span className="block text-[11px] font-normal opacity-85">{fmtBb(a.sizeBb)}bb</span>}
              </span>
              <span className="flex items-end justify-between gap-1">
                <span className="text-2xl font-semibold leading-none tabular-nums [text-shadow:0_1px_2px_rgb(0_0_0/0.35)]">
                  {formatFrequency(f)}
                </span>
                <span className="whitespace-nowrap text-right text-[10px] leading-tight tabular-nums opacity-90">
                  <span title="Combos">{((f / 100) * total).toFixed(1)}</span>
                  {evs?.[i] != null && <span className="block">EV {fmtBb(evs[i]!)}</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex h-2 overflow-hidden rounded-full">
        {view.pa.map((a, i) => (
          <span key={a.childId} style={{ width: `${freqs[i] ?? 0}%`, backgroundColor: view.colors[i] }} />
        ))}
      </div>
    </div>
  );
}
