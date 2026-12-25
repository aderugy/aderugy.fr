/**
 * Training on PioSOLVER saves: groups of saves and their results. The hands
 * themselves are played by the site's `lib/trainer/pioHand`, exported again
 * here. The page is `pages/Trainer.tsx`.
 */

import { DECK } from "@/lib/solver/cards";
import { baseName, type HeroSide, NO_TALLY, type Streets, sumTally, type Tally } from "@/lib/trainer/pioHand";

export * from "@/lib/trainer/pioHand";
export { fileBag } from "@/lib/trainer/deal";

/* ---------------------------------------------------------------- groups */

/** A save, or a folder standing for every save below it (new ones included). */
export type Member = { kind: "dir" | "cfr"; path: string };

export type Group = {
  id: string;
  name: string;
  members: Member[];
  hero: HeroSide;
  streets: Streets;
  /** Tables played at once. */
  tables: number;
  /** The turns sent to the phone with every board, and those of the boards that have their own. */
  turns: string[];
  ownTurns: Record<string, string[]>;
};

export const TABLES = [1, 2, 3, 4];

export function newGroup(name: string): Group {
  return { id: crypto.randomUUID(), name, members: [], hero: "both", streets: "all", tables: 1, turns: [], ownTurns: {} };
}

const DECK_ORDER = new Map(DECK.map((c, i) => [c, i]));

/** Cards of the deck, once each, high ones first. */
export function cleanCards(raw: unknown): string[] {
  const cards = Array.isArray(raw) ? raw.filter((c): c is string => DECK_ORDER.has(c)) : [];
  return [...new Set(cards)].sort((a, b) => DECK_ORDER.get(a)! - DECK_ORDER.get(b)!);
}

/** The cards named in a save's file name: its board (none when it names none). */
export function boardOf(file: string): string[] {
  const m = /(?:(?<![A-Za-z0-9])|^)(?:[2-9TJQKA][cdhs][ _-]?){3,5}(?![A-Za-z0-9])/.exec(baseName(file));
  const cards = m?.[0].match(/[2-9TJQKA][cdhs]/g) ?? [];
  return new Set(cards).size === cards.length ? cards : [];
}

/** The turns a save goes to the phone with. */
export const turnsOf = (g: Group, file: string, board = boardOf(file)): string[] => (g.ownTurns[file] ?? g.turns).filter((c) => !board.includes(c));

/** Groups as stored, whatever is in there. */
export function parseGroups(raw: unknown): Group[] {
  if (!Array.isArray(raw)) return [];
  // `oneStreet`: groups stored before there was a choice of streets.
  return raw.flatMap((g: (Partial<Group> & { oneStreet?: boolean }) | null) => {
    if (!g || typeof g.id !== "string" || typeof g.name !== "string") return [];
    const members = (Array.isArray(g.members) ? g.members : []).filter(
      (m) => m && (m.kind === "dir" || m.kind === "cfr") && typeof m.path === "string",
    );
    return [
      {
        id: g.id,
        name: g.name,
        members,
        hero: g.hero === "OOP" || g.hero === "IP" ? g.hero : "both",
        streets: g.streets === "turn" || g.streets === "one" || g.streets === "all" ? g.streets : g.oneStreet === true ? "one" : "all",
        tables: TABLES.includes(g.tables as number) ? (g.tables as number) : 1,
        turns: cleanCards(g.turns),
        ownTurns: Object.fromEntries(Object.entries(g.ownTurns && typeof g.ownTurns === "object" ? g.ownTurns : {}).map(([f, c]) => [f, cleanCards(c)])),
      } satisfies Group,
    ];
  });
}

/** Is `path` in the group, by itself or through a folder above it? */
export function covered(members: Member[], path: string): "own" | "folder" | null {
  if (members.some((m) => m.path === path)) return "own";
  return members.some((m) => m.kind === "dir" && path.startsWith(`${m.path}/`)) ? "folder" : null;
}

/** Adds a save or a folder; a folder takes in what was already listed below it. */
export function addMember(members: Member[], m: Member): Member[] {
  if (covered(members, m.path)) return members;
  const kept = m.kind === "dir" ? members.filter((x) => !x.path.startsWith(`${m.path}/`)) : members;
  return [...kept, m];
}

type Listing = (dir: string) => Promise<{ entries: { path: string; kind: "dir" | "cfr" }[] }>;

const MAX_DIRS = 500;

/** Every save of the group, folders read now. A folder that is gone is reported, not fatal. */
export async function expand(members: Member[], list: Listing): Promise<{ files: string[]; missing: string[] }> {
  const files = new Set(members.filter((m) => m.kind === "cfr").map((m) => m.path));
  const missing: string[] = [];
  const own = new Set(members.filter((m) => m.kind === "dir").map((m) => m.path));
  const queue = [...own];
  for (let i = 0; i < queue.length && i < MAX_DIRS; i++) {
    try {
      for (const e of (await list(queue[i])).entries) {
        if (e.kind === "cfr") files.add(e.path);
        else if (!queue.includes(e.path)) queue.push(e.path);
      }
    } catch {
      if (!own.has(queue[i])) continue;
      missing.push(queue[i]);
    }
  }
  return { files: [...files], missing };
}

/* ----------------------------------------------------------------- stats */

export type GroupStats = {
  total: Tally;
  files: Record<string, Tally>;
  /** Most recent first. */
  sessions: { id: string; at: string; tally: Tally }[];
};

export const NO_STATS: GroupStats = { total: NO_TALLY, files: {}, sessions: [] };

const MAX_SESSIONS = 50;

export function parseStats(raw: unknown): GroupStats {
  const s = raw as Partial<GroupStats> | null;
  if (!s || typeof s !== "object" || !s.total) return NO_STATS;
  return { total: { ...NO_TALLY, ...s.total }, files: s.files ?? {}, sessions: Array.isArray(s.sessions) ? s.sessions : [] };
}

export function addToStats(s: GroupStats, session: { id: string; at: string }, file: string, t: Tally): GroupStats {
  const cur = s.sessions.find((x) => x.id === session.id);
  const sessions = cur
    ? s.sessions.map((x) => (x === cur ? { ...x, tally: sumTally(x.tally, t) } : x))
    : [{ ...session, tally: t }, ...s.sessions].slice(0, MAX_SESSIONS);
  return {
    total: sumTally(s.total, t),
    files: { ...s.files, [file]: sumTally({ ...NO_TALLY, ...s.files[file] }, t) },
    sessions,
  };
}
