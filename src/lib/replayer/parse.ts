/**
 * Parses a hand history as the room wrote it (PokerTracker 4 keeps the text in
 * cash_hand_histories). Written for Winamax cash games; PokerStars-style text
 * (the same grammar with "Hand #", "*** HOLE CARDS ***", "$") is read too.
 *
 * Amounts are in money, as in the text. Nothing here touches the DOM.
 */

export type Street = "preflop" | "flop" | "turn" | "river";
export const STREETS: Street[] = ["preflop", "flop", "turn", "river"];

export type HHSeat = { seat: number; name: string; stack: number };

export type HHAction =
  | { kind: "post"; street: Street; name: string; amount: number; blind: "sb" | "bb" | "ante" | "straddle" | "other" }
  | { kind: "fold" | "check"; street: Street; name: string }
  | { kind: "call" | "bet"; street: Street; name: string; amount: number; allIn: boolean }
  /** `to`: the player's whole bet on the street after the raise. */
  | { kind: "raise"; street: Street; name: string; to: number; allIn: boolean }
  /** An uncalled bet given back. */
  | { kind: "return"; street: Street; name: string; amount: number }
  | { kind: "show"; street: Street; name: string; cards: string[] }
  | { kind: "muck"; street: Street; name: string }
  | { kind: "collect"; street: Street; name: string; amount: number };

export type ParsedHand = {
  site: string;
  handId: string;
  /** "0.25€/0.50€" as written. */
  stakes: string;
  sb: number;
  bb: number;
  /** "€", "$"… ("" if none). */
  currency: string;
  /** The date as written in the first line. */
  date: string;
  table: string;
  maxSeats: number;
  button: number | null;
  seats: HHSeat[];
  hero: string | null;
  heroCards: string[];
  actions: HHAction[];
  /** Up to five cards. */
  board: string[];
  totalPot: number | null;
  rake: number | null;
};

/** "1,234.50€" → 1234.5; "0,50 €" → 0.5. NaN when there is no number. */
export function parseMoney(s: string): number {
  let t = s.replace(/[^\d.,-]/g, "");
  if (t.includes(".") && t.includes(",")) t = t.replace(/,/g, "");
  else if (/,\d{1,2}$/.test(t)) t = t.replace(",", ".");
  else t = t.replace(/,/g, "");
  return t === "" ? NaN : Number(t);
}

const CARD = /^[2-9TJQKA][cdhs]$/;

function cards(s: string): string[] {
  return s
    .trim()
    .split(/\s+/)
    .map((c) => (c.length === 3 && c.startsWith("10") ? `T${c[2]}` : c))
    .filter((c) => CARD.test(c));
}

const STREET_MARK = /^\*\*\*\s*(.+?)\s*\*\*\*(.*)$/;
const ALL_IN = /\s+and is all-in\s*$|\s+\(all-in\)\s*$/i;

/** Thrown when the text is not a hand history this parser reads. */
export class ParseError extends Error {}

