"use client";

import type { ReactNode } from "react";
import { BoardCards } from "@/components/poker/trainer/Cards";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";
import { BandBar, fmt } from "@/components/poker/trainer/parts";
import { comboCards } from "@/lib/solver/cards";
import { totalPot } from "@/lib/solver/gameState";
import { type Ask, evLoss, type PioHand } from "@/lib/trainer/pioHand";
import { normalize } from "@/lib/trainer/score";
import { GRADE_LABELS } from "@/lib/trainer/types";

/** An answer against the solver, for hero's combo: grade, EV lost, frequencies and EVs. */
export function AnswerNumbers({ hand, d, onHover, children }: { hand: PioHand; d: Ask; onHover?: (action: number | null) => void; children?: ReactNode }) {
  const scored = d.scored;
  if (!scored) return null;
  const freqs = normalize(d.vector) ?? [];
  const lost = evLoss(d);
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2 text-sm">
        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${GRADE_STYLES[scored.grade]}`}>{GRADE_LABELS[scored.grade]}</span>
        {hand.combo && <BoardCards cards={[...comboCards(hand.combo)]} size="xs" />}
        {lost != null && (
          <span className="tabular-nums text-muted" title={`Against the best action · pot ${fmt(totalPot(d.state))} bb`}>
            {lost < 0.005 ? "no EV lost" : `−${lost.toFixed(2)} bb`}
          </span>
        )}
        {children}
      </div>
      <BandBar vector={d.vector} colors={d.actions.map((a) => a.color)} labels={d.actions.map((a) => a.label)} rng={d.rng} />
      <table className="w-full text-xs tabular-nums">
        <thead className="text-muted">
          <tr>
            <th />
            <th className="text-right font-normal">Freq</th>
            <th className="text-right font-normal">EV (bb)</th>
          </tr>
        </thead>
        <tbody onPointerLeave={() => onHover?.(null)}>
          {d.actions.map((a, i) => (
            <tr key={a.id} onPointerEnter={() => onHover?.(i)} className={i === scored.expectedIndex ? "font-semibold" : ""}>
              <td className="py-0.5">
                <span className="mr-1.5 inline-block size-2.5 rounded-sm align-middle" style={{ backgroundColor: a.color }} />
                {a.label}
                {i === d.chosenIndex && <span className={`ml-1.5 font-normal ${i === scored.expectedIndex ? "text-emerald-600" : "text-red-500"}`}>you</span>}
              </td>
              <td className="text-right">{fmt(Math.round((freqs[i] ?? 0) * 10) / 10)}%</td>
              <td className="text-right">{d.evs[i] == null ? "—" : d.evs[i]!.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
