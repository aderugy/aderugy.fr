"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  CRAM_FOCUS,
  CRAM_FOCUS_LABELS,
  CRAM_LIMIT_MAX,
  CRAM_ORDER_LABELS,
  CRAM_ORDERS,
  DEFAULT_CRAM,
  cramQuery,
  type CramFocus,
  type CramOrder,
} from "@/lib/flashcards/cram";

/**
 * Start a cram session over a deck subtree and/or a tag (or everything):
 * which cards, in what order, how many. No daily limit applies and nothing is
 * rescheduled; missed cards come back a few cards later until known.
 */
export function CramForm({ deckId = null, tag = null, compact = false }: { deckId?: string | null; tag?: string | null; compact?: boolean }) {
  const router = useRouter();
  const [focus, setFocus] = useState<CramFocus>(DEFAULT_CRAM.focus);
  const [order, setOrder] = useState<CramOrder>(DEFAULT_CRAM.order);
  const [limit, setLimit] = useState("");

  const start = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(limit, 10);
    router.push(`/flashcards/review?${cramQuery({ deckId, tag, focus, order, limit: Number.isFinite(n) && n > 0 ? n : 0 })}`);
  };

  const field = "rounded-md border border-line bg-surface px-2 py-1.5";
  return (
    <form onSubmit={start} className={`flex flex-wrap items-center gap-2 text-sm ${compact ? "" : "rounded-lg border border-line bg-surface p-3"}`}>
      {!compact && <span className="w-full font-medium">Mode Mobutu</span>}
      <select aria-label="Cards" value={focus} onChange={(e) => setFocus(e.target.value as CramFocus)} className={field}>
        {CRAM_FOCUS.map((f) => (
          <option key={f} value={f}>
            {CRAM_FOCUS_LABELS[f]}
          </option>
        ))}
      </select>
      <select aria-label="Order" value={order} onChange={(e) => setOrder(e.target.value as CramOrder)} className={field}>
        {CRAM_ORDERS.map((o) => (
          <option key={o} value={o}>
            {CRAM_ORDER_LABELS[o]}
          </option>
        ))}
      </select>
      <input
        aria-label="How many cards"
        type="number"
        min={1}
        max={CRAM_LIMIT_MAX}
        placeholder="All"
        value={limit}
        onChange={(e) => setLimit(e.target.value)}
        className={`${field} w-20`}
      />
      <button type="submit" className="rounded-md bg-accent px-3 py-1.5 text-white">
        Mobutu
      </button>
      {!compact && <p className="w-full text-xs text-muted">No limit, nothing rescheduled. Missed cards come back a few cards later until you know them.</p>}
    </form>
  );
}