export function parseHandHistory(text: string): ParsedHand {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd());
  const first = lines.find((l) => l.trim() !== "") ?? "";
  if (!first) throw new ParseError("empty hand history");

  const site = /^Winamax/i.test(first) ? "Winamax" : /^PokerStars/i.test(first) ? "PokerStars" : first.split(/\s+/)[0];
  const handId = first.match(/HandId:\s*#?([\w-]+)/i)?.[1] ?? first.match(/Hand\s*#\s*([\w-]+)/i)?.[1] ?? "";
  const stakesRaw = first.match(/\(([^()]*?\d[^()]*?\/[^()]*?\d[^()]*?)\)/)?.[1] ?? "";
  const [sbRaw = "", bbRaw = ""] = stakesRaw.split("/");
  const currency = stakesRaw.match(/[€$£]/)?.[0] ?? (/\bUSD\b/.test(stakesRaw) ? "$" : /\bEUR\b/.test(stakesRaw) ? "€" : "");
  const date = first.match(/(\d{4}\/\d{2}\/\d{2}\s+\d{1,2}:\d{2}:\d{2}(?:\s+[A-Z]{2,4})?)/)?.[1] ?? "";

  const out: ParsedHand = {
    site,
    handId,
    stakes: stakesRaw.replace(/\s*(USD|EUR)\s*$/, ""),
    sb: parseMoney(sbRaw) || 0,
    bb: parseMoney(bbRaw) || 0,
    currency,
    date,
    table: "",
    maxSeats: 0,
    button: null,
    seats: [],
    hero: null,
    heroCards: [],
    actions: [],
    board: [],
    totalPot: null,
    rake: null,
  };

  let street: Street = "preflop";
  let section: "setup" | "play" | "showdown" | "summary" = "setup";
  // Longest names first, so "Bob 2" isn't read as "Bob".
  let names: string[] = [];
  const who = (line: string): [string, string] | null => {
    for (const n of names) {
      if (line.startsWith(n + ": ")) return [n, line.slice(n.length + 2)];
      if (line.startsWith(n + " ")) return [n, line.slice(n.length + 1)];
    }
    return null;
  };

  for (const raw of lines.slice(lines.indexOf(first) + 1)) {
    const line = raw.trim();
    if (!line) continue;

    const mark = line.match(STREET_MARK);
    if (mark) {
      const tag = mark[1].toUpperCase();
      const groups = [...mark[2].matchAll(/\[([^\]]*)\]/g)].map((g) => cards(g[1]));
      const fresh = groups.length ? groups[groups.length - 1] : [];
      if (tag === "FLOP") {
        street = "flop";
        out.board = fresh.slice(0, 3);
      } else if (tag === "TURN" || tag === "RIVER") {
        street = tag === "TURN" ? "turn" : "river";
        const all = groups.flat();
        out.board = all.length >= (street === "turn" ? 4 : 5) ? all.slice(0, street === "turn" ? 4 : 5) : [...out.board, ...fresh].slice(0, 5);
      } else if (/SHOW ?DOWN/.test(tag)) {
        section = "showdown";
      } else if (tag === "SUMMARY") {
        section = "summary";
      } else {
        // ANTE/BLINDS, PRE-FLOP, HOLE CARDS
        if (/PRE-?FLOP|HOLE CARDS/.test(tag)) street = "preflop";
        if (section === "setup") section = "play";
      }
      continue;
    }

    if (section === "setup") {
      const table = line.match(/^Table:?\s*'([^']+)'\s*(?:(\d+)-max)?.*?(?:Seat\s*#(\d+)\s+is the button)?$/i);
      if (table) {
        out.table = table[1];
        if (table[2]) out.maxSeats = Number(table[2]);
        if (table[3]) out.button = Number(table[3]);
        continue;
      }
      const seat = line.match(/^Seat\s+(\d+):\s+(.+?)\s+\(([^()]*\d[^()]*)\)(.*)$/);
      if (seat) {
        const stack = parseMoney(seat[3].split(/,\s|\sin chips/)[0]);
        out.seats.push({ seat: Number(seat[1]), name: seat[2], stack: Number.isFinite(stack) ? stack : 0 });
        names = out.seats.map((s) => s.name).sort((a, b) => b.length - a.length);
        continue;
      }
    }

    if (section === "summary") {
      const pot = line.match(/^Total pot\s+([^|]+?)(?:\s*\|\s*(?:Rake\s+(.+)|No rake))?\s*$/i);
      if (pot) {
        out.totalPot = parseMoney(pot[1]);
        out.rake = pot[2] ? parseMoney(pot[2]) : 0;
        continue;
      }
      const board = line.match(/^Board:?\s*\[([^\]]*)\]/i);
      if (board && cards(board[1]).length > out.board.length) out.board = cards(board[1]).slice(0, 5);
      continue;
    }

    const dealt = line.match(/^Dealt to\s+(.+?)\s+\[([^\]]+)\]/);
    if (dealt) {
      out.hero = dealt[1];
      out.heroCards = cards(dealt[2]);
      continue;
    }

    const uncalled = line.match(/^Uncalled bet\s*\(([^)]+)\)\s*returned to\s+(.+)$/i);
    if (uncalled) {
      out.actions.push({ kind: "return", street, name: uncalled[2].trim(), amount: parseMoney(uncalled[1]) });
      continue;
    }

    const w = who(line);
    if (!w) continue;
    const [name, rest0] = w;
    const allIn = ALL_IN.test(rest0);
    const rest = rest0.replace(ALL_IN, "").trim();
    let m: RegExpMatchArray | null;

    if ((m = rest.match(/^posts\s+(small blind|big blind|small & big blinds|the ante|ante|straddle|dead blind|.+?)\s+(\S+.*)$/i))) {
      const k = m[1].toLowerCase();
      const blind = k === "small blind" ? "sb" : k === "big blind" || k === "small & big blinds" ? "bb" : k.includes("ante") ? "ante" : k === "straddle" ? "straddle" : "other";
      out.actions.push({ kind: "post", street, name, amount: parseMoney(m[2]), blind });
    } else if (/^folds\b/i.test(rest)) {
      out.actions.push({ kind: "fold", street, name });
    } else if (/^checks\b/i.test(rest)) {
      out.actions.push({ kind: "check", street, name });
    } else if ((m = rest.match(/^calls\s+(.+)$/i))) {
      out.actions.push({ kind: "call", street, name, amount: parseMoney(m[1]), allIn });
    } else if ((m = rest.match(/^bets\s+(.+)$/i))) {
      out.actions.push({ kind: "bet", street, name, amount: parseMoney(m[1]), allIn });
    } else if ((m = rest.match(/^raises\s+(?:(.+?)\s+)?to\s+(.+)$/i))) {
      out.actions.push({ kind: "raise", street, name, to: parseMoney(m[2]), allIn });
    } else if ((m = rest.match(/^(?:shows|showed)\s+\[([^\]]+)\]/i))) {
      out.actions.push({ kind: "show", street, name, cards: cards(m[1]) });
    } else if (/^(mucks|doesn't show|does not show)/i.test(rest)) {
      out.actions.push({ kind: "muck", street, name });
    } else if ((m = rest.match(/^collected\s+(.+?)\s+from\b/i))) {
      out.actions.push({ kind: "collect", street, name, amount: parseMoney(m[1]) });
    }
  }

  if (out.seats.length === 0) throw new ParseError("no seats in the hand history");
  if (!out.maxSeats) out.maxSeats = Math.max(...out.seats.map((s) => s.seat), out.seats.length);
  return out;
}
