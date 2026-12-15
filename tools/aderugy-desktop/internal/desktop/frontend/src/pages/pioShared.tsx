/** Pieces of the Pio page shared with its second windows (Spread). */

import { useCallback, useEffect, useState } from "react";
import { SUIT_COLORS, SUIT_SYMBOLS, cardRank, cardSuit, comboCards, type Suit } from "@/lib/solver/cards";
import { load, store } from "../api";

/** Where a split's runout groups are kept (the Turns / Groups reports). */
export const runoutGroupsKey = (file: string, splitId: string) => `aderugy-desktop.pio.groups:${file}:${splitId}`;

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

/** Sent when a useLocal value changes, so that every view of its key follows. */
export const LOCAL_EVENT = "pio-local";

export function useLocal<T>(key: string, fallback: T, parse: (raw: unknown) => T): [T, (next: T) => void] {
  const [state, setState] = useState<{ key: string; value: T }>(() => ({ key, value: parse(load(key, fallback)) }));
  const value = state.key === key ? state.value : parse(load(key, fallback));
  const set = useCallback(
    (next: T) => {
      setState({ key, value: next });
      store(key, next);
      window.dispatchEvent(new CustomEvent(LOCAL_EVENT, { detail: { key, value: next } }));
    },
    [key],
  );
  // Other views of the same key (the Groups window and the deal) follow.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ key: string; value: T }>).detail;
      if (d.key === key) setState((s) => (s.key === key && s.value === d.value ? s : { key, value: d.value }));
    };
    window.addEventListener(LOCAL_EVENT, on);
    return () => window.removeEventListener(LOCAL_EVENT, on);
  }, [key]);
  return [value, set];
}

/** A small inline card: rank + suit symbol in the 4-colour deck. */
export function Card({ card, big = false }: { card: string; big?: boolean }) {
  const s = cardSuit(card) as Suit;
  return (
    <span
      className={cx(
        "inline-flex items-center justify-center rounded-[4px] font-bold leading-none text-white shadow-sm",
        big ? "h-8 w-6 text-sm" : "h-5 w-4 text-[11px]",
      )}
      style={{ backgroundColor: SUIT_COLORS[s] === "#1a1a19" ? "#3f3f46" : SUIT_COLORS[s] }}
    >
      {cardRank(card)}
    </span>
  );
}

export function Combo({ combo }: { combo: string }) {
  const [a, b] = comboCards(combo);
  return (
    <span className="inline-flex gap-px font-semibold tabular-nums">
      {[a, b].map((c) => (
        <span key={c} style={{ color: `var(--suit-${cardSuit(c)})` }}>
          {cardRank(c)}
          {SUIT_SYMBOLS[cardSuit(c) as Suit]}
        </span>
      ))}
    </span>
  );
}
