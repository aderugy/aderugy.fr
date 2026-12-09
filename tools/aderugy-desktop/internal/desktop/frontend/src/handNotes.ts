/**
 * Hands noted during a session (Hands page): exact hole cards and the time,
 * found again in PokerTracker 4 afterwards. Kept in this window's storage
 * only. No DOM here.
 */

/** PT4's card number, 1…52: rank + 13 × suit, rank 1 = 2 … 13 = A, suits c d h s. */
const PT4_RANKS = "23456789TJQKA";
const PT4_SUITS = "cdhs";

export function pt4Card(card: string): number | null {
  const r = PT4_RANKS.indexOf(card[0]?.toUpperCase() ?? "");
  const s = PT4_SUITS.indexOf(card[1]?.toLowerCase() ?? "");
  if (card.length !== 2 || r < 0 || s < 0) return null;
  return r + 1 + 13 * s;
}

export function fromPt4Card(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 52) return "??";
  return PT4_RANKS[(n - 1) % 13] + PT4_SUITS[Math.floor((n - 1) / 13)];
}

/**
 * Two exact cards from what was typed: "AhKd", "ah kd", "Ah Kd", "Ah,Kd".
 * Returns them higher rank first (as "AhKd"), or null when it isn't two
 * different, valid cards.
 */
export function parseHoleCards(text: string): [string, string] | null {
  const s = text.replace(/[\s,;/-]+/g, "");
  if (s.length !== 4) return null;
  const a = norm(s.slice(0, 2));
  const b = norm(s.slice(2, 4));
  if (!a || !b || a === b) return null;
  return orderCards(a, b);
}

function norm(c: string): string | null {
  const n = pt4Card(c);
  return n === null ? null : fromPt4Card(n);
}

/** Higher rank first, spades → clubs on a pair. */
export function orderCards(a: string, b: string): [string, string] {
  const ra = PT4_RANKS.indexOf(a[0]);
  const rb = PT4_RANKS.indexOf(b[0]);
  if (ra !== rb) return ra > rb ? [a, b] : [b, a];
  return PT4_SUITS.indexOf(a[1]) >= PT4_SUITS.indexOf(b[1]) ? [a, b] : [b, a];
}

/** "2026-12-09T22:20:30": local wall time, as PT4 stores date_played. */
export function wallTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export type NotedHand = {
  id: string;
  cards: [string, string];
  /** When it was noted, wall time. */
  at: string;
  note: string;
  /** The PT4 hand picked for it (id_hand), once reviewed. */
  hand?: number;
};

export type FoundHand = {
  id: number;
  handNo: string;
  played: string;
  limit: string;
  bb: number;
  table: string;
  player: string;
  position: string;
  cards: [number, number];
  won: number;
  tags: number[];
};

export type HandTag = { id: number; name: string; icon: string };

/** "+3 min", "−1 h 05" : how far a hand was played from its note. */
export function offset(noted: string, played: string): string {
  const s = Math.round((Date.parse(played) - Date.parse(noted)) / 1000);
  const sign = s < 0 ? "−" : "+";
  const m = Math.round(Math.abs(s) / 60);
  if (m < 1) return `${sign}${Math.abs(s)} s`;
  if (m < 60) return `${sign}${m} min`;
  return `${sign}${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

/** Colour of a PT4 tag icon ("tag_blue.png" → a CSS colour). */
export function tagColor(icon: string): string {
  const m = /tag_([a-z]+)/.exec(icon)?.[1] ?? "";
  const colors: Record<string, string> = {
    blue: "#1c7ed6",
    green: "#2f9e44",
    yellow: "#f08c00",
    red: "#e03131",
    orange: "#e8590c",
    pink: "#d6336c",
  };
  return colors[m] ?? "var(--muted)";
}
