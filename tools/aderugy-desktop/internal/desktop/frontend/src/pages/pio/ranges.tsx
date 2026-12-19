import { useEffect, useMemo, useRef, useState } from "react";
import { curvePoints } from "@/components/poker/StatsGraph";
import { comboBlocked } from "@/lib/solver/cards";
import type { RangeCombo } from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import type { PioPlayer } from "@/lib/solver/pio";
import type { StrategyStats } from "@/lib/solver/types";
import { Combo, cx, useLocal } from "../pioShared";
import { BUCKET, bucketOf, equityDensity } from "../../equityBuckets";
import { STORE } from "./common";
import { aggregate, comboToHandSafe, type HandAgg, rangeTotals, type View } from "./view";
import { HandGrid } from "./grid";

export function RangesTab({
  view,
  actor,
  villain,
  name,
  pass,
  agg,
  isolate,
  hard,
  focus,
  onHover,
  graph,
}: {
  view: View;
  actor: PioPlayer;
  villain: PioPlayer;
  name: (p: PioPlayer) => string;
  pass: ((c: RangeCombo) => boolean) | null;
  agg: Map<string, HandAgg>;
  isolate: number | null;
  hard?: boolean;
  focus: string | null;
  onHover: (h: string | null) => void;
  graph: { stats: StrategyStats | null; note: string | null };
}) {
  // The villain's range as combos (reach and equity from the stats).
  const vView = useMemo<{ agg: Map<string, HandAgg> } | null>(() => {
    const vs = view.stats?.players[villain];
    if (!vs) return null;
    const range: RangeCombo[] = Object.entries(vs.range).map(([combo, reach]) => ({
      combo,
      hand: comboToHandSafe(combo),
      reach,
      strategy: [100],
    }));
    const v: View = { ...view, range, len: 1, stats: { ...view.stats!, actor: villain, ev: null } };
    const a = aggregate(v, pass);
    for (const [hand, h] of a) {
      let s = 0;
      let w = 0;
      for (const c of h.combos) {
        const e = vs.equity[c.combo];
        if (e != null) {
          s += e * c.reach;
          w += c.reach;
        }
      }
      h.eq = w > 0 ? s / w : null;
      a.set(hand, h);
    }
    return { agg: a };
  }, [view, villain, pass]);
  // Centre stats: both ranges cut by the filters (hand groups, suits).
  const { actor: sa, villain: sv } = rangeTotals(view, actor, villain, pass);
  const pairs: { label: string; a: number | null; b: number | null; fmt: (x: number) => string }[] = [
    { label: "Combos", a: sa.combos, b: sv?.combos ?? null, fmt: (x) => x.toFixed(1) },
    { label: "Equity", a: sa.eq, b: sv?.eq ?? null, fmt: (x) => `${x.toFixed(1)}%` },
    { label: "EV", a: sa.ev, b: sv?.ev ?? null, fmt: (x) => fmtBb(x) },
  ];
  const ba = sa.buckets;
  const bv = sv?.buckets ?? [0, 0, 0, 0];
  // Grids on top and the graph below share the height: no scrolling.
  const gridW = "min(calc((100vh - 190px) * 0.55 * 1.25), calc((100% - 224px) / 2))";
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="grid shrink-0 items-start gap-3" style={{ gridTemplateColumns: `${gridW} 200px ${gridW}` }}>
      <div>
        <p className="mb-1 text-xs font-semibold">
          {name(actor)}
        </p>
        <HandGrid view={view} agg={agg} isolate={isolate} hard={hard} focus={focus} onHover={onHover} mode="strategy" compact />
      </div>
      <div className="space-y-3 pt-6 text-[11px] tabular-nums">
        {pairs.map((p) => {
          const sum = (p.a ?? 0) + (p.b ?? 0);
          const share = sum > 0 && p.a != null && p.b != null && p.a >= 0 && p.b >= 0 ? (p.a / sum) * 100 : 50;
          return (
            <div key={p.label}>
              <div className="flex justify-between">
                <span className="font-semibold text-accent">{p.a != null ? p.fmt(p.a) : "–"}</span>
                <span className="text-muted">{p.label}</span>
                <span className="font-semibold">{p.b != null ? p.fmt(p.b) : "–"}</span>
              </div>
              <div className="mt-0.5 flex h-1.5 overflow-hidden rounded-full bg-inset">
                <span className="bg-accent" style={{ width: `${share}%` }} />
              </div>
            </div>
          );
        })}
        <p className="pt-1 text-center text-muted">Eq</p>
        {["75+", "50–75", "25–50", "< 25"].map((l, i) => (
          <div key={l}>
            <div className="flex justify-between">
              <span className="font-semibold text-accent">{ba[i].toFixed(1)}%</span>
              <span className="text-muted">{l}</span>
              <span className="font-semibold">{bv[i].toFixed(1)}%</span>
            </div>
            <div className="mt-0.5 grid grid-cols-2 gap-1">
              <span className="flex h-1.5 justify-end overflow-hidden rounded-full bg-inset">
                <span className="bg-accent" style={{ width: `${ba[i]}%` }} />
              </span>
              <span className="flex h-1.5 overflow-hidden rounded-full bg-inset">
                <span className="bg-foreground/60" style={{ width: `${bv[i]}%` }} />
              </span>
            </div>
          </div>
        ))}
      </div>
      <div>
        <p className="mb-1 text-xs font-semibold">
          {name(villain)}
        </p>
        {vView ? (
          <HandGrid view={view} agg={vView.agg} isolate={null} focus={focus} onHover={onHover} mode="range" compact />
        ) : (
          <p className="text-xs text-muted">–</p>
        )}
      </div>
      </div>
      {graph.stats && (
        <RangeCurves
          stats={graph.stats}
          dead={view.dead}
          name={name}
          note={graph.note}
          cols={`${gridW} 200px ${gridW}`}
        />
      )}
    </div>
  );
}

