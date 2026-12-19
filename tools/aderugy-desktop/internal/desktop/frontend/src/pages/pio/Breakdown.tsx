import { quickSections, summarize } from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import type { PioPlayer } from "@/lib/solver/pio";
import { cx } from "../pioShared";
import type { View } from "./view";

export function Breakdown({
  view,
  sections,
  picked,
  onPick,
  name,
}: {
  view: View;
  sections: ReturnType<typeof quickSections>;
  picked: Set<string>;
  onPick: (s: Set<string>) => void;
  name: (p: PioPlayer) => string;
}) {
  return (
    <div className="space-y-4">
      <table className="w-full max-w-[900px] text-xs tabular-nums">
        <thead className="text-muted">
          <tr className="text-left">
            <th className="py-1 font-medium">Category</th>
            <th className="w-[38%] py-1 font-medium">Strategy</th>
            <th className="py-1 text-right font-medium">Range %</th>
            <th className="py-1 text-right font-medium">Combos</th>
            <th className="py-1 text-right font-medium">Eq %</th>
            <th className="py-1 text-right font-medium">EV</th>
          </tr>
        </thead>
        {sections.map((s) => (
          <tbody key={s.id}>
            <tr>
              <td colSpan={6} className="pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                {s.label}
              </td>
            </tr>
            {s.groups.map((g) => {
              const sum = summarize(view.range, g.test, view.len, view.stats);
              const on = picked.has(g.id);
              return (
                <tr
                  key={g.id}
                  onClick={() => {
                    const next = new Set(picked);
                    if (on) next.delete(g.id);
                    else next.add(g.id);
                    onPick(next);
                  }}
                  className={cx("cursor-pointer border-t border-line", on ? "bg-accent/10" : "hover:bg-inset")}
                >
                  <td className="py-1.5 pr-2">{g.label}</td>
                  <td className="py-1.5 pr-3">
                    <div className="flex h-4 overflow-hidden rounded-sm bg-inset">
                      {(sum.strategy ?? []).map((f, i) => (
                        <span key={i} title={`${view.pa[i].label} ${f.toFixed(0)}%`} style={{ width: `${f}%`, backgroundColor: view.colors[i] }} />
                      ))}
                    </div>
                  </td>
                  <td className="py-1.5 text-right">{sum.share.toFixed(1)}</td>
                  <td className="py-1.5 text-right">{sum.weight.toFixed(1)}</td>
                  <td className="py-1.5 text-right">{sum.equity != null ? sum.equity.toFixed(1) : "–"}</td>
                  <td className="py-1.5 text-right">{sum.ev != null ? fmtBb(sum.ev) : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}
