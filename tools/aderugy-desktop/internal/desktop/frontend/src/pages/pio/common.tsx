import { NO_SUITS, type SuitFilter } from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import { isCardToken, type PioNode, type PioPlayer, type PioTree } from "@/lib/solver/pio";
import { DesktopAppError } from "@/lib/solver/desktopApp";
import type { Seat } from "@/lib/solver/seats";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { cx, runoutGroupsKey } from "../pioShared";

export const STORE = {
  dir: "aderugy-desktop.pio.dir",
  file: "aderugy-desktop.pio.file",
  groups: runoutGroupsKey,
  runouts: (file: string, splitId: string, after: string) => `aderugy-desktop.pio.runouts:${file}:${splitId}:${after}`,
  notes: (file: string, id: string) => `aderugy-desktop.pio.notes:${file}:${id}`,
  tab: "aderugy-desktop.pio.tab",
  gridMode: "aderugy-desktop.pio.gridMode",
  sideTab: "aderugy-desktop.pio.sideTab",
  summarySort: "aderugy-desktop.pio.summarySort",
  curveKind: "aderugy-desktop.pio.curveKind",
};

export type Step = { id: string };

export type Seats = { OOP: Seat; IP: Seat } | null;

export type NodeData = { node: PioNode; children: PioNode[] };

export const errText = (e: unknown) => (e instanceof DesktopAppError || e instanceof Error ? e.message : String(e));

export const bb = (chips: number) => fmtBb(chips / CHIPS_PER_BB);

export function SearchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 14 14" />
    </svg>
  );
}

export function LockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-3 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" fillOpacity="0.25" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

/** Tooltip words for a node-locked decision ("" when not locked). */
export const lockNote = (n: PioNode | undefined) =>
  !n?.locked ? "" : n.locked >= 1326 ? "node-locked" : `node-locked (${n.locked} combos)`;

export type Ctx = {
  file: string;
  tree: PioTree;
  seats: Seats;
  active: boolean;
  name: (p: PioPlayer | undefined) => string;
  go: (id: string) => void;
  back: () => void;
  /** The same line with another card at the last card dealt. */
  onCard: (card: string) => void;
  /** What the study is looking at (pinned hand, filters): kept from node to node of the save. */
  focus: Focus;
  setFocus: (f: (prev: Focus) => Focus) => void;
  /** Opens the Groups window (or brings it to the front). */
  openGroups: () => void;
  groupsOpen: boolean;
  /** Opens the Spread window (or brings it to the front). */
  openSpread: () => void;
};

export type Focus = { pinned: string | null; picked: Set<string>; suits: SuitFilter };

export const NO_FOCUS: Focus = { pinned: null, picked: new Set(), suits: NO_SUITS };

export function lastCardAt(id: string): number {
  const parts = id.split(":");
  for (let i = parts.length - 1; i >= 1; i--) if (isCardToken(parts[i])) return i;
  return -1;
}