type CurveKind = "equity" | "density" | "ev";

const CURVE_KINDS: { k: CurveKind; label: string; hint: string }[] = [
  { k: "equity", label: "Equity", hint: "Equity of each combo, sorted, along the share of the range" },
  { k: "density", label: "Density", hint: "Share of the range in each 5% equity bucket" },
  { k: "ev", label: "EV", hint: "EV of each combo, sorted, along the share of the range" },
];

/**
 * Both players' equity (or EV) graphs. The classic curve sorts combos by value
 * with the share of the range along the bottom; Density puts the combos in
 * 5 % equity buckets and draws, on equity along the bottom, the share of the
 * range in each bucket. The graph takes the left
 * two columns of the grid row above; hovering it lists, on the right, the
 * combos of each range at that point of the curve (or in that bucket).
 */
function RangeCurves({
  stats,
  dead,
  name,
  note,
  cols,
}: {
  stats: StrategyStats;
  dead: Set<string>;
  name: (p: PioPlayer) => string;
  note?: string | null;
  cols: string;
}) {
  const [kind, setKind] = useLocal<CurveKind>(STORE.curveKind, "equity", (v) =>
    CURVE_KINDS.some((c) => c.k === v) ? (v as CurveKind) : "equity",
  );
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverX, setHoverX] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const colors: Record<PioPlayer, string> = { OOP: "#2563eb", IP: "#e8590c" };
  const dist = kind === "density";
  const curves = useMemo(
    () =>
      (["OOP", "IP"] as PioPlayer[]).flatMap((p) => {
        const ps = stats.players[p];
        if (!ps) return [];
        // Live combos in the range (dead cards removed), whatever the curve shows.
        const combos = Object.entries(ps.range).reduce((a, [c, r]) => (r > 0 && !comboBlocked(c, dead) ? a + r : a), 0);
        const values = kind !== "ev" ? ps.equity : (ps.ev ?? (p === stats.actor ? stats.ev?.node : undefined));
        if (!values || !Object.keys(values).length) return [];
        const pts = curvePoints(values, ps.range, dead);
        if (!pts.length) return [];
        const w = pts.reduce((a, q) => a + (q.x1 - q.x0), 0);
        const avg = w > 0 ? pts.reduce((a, q) => a + q.v * (q.x1 - q.x0), 0) / w : null;
        const density = equityDensity(pts);
        return [{ p, pts, avg, combos, range: ps.range, density }];
      }),
    [stats, kind, dead],
  );
  const all = curves.flatMap((c) => c.pts.map((q) => q.v));
  const densMax = Math.max(0, ...curves.flatMap((c) => c.density));
  // Density: top of the axis on a round step above the highest bucket.
  const densStep = densMax > 40 ? 10 : densMax > 20 ? 5 : densMax > 8 ? 2 : 1;
  const densTop = Math.max(densStep * 2, Math.ceil((densMax * 1.05) / densStep) * densStep);
  const lo = kind === "ev" ? Math.min(0, ...all) : 0;
  const hi = kind === "ev" ? Math.max(1, ...all) : kind === "density" ? densTop : 100;
  const pad = { l: 30, r: 8, t: 6, b: 18 };
  const W = Math.max(0, size.w - pad.l - pad.r);
  const H = Math.max(0, size.h - pad.t - pad.b);
  const X = (x: number) => pad.l + (x / 100) * W;
  const Y = (v: number) => pad.t + H - ((v - lo) / (hi - lo || 1)) * H;
  const fmt = (v: number) => (kind === "ev" ? fmtBb(v) : `${v.toFixed(1)}%`);
  const ticks =
    kind === "ev"
      ? [lo, (lo + hi) / 2, hi]
      : kind === "density"
        ? Array.from({ length: 5 }, (_, i) => (densTop * i) / 4)
        : [0, 25, 50, 75, 100];
  const tickLabel = (t: number) => (kind === "ev" ? fmtBb(t) : `${Math.round(t * 10) / 10}`);
  const atIdx = (pts: { x1: number }[], x: number) => {
    const i = pts.findIndex((q) => q.x1 >= x);
    return i < 0 ? pts.length - 1 : i;
  };
  // Density: the bucket under the cursor; the crosshair snaps to its middle.
  const bucket = hoverX != null && dist ? bucketOf(hoverX) : null;
  const snapX = bucket == null ? hoverX : (bucket + 0.5) * BUCKET;
  const distY = (c: { density: number[] }, b: number) => c.density[b];
  const distLabel = (b: number) => `${b * BUCKET}–${(b + 1) * BUCKET}%`;
  // Rows that fit the hand list (one row ≈ 18px, minus its header).
  const rows = Math.max(3, Math.floor((size.h - 22) / 18));
  return (
    <div className="grid min-h-[140px] flex-1 gap-3" style={{ gridTemplateColumns: cols, gridTemplateRows: "minmax(0, 1fr)" }}>
      <div className="flex min-h-0 flex-col" style={{ gridColumn: "1 / 3" }}>
        <div className="mb-1 flex items-center gap-3 text-[11px]">
          <span className="flex items-center gap-2">
            {CURVE_KINDS.map(({ k, label, hint }) => (
              <button
                key={k}
                type="button"
                title={hint}
                onClick={() => setKind(k)}
                className={cx(kind === k ? "font-semibold text-foreground" : "text-muted hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </span>
          {curves.map((c) => (
            <span key={c.p} className="flex items-center gap-1 tabular-nums" title={`${name(c.p)} (${c.p}): average · combos`}>
              <span className="h-0.5 w-3 rounded" style={{ background: colors[c.p] }} />
              <b className="font-medium">{name(c.p)}</b>
              <span className="text-muted">{c.avg != null ? fmt(c.avg) : "–"}</span>
              <span className="text-muted">· {c.combos.toFixed(1)}c</span>
            </span>
          ))}
          {note && <span className="truncate text-muted">{note}</span>}
        </div>
        <div ref={box} className="relative min-h-0 flex-1 rounded-md border border-line">
          {size.w > 0 && size.h > 0 && (
            <svg
              width={size.w}
              height={size.h}
              className="absolute inset-0"
              onPointerMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setHoverX(Math.min(100, Math.max(0, ((e.clientX - r.left - pad.l) / (W || 1)) * 100)));
              }}
              onPointerLeave={() => setHoverX(null)}
            >
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={pad.l} x2={pad.l + W} y1={Y(t)} y2={Y(t)} stroke="currentColor" className="text-foreground/10" />
                  <text x={pad.l - 4} y={Y(t) + 3} textAnchor="end" className="fill-muted text-[9px] tabular-nums">
                    {tickLabel(t)}
                  </text>
                </g>
              ))}
              {dist && (
                <line x1={X(50)} x2={X(50)} y1={pad.t} y2={pad.t + H} stroke="currentColor" strokeDasharray="2 3" className="text-foreground/15" />
              )}
              {[0, 25, 50, 75, 100].map((x) => (
                <text key={x} x={X(x)} y={pad.t + H + 13} textAnchor="middle" className="fill-muted text-[9px] tabular-nums">
                  {dist ? `${x}%` : x}
                </text>
              ))}
              {curves.map((c) => {
                if (!dist)
                  return (
                    <path
                      key={c.p}
                      d={c.pts.map((q, i) => `${i ? "L" : "M"}${X(q.x0).toFixed(1)},${Y(q.v).toFixed(1)}H${X(q.x1).toFixed(1)}`).join("")}
                      fill="none"
                      stroke={colors[c.p]}
                      strokeWidth={1.6}
                    />
                  );
                // Density through the bucket middles.
                const xy = c.density.map((d, b) => [X((b + 0.5) * BUCKET), Y(d)]);
                const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
                return (
                  <g key={c.p}>
                    <path
                      d={`${line}L${xy[xy.length - 1][0].toFixed(1)},${Y(0).toFixed(1)}L${xy[0][0].toFixed(1)},${Y(0).toFixed(1)}Z`}
                      fill={colors[c.p]}
                      fillOpacity={0.08}
                    />
                    <path d={line} fill="none" stroke={colors[c.p]} strokeWidth={1.6} strokeLinejoin="round" />
                  </g>
                );
              })}
              {snapX != null && (
                <>
                  <line x1={X(snapX)} x2={X(snapX)} y1={pad.t} y2={pad.t + H} stroke="currentColor" className="text-foreground/30" />
                  {curves.map((c) => {
                    const v = bucket != null ? distY(c, bucket) : c.pts[atIdx(c.pts, hoverX!)].v;
                    return <circle key={c.p} cx={X(snapX)} cy={Y(v)} r={3} fill={colors[c.p]} />;
                  })}
                </>
              )}
            </svg>
          )}
        </div>
      </div>
      <div className="grid min-h-0 grid-cols-2 gap-3 overflow-hidden pt-5 text-[11px] tabular-nums">
        {curves.map((c) => {
          if (bucket != null) {
            // The combos in the hovered bucket, best equity on top.
            const inB = c.pts.filter((q) => bucketOf(q.v) === bucket).reverse();
            const shown = inB.slice(0, inB.length > rows ? rows - 1 : rows);
            return (
              <div key={c.p} className="min-w-0">
                <p className="mb-1 flex items-center gap-1.5 font-semibold" title={`${distLabel(bucket)}: share of ${name(c.p)}'s range`}>
                  <span className="h-0.5 w-3 rounded" style={{ background: colors[c.p] }} />
                  {name(c.p)}
                  <span className="font-normal text-muted">
                    {distLabel(bucket)} · {distY(c, bucket).toFixed(1)}%
                  </span>
                </p>
                {shown.map((q) => (
                  <div key={q.combo} className="flex h-[18px] items-center gap-2 rounded px-1">
                    <Combo combo={q.combo} />
                    <span className="ml-auto">{fmt(q.v)}</span>
                    <span className="w-8 text-right text-muted" title="Weight (combos)">
                      {(c.range[q.combo] ?? 0).toFixed(2)}
                    </span>
                  </div>
                ))}
                {inB.length > shown.length && <p className="px-1 text-muted">+{inB.length - shown.length}</p>}
                {!inB.length && <p className="px-1 text-muted">–</p>}
              </div>
            );
          }
          const i = hoverX != null ? atIdx(c.pts, hoverX) : -1;
          // A window of combos centred on the hovered one, best value on top.
          const start = i < 0 ? 0 : Math.max(0, Math.min(c.pts.length - rows, i - Math.floor(rows / 2)));
          const win = i < 0 ? [] : c.pts.slice(start, start + rows).map((q, k) => ({ ...q, k: start + k })).reverse();
          return (
            <div key={c.p} className="min-w-0">
              <p className="mb-1 flex items-center gap-1.5 font-semibold">
                <span className="h-0.5 w-3 rounded" style={{ background: colors[c.p] }} />
                {name(c.p)}
                {i >= 0 && <span className="font-normal text-muted">{Math.round(hoverX!)}%</span>}
              </p>
              {i < 0 ? (
                <p className="text-muted" title="Hover the graph to list the hands at that point">
                  ↔
                </p>
              ) : (
                win.map((q) => (
                  <div
                    key={q.combo}
                    className={cx("flex h-[18px] items-center gap-2 rounded px-1", q.k === i ? "bg-inset" : "opacity-70")}
                    style={q.k === i ? { boxShadow: `inset 2px 0 0 ${colors[c.p]}` } : undefined}
                  >
                    <Combo combo={q.combo} />
                    <span className="ml-auto">{fmt(q.v)}</span>
                    <span className="w-8 text-right text-muted" title="Weight (combos)">
                      {(c.range[q.combo] ?? 0).toFixed(2)}
                    </span>
                  </div>
                ))
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
