/**
 * The PokerTracker 4 HUD (/poker/hud): the layout exported from PT4 and the
 * data aderugy-desktop serves from the local PT4 database.
 *
 * layout.json is generated from a .pt4hud export:
 *   python scripts/poker/pt4hud_layout.py "Cash - HUD.pt4hud" src/lib/hud/layout.json
 */

/** HUD position filter: 0 all · 1 BB · 2 SB · 3 EP · 4 MP · 5 CO · 6 BTN. */
export type HudPos = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type HudItem =
  | { t: "br" }
  | { t: "hr" }
  | { t: "text"; text: string; span?: number; align?: HudAlign }
  | {
      t: "stat";
      stat: string;
      pos: HudPos;
      /** Columns this cell spans in the group's grid (default 1). */
      span?: number;
      align?: HudAlign;
      prefix?: string;
      popup?: string;
      minSample?: number;
      color?: string;
      ranges?: [number, number, string][];
    };

export type HudAlign = "center" | "right";

export type HudGroup = {
  name: string;
  main: boolean;
  items: HudItem[];
  /** The group's popup menu in PT4 (title, group name). */
  menu?: { title: string; group: string }[];
};

export type HudLayout = { name: string; groups: HudGroup[]; customStats: string[] };

/** Per position (index = HudPos): [numerator, denominator]. */
export type StatValues = [number, number][];

export type PlayerHud = {
  id: number;
  name: string;
  site: string;
  /** Hands matching the filter. */
  hands: number;
  /** All the player's hands. */
  total: number;
  stats: Record<string, StatValues>;
  error?: string;
  ms: number;
};

export type Pt4Player = { id: number; name: string; site: string; hands: number };

export type Pt4Limit = { id: number; name: string; bb: number; currency: string; hands: number };

export type Pt4Status = {
  configured: boolean;
  connected: boolean;
  database?: string;
  error?: string;
  maxHand: number;
  /** Moves whenever a player note changes in PT4 (or is saved here). */
  notesVersion?: string;
  cachedPlayers: number;
};

export type HudFilters = {
  /** Stake ids; empty = all. */
  limits: number[];
  /** Latest N hands; 0 = all. */
  lastHands: number;
  /** Latest N days; 0 = all. */
  days: number;
};

export const NO_FILTERS: HudFilters = { limits: [], lastHands: 0, days: 0 };

/** A PokerTracker 4 player note (plain text: one line per PT4 paragraph). */
export type Pt4Note = {
  player: number;
  id: number;
  /** PT4 colour label, 0 = none. */
  color: number;
  /** PT4's date_note: the version a save must start from. */
  date: string;
  text: string;
  /** Has PT4 formatting (bold, colours…) that saving from the site drops. */
  rich: boolean;
};

/** One of PT4's auto-generated notes (read-only). */
export type Pt4AutoNote = {
  /** 1 preflop, 2 flop, 3 turn, 4 river (as far as the data shows). */
  category: number;
  /** e.g. "3Bet range {cardrange:QQ-KK,AQs+,AKo}". */
  text: string;
  /** Times it triggered. */
  count: number;
  hands: number;
  updated: string;
};

/** A cash hand from PT4 for the replayer (/pt4/hand). */
export type Pt4HandPlayer = {
  id: number;
  name: string;
  /** "BTN", "SB"… ("" if unknown). */
  position: string;
  /** PT4's 1…52 (see cardFromPt4); empty when unknown. */
  cards: number[];
  /** In money. */
  won: number;
};

export type Pt4Hand = {
  id: number;
  handNo: string;
  site: string;
  /** date_played as PT4 stores it: Paris wall time, "2026-12-09T22:20:30". */
  played: string;
  limit: string;
  bb: number;
  table: string;
  players: Pt4HandPlayer[];
  tags: { id: number; name: string; icon: string }[];
  /** The room's original hand history ("" if PT4 didn't keep it). */
  history: string;
  /** Previous / next hand at the same table (0 = none). */
  prev: number;
  next: number;
};

/** One line of the replayer's list (/pt4/hands): the hand from the user's seat. */
export type Pt4HandSummary = {
  /** The id or number it was asked by. */
  ref: string;
  id: number;
  handNo: string;
  played: string;
  limit: string;
  bb: number;
  /** "" when the user wasn't dealt in. */
  position: string;
  cards: number[];
  won: number;
  board: number[];
};
