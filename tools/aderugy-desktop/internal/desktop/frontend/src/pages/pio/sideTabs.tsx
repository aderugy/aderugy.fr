import { useMemo, useRef, useState } from "react";
import { GRID_HANDS, type Suit, SUIT_SYMBOLS } from "@/lib/solver/cards";
import { quickSections, type RangeCombo, type SuitFilter, summarize } from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import { load, store } from "../../api";
import { Combo, cx, useLocal } from "../pioShared";
import { STORE } from "./common";
import { eqrOf, type HandAgg, type View } from "./view";

export function HandsTab({ view, hand, agg, pinned }: { view: View; hand: string | null; agg: Map<string, HandAgg>; pinned: boolean }) {
  if (!hand) return <p className="text-xs text-muted">Hover a hand</p>;
  const a = agg.get(hand);
  if (!a) return <p className="text-xs text-muted">{hand} · –</p>;
  const actorStats = view.stats?.players[view.stats.actor];
  return (
    <div>
      <p className="mb-2 text-xs">
        <span className="font-semibold">{hand}</span>{" "}
        <span className="text-muted">
          · {a.combos.length} combos{a.ev != null && ` · EV ${fmtBb(a.ev)}`}
          {a.eq != null && ` · Eq ${Math.round(a.eq)}%`}
          {pinned && " · pinned"}
        </span>
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        {a.combos.map((c) => {
          const evs = view.stats?.ev?.actions[c.combo];
          return (
            <div key={c.combo} className="overflow-hidden rounded-md border border-line bg-surface">
              <div className="flex items-center justify-between px-2 pt-1.5 text-xs">
                <Combo combo={c.combo} />
                <span className="text-[10px] tabular-nums text-muted">
                  {Math.round(c.reach * 100)}% · Eq {actorStats?.equity[c.combo] != null ? Math.round(actorStats.equity[c.combo]) : "–"}
                </span>
              </div>
              <div className="mx-2 my-1 flex h-1.5 overflow-hidden rounded-full bg-inset">
                {c.strategy.map((f, i) => (
                  <span key={i} style={{ width: `${f}%`, backgroundColor: view.colors[i] }} />
                ))}
              </div>
              <ul className="px-2 pb-1.5 text-[11px] tabular-nums">
                {view.pa.map((p, i) => (
                  <li key={p.childId} className={cx("flex justify-between", c.strategy[i] < 0.5 && "text-muted/60")}>
                    <span className="flex items-center gap-1">
                      <span className="size-1.5 rounded-sm" style={{ background: view.colors[i] }} />
                      {p.label}
                    </span>
                    <span>
                      {Math.round(c.strategy[i])}% {evs?.[i] != null && <span className="text-muted">· {fmtBb(evs[i]!)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

type SortKey = "hand" | "range" | "ev" | "eq" | "eqr";

const SORT_KEYS: SortKey[] = ["hand", "range", "ev", "eq", "eqr"];

function asSort(v: unknown): { key: SortKey; desc: boolean } {
  const o = v as { key?: unknown; desc?: unknown } | null;
  return o && SORT_KEYS.includes(o.key as SortKey) ? { key: o.key as SortKey, desc: !!o.desc } : { key: "ev", desc: true };
}

export function SummaryTab({ view, pass }: { view: View; pass: ((c: RangeCombo) => boolean) | null }) {
  const [sort, setSort] = useLocal<{ key: SortKey; desc: boolean }>(STORE.summarySort, { key: "ev", desc: true }, asSort);
  const actor = view.stats?.players[view.stats.actor];
  const rows = useMemo(() => {
    const list = view.range
      .filter((c) => !pass || pass(c))
      .map((c) => {
        const ev = view.stats?.ev?.node[c.combo] ?? null;
        const eq = actor?.equity[c.combo] ?? null;
        const eqr = eqrOf(ev, eq, view.potBb);
        return { c, ev, eq, eqr };
      });
    const val = (r: (typeof list)[number]): number =>
      sort.key === "hand" ? GRID_HANDS.indexOf(r.c.hand) : sort.key === "range" ? r.c.reach : ((r[sort.key] as number | null) ?? -1e9);
    list.sort((a, b) => (sort.desc ? val(b) - val(a) : val(a) - val(b)));
    return list;
  }, [view, pass, sort, actor]);
  const th = (key: SortKey, label: string, right = true) => (
    <th
      className={cx("cursor-pointer px-1.5 py-1 font-medium hover:text-foreground", right && "text-right")}
      onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : true })}
    >
      {label}
      {sort.key === key ? (sort.desc ? " ↓" : " ↑") : ""}
    </th>
  );
  return (
    <table className="w-full text-[11px] tabular-nums">
      <thead className="sticky top-0 bg-surface text-muted">
        <tr>
          {th("hand", "Hand", false)}
          <th className="px-1.5 py-1 text-left font-medium">Strategy</th>
          {th("range", "Range")}
          {th("ev", "EV")}
          {th("eq", "EQ %")}
          {th("eqr", "EQR %")}
        </tr>
      </thead>
      <tbody>
        {rows.slice(0, 250).map(({ c, ev, eq, eqr }) => (
          <tr key={c.combo} className="border-t border-line">
            <td className="px-1.5 py-1">
              <Combo combo={c.combo} />
            </td>
            <td className="w-24 px-1.5">
              <div className="flex h-2.5 overflow-hidden rounded-sm bg-inset">
                {c.strategy.map((f, i) => (
                  <span key={i} style={{ width: `${f}%`, backgroundColor: view.colors[i] }} />
                ))}
              </div>
            </td>
            <td className="px-1.5 text-right">{c.reach.toFixed(2)}</td>
            <td className="px-1.5 text-right">{ev != null ? fmtBb(ev) : "–"}</td>
            <td className="px-1.5 text-right">{eq != null ? eq.toFixed(1) : "–"}</td>
            <td className="px-1.5 text-right">{eqr != null ? eqr.toFixed(0) : "–"}</td>
          </tr>
        ))}
      </tbody>
      {rows.length > 250 && (
        <tfoot>
          <tr>
            <td colSpan={6} className="px-1.5 py-2 text-muted">
              250 / {rows.length}
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

export function FiltersTab({
  view,
  sections,
  picked,
  onPick,
  suits,
  onSuits,
}: {
  view: View;
  sections: ReturnType<typeof quickSections>;
  picked: Set<string>;
  onPick: (s: Set<string>) => void;
  suits: SuitFilter;
  onSuits: (s: SuitFilter) => void;
}) {
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onPick(next);
  };
  const suitRow = (which: "high" | "low", label: string) => (
    <div className="flex items-center gap-1.5">
      <span className="w-9 text-[11px] text-muted">{label}</span>
      {(["s", "h", "d", "c"] as Suit[]).map((s) => {
        const m = suits[which][s];
        const cycle = () => {
          const marks = { ...suits[which] };
          if (!m) marks[s] = "in";
          else if (m === "in") marks[s] = "out";
          else delete marks[s];
          onSuits({ ...suits, [which]: marks });
        };
        return (
          <button
            key={s}
            type="button"
            onClick={cycle}
            title={m === "in" ? "Only (click: exclude)" : m === "out" ? "Excluded (click: any)" : "Any (click: only)"}
            className={cx(
              "flex size-7 items-center justify-center rounded-md border text-base",
              m === "in" ? "border-accent bg-accent/15" : m === "out" ? "border-red-500/50 line-through opacity-40" : "border-line",
            )}
            style={{ color: `var(--suit-${s})` }}
          >
            {SUIT_SYMBOLS[s]}
          </button>
        );
      })}
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        {suitRow("high", "High")}
        {suitRow("low", "Low")}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        {sections.map((s) => (
          <div key={s.id} className={s.id === "made" ? "row-span-2" : ""}>
            <p className="mb-1 text-[11px] font-semibold text-muted">{s.label}</p>
            {s.groups.map((g) => {
              const sum = summarize(view.range, g.test, view.len, view.stats);
              const on = picked.has(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => toggle(g.id)}
                  className={cx(
                    "mb-0.5 grid w-full grid-cols-[1fr_auto] items-center gap-x-2 rounded px-1.5 py-0.5 text-left text-[11px]",
                    on ? "bg-accent/15 font-semibold" : "hover:bg-inset",
                  )}
                >
                  <span className="truncate">{g.label}</span>
                  <span className="tabular-nums text-muted">{sum.share.toFixed(1)}%</span>
                  <span className="col-span-2 flex h-1 overflow-hidden rounded-full bg-inset">
                    {(sum.strategy ?? []).map((f, i) => (
                      <span key={i} style={{ width: `${(f * Math.min(100, sum.share * 3)) / 100}%`, backgroundColor: view.colors[i] }} />
                    ))}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export function Notes({ file, id }: { file: string; id: string }) {
  const key = STORE.notes(file, id);
  const [text, setText] = useState(() => load(key, ""));
  const timer = useRef<number | null>(null);
  return (
    <label className="block text-xs text-muted">
      <textarea
        value={text}
        rows={10}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => store(key, v), 400);
        }}
        placeholder="Notes"
        className="mt-1 block w-full rounded-md border border-line bg-transparent px-2 py-1.5 text-sm text-foreground outline-none focus:border-accent"
      />
    </label>
  );
}
