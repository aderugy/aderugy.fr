import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RunoutReportCompact, RunoutReportView } from "@/components/poker/RunoutReport";
import { curvePoints } from "@/components/poker/StatsGraph";
import { formatFrequency } from "@/components/poker/format";
import {
  GRID_HANDS,
  RANKS,
  SUITS,
  SUIT_COLORS,
  SUIT_SYMBOLS,
  comboBlocked,
  liveCombos,
  type Suit,
} from "@/lib/solver/cards";
import {
  bothFilters,
  groupFilter,
  quickSections,
  rangeCombos,
  suitFilter,
  summarize,
  NO_SUITS,
  type RangeCombo,
  type SuitFilter,
} from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import {
  isCardToken,
  pioActions,
  pioStats,
  pioWeights,
  seatsFromPath,
  streetStartId,
  toStrategyActions,
  type PioAction,
  type PioDecision,
  type PioNode,
  type PioPlayer,
  type PioTree,
} from "@/lib/solver/pio";
import { asRunoutGroups, keepReport, keptReport, runoutReport, type RunoutGroup, type RunoutReport } from "@/lib/solver/runouts";
import { desktopApp, DesktopAppError, type PioFileEntry } from "@/lib/solver/desktopApp";
import { POSTFLOP_ORDER, type Seat } from "@/lib/solver/seats";
import { globalFrequencies } from "@/lib/solver/strategy";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import type { StrategyStats } from "@/lib/solver/types";
import { load, store } from "../api";
import { Popout } from "../popout";
import { Card, Combo, cx, runoutGroupsKey, typing, useLocal } from "./pioShared";
import { SpreadWindow } from "./PioSpread";
import { BUCKET, bucketOf, equityCdf, equityDensity } from "../equityBuckets";

const STORE = {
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

type Step = { id: string };
type Seats = { OOP: Seat; IP: Seat } | null;
type NodeData = { node: PioNode; children: PioNode[] };

const errText = (e: unknown) => (e instanceof DesktopAppError || e instanceof Error ? e.message : String(e));
const bb = (chips: number) => fmtBb(chips / CHIPS_PER_BB);

/* ================================================================ page */

/**
 * Browse PioSOLVER saves from the solves folder and study a save's tree, in
 * GTO Wizard's layout: one bar holds the line (it unfolds on hover to every
 * option of every decision and every card), the grid sits in four tabs
 * (Strategy + EV, Ranges, Breakdown, the report on every turn / river, loaded
 * on its own), and the right column has the options, then Hands, Summary,
 * Filters and notes. The saves list is a drawer, opened from the bar.
 * Runout groups and notes stay on this computer (localStorage, per save and node).
 */
export function PioPage({ active }: { active: boolean }) {
  const [dir, setDir] = useState(() => load(STORE.dir, ""));
  const [file, setFile] = useState<string | null>(() => load(STORE.file, null));
  const [side, setSide] = useState(false);
  // Why the last save could not be opened (shown above the saves list).
  const [lost, setLost] = useState<string | null>(null);
  const openDir = useCallback((d: string) => {
    setDir(d);
    store(STORE.dir, d);
  }, []);
  const openFile = useCallback((f: string) => {
    setFile(f);
    store(STORE.file, f);
    setSide(false);
    setLost(null);
  }, []);
  // The save is gone (moved, renamed, deleted) or no longer allowed: forget
  // it, so the page opens on the saves list instead of the error.
  const dropFile = useCallback((f: string, why: string) => {
    setFile((cur) => (cur === f ? null : cur));
    if (load<string | null>(STORE.file, null) === f) store(STORE.file, null);
    setLost(`${f.replace(/\.cfr$/i, "")}: ${why}`);
  }, []);
  const toggleSide = () => setSide(!side);

  return (
    <div className="relative flex h-full min-h-0">
      {(side || !file) && (
        <>
          {file && <div className="absolute inset-0 z-30 bg-black/20" onClick={() => setSide(false)} />}
          <aside
            className={cx(
              "flex w-60 shrink-0 flex-col border-r border-line bg-background",
              file && "absolute inset-y-0 left-0 z-40 shadow-xl",
            )}
          >
            <FileBrowser active={active} dir={dir} file={file} onDir={openDir} onFile={openFile} />
          </aside>
        </>
      )}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {file ? (
          <SaveView key={file} file={file} active={active} side={side} onSide={toggleSide} onGone={dropFile} />
        ) : (
          <div className="p-5 text-sm">
            {lost && (
              <p className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2" title="It was moved, renamed or deleted">
                Couldn't open {lost}
              </p>
            )}
            <p className="text-muted">Pick a save on the left.</p>
          </div>
        )}
      </main>
    </div>
  );
}

function FileBrowser({
  active,
  dir,
  file,
  onDir,
  onFile,
}: {
  active: boolean;
  dir: string;
  file: string | null;
  onDir: (d: string) => void;
  onFile: (f: string) => void;
}) {
  const [entries, setEntries] = useState<PioFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    if (!active) return;
    let stop = false;
    setEntries(null);
    desktopApp
      .files(dir)
      .then((r) => !stop && (setEntries(r.entries), setError(null)))
      .catch((e) => {
        if (stop) return;
        setError(errText(e));
        setEntries([]);
        if (dir) onDir("");
      });
    return () => {
      stop = true;
    };
  }, [active, dir, onDir]);
  const parts = dir ? dir.split("/") : [];
  const q = filter.trim().toLowerCase();
  const shown = q ? entries?.filter((e) => e.name.toLowerCase().includes(q)) : entries;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2 text-xs">
        <button type="button" onClick={() => onDir("")} className="font-medium hover:text-accent">
          Solves
        </button>
        {parts.map((p, i) => (
          <span key={i} className="flex items-center gap-1">
            <span className="text-muted">/</span>
            <button type="button" onClick={() => onDir(parts.slice(0, i + 1).join("/"))} className="hover:text-accent">
              {p}
            </button>
          </span>
        ))}
      </div>
      <div className="border-b border-line px-2 py-1.5">
        <label className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-muted focus-within:border-accent">
          <SearchIcon />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search"
            title="Board, position… (Kh7, BTN)"
            className="w-full bg-transparent text-xs text-foreground outline-none"
          />
        </label>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && <li className="px-2 py-1 text-xs text-red-500">{error}</li>}
        {entries === null && <li className="px-2 py-1 text-xs text-muted">Loading…</li>}
        {shown?.map((e) => (
          <li key={e.path}>
            <button
              type="button"
              onClick={() => (e.kind === "dir" ? onDir(e.path) : onFile(e.path))}
              className={cx(
                "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm",
                e.path === file ? "bg-accent/15 font-medium" : "hover:bg-inset",
              )}
            >
              <span className="w-4 shrink-0 text-center text-xs text-muted">{e.kind === "dir" ? "▸" : "◆"}</span>
              <span className="truncate">{e.kind === "dir" ? e.name : e.name.replace(/\.cfr$/i, "")}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function SearchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 14 14" />
    </svg>
  );
}

function LockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-3 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" fillOpacity="0.25" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

/** Tooltip words for a node-locked decision ("" when not locked). */
const lockNote = (n: PioNode | undefined) =>
  !n?.locked ? "" : n.locked >= 1326 ? "node-locked" : `node-locked (${n.locked} combos)`;

/* ================================================================ save */

type Ctx = {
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

type Focus = { pinned: string | null; picked: Set<string>; suits: SuitFilter };
const NO_FOCUS: Focus = { pinned: null, picked: new Set(), suits: NO_SUITS };

function lastCardAt(id: string): number {
  const parts = id.split(":");
  for (let i = parts.length - 1; i >= 1; i--) if (isCardToken(parts[i])) return i;
  return -1;
}

/** Nodes of the line (and their street starts), fetched once each. */
function useNodes(file: string, ids: string[]): { nodes: Map<string, NodeData>; errors: Map<string, string>; retry: () => void } {
  const cache = useRef(new Map<string, NodeData>());
  const errors = useRef(new Map<string, string>());
  const pending = useRef(new Set<string>());
  const [tick, bump] = useState(0);
  const key = ids.join("|");
  useEffect(() => {
    const want = new Set<string>();
    for (const id of ids) {
      want.add(id);
      want.add(streetStartId(id));
    }
    for (const id of want) {
      if (cache.current.has(id) || errors.current.has(id) || pending.current.has(id)) continue;
      pending.current.add(id);
      desktopApp
        .node(file, id)
        .then((n) => cache.current.set(id, { node: n.node, children: n.children }))
        .catch((e) => errors.current.set(id, errText(e)))
        .finally(() => {
          pending.current.delete(id);
          bump((x) => x + 1);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, key, tick]);
  const retry = useCallback(() => {
    errors.current.clear();
    bump((x) => x + 1);
  }, []);
  return { nodes: cache.current, errors: errors.current, retry };
}

/** Errors that mean the save itself can't be opened any more (not a solver hiccup). */
const GONE = new Set(["not_found", "forbidden_path", "not_cfr"]);

function SaveView({
  file,
  active,
  side,
  onSide,
  onGone,
}: {
  file: string;
  active: boolean;
  side: boolean;
  onSide: () => void;
  onGone: (file: string, why: string) => void;
}) {
  const [tree, setTree] = useState<PioTree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The path walked, and how much of it is the line studied: stepping back
  // keeps the rest as a ghost, to step forward again along it.
  const [nav, setNav] = useState<{ path: Step[]; depth: number }>({ path: [], depth: 0 });
  const [focus, setFocus] = useState<Focus>(NO_FOCUS);
  // The Groups window: open, and a counter to bring it to the front.
  const [groupsWin, setGroupsWin] = useState<{ open: boolean; raise: number }>({ open: false, raise: 0 });
  const openGroups = useCallback(() => setGroupsWin((g) => ({ open: true, raise: g.open ? g.raise + 1 : g.raise })), []);
  const closeGroups = useCallback(() => setGroupsWin((g) => ({ ...g, open: false })), []);
  // The Spread window, the same way.
  const [spreadWin, setSpreadWin] = useState<{ open: boolean; raise: number }>({ open: false, raise: 0 });
  const openSpread = useCallback(() => setSpreadWin((g) => ({ open: true, raise: g.open ? g.raise + 1 : g.raise })), []);
  const closeSpread = useCallback(() => setSpreadWin((g) => ({ ...g, open: false })), []);
  const line = useMemo(() => nav.path.slice(0, nav.depth), [nav]);
  const ghost = useMemo(() => nav.path.slice(nav.depth), [nav]);
  /** Makes `next` the line, keeping the ghost when `next` follows the path. */
  const setLine = useCallback((f: (l: Step[]) => Step[]) => {
    setNav(({ path, depth }) => {
      const next = f(path.slice(0, depth));
      const onPath = next.length <= path.length && next.every((s, i) => s.id === path[i].id);
      return onPath ? { path, depth: next.length } : { path: next, depth: next.length };
    });
  }, []);

  useEffect(() => {
    let stop = false;
    setError(null);
    desktopApp
      .tree(file)
      .then((t) => {
        if (stop) return;
        runoutStore.clear();
        setTree(t);
        setNav({ path: [{ id: t.first.id }], depth: 1 });
      })
      .catch((e) => {
        if (stop) return;
        if (e instanceof DesktopAppError && GONE.has(e.code)) onGone(file, errText(e));
        else setError(errText(e));
      });
    return () => {
      stop = true;
    };
  }, [file, attempt, onGone]);

  // Stepping forward into a turn / river asks for the card, unless the step
  // follows the ghost path (its card is dealt again).
  const forward = useRef(false);
  const go = useCallback((id: string) => {
    forward.current = true;
    // Going to a node of the line (or a sibling of one): cut there.
    setLine((l) => {
      const parent = id.split(":").slice(0, -1).join(":");
      const k = l.findIndex((s) => s.id === parent);
      return k >= 0 ? [...l.slice(0, k + 1), { id }] : [...l, { id }];
    });
  }, []);
  const cut = useCallback((i: number) => {
    forward.current = false;
    setLine((l) => l.slice(0, i + 1));
  }, []);
  const back = useCallback(() => {
    forward.current = false;
    setLine((l) => (l.length > 1 ? l.slice(0, -1) : l));
  }, []);
  const restore = useCallback((k: number) => {
    forward.current = false;
    setNav(({ path, depth }) => ({ path, depth: Math.min(path.length, depth + k + 1) }));
  }, []);
  const replaceCard = useCallback(
    (at: number, card: string) =>
      // The same line on another card; the ghost (another line) is dropped.
      setLine((l) =>
        l.map((s) => {
          const parts = s.id.split(":");
          if (parts.length <= at || !isCardToken(parts[at])) return s;
          parts[at] = card;
          return { id: parts.join(":") };
        }),
      ),
    [],
  );
  const onCard = useCallback(
    (card: string) => {
      const cur = line[line.length - 1];
      if (!cur) return;
      const at = lastCardAt(cur.id);
      if (at >= 0) replaceCard(at, card);
    },
    [line, replaceCard],
  );

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.ctrlKey || e.metaKey) return;
      if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, back]);

  const seats = useMemo<Seats>(() => {
    const s = seatsFromPath(file);
    if (!s) return null;
    const [a, b] = s;
    return POSTFLOP_ORDER.indexOf(a) < POSTFLOP_ORDER.indexOf(b) ? { OOP: a, IP: b } : { OOP: b, IP: a };
  }, [file]);
  const name = useCallback((p: PioPlayer | undefined) => (p ? (seats?.[p] ?? p) : ""), [seats]);
  const { nodes, errors: nodeErrors, retry: retryNodes } = useNodes(file, nav.path.map((s) => s.id));
  const lastDecision = useRef<NodeData | null>(null);

  const tail = line[line.length - 1];
  const tailData = tail ? nodes.get(tail.id) : undefined;
  const ghostNext = nav.path[nav.depth]?.id;
  useEffect(() => {
    // Stepping forward onto a turn / river along the ghost path deals the
    // ghost's card; otherwise the card is asked for.
    if (!forward.current || !tailData || tailData.node.type !== "SPLIT_NODE") return;
    forward.current = false;
    if (ghostNext && tailData.children.some((c) => c.id === ghostNext)) setNav((n) => ({ ...n, depth: n.depth + 1 }));
  }, [line, tailData, ghostNext]);

  if (error)
    return (
      <div className="m-5 flex flex-wrap items-center gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1">{error}</span>
        <button type="button" onClick={() => setAttempt((a) => a + 1)} className="rounded-md border border-line px-2 py-0.5 text-xs hover:bg-inset">
          Retry
        </button>
        <button type="button" onClick={onSide} className="rounded-md border border-line px-2 py-0.5 text-xs hover:bg-inset">
          Saves
        </button>
      </div>
    );
  if (!tree || !line.length) return <p className="p-5 text-sm text-muted">Loading…</p>;

  const current = line[line.length - 1];
  const ctx: Ctx = { file, tree, seats, active, name, go, back, onCard, focus, setFocus, openGroups, groupsOpen: groupsWin.open, openSpread };
  const cur = nodes.get(current.id);
  // While the next node loads, the decision studied stays on screen (same
  // component: its tabs, scroll and report stay as they are).
  const isDecision = (d: NodeData | undefined) => !!d && d.node.type !== "END_NODE" && d.children.length > 0 && d.node.type !== "SPLIT_NODE";
  if (isDecision(cur)) lastDecision.current = cur!;
  else if (cur) lastDecision.current = null;
  const shownDecision = isDecision(cur) ? cur! : !cur && !nodeErrors.has(current.id) ? lastDecision.current : null;
  return (
    <>
      <TreeBar
        ctx={ctx}
        line={line}
        ghost={ghost}
        onRestore={restore}
        nodes={nodes}
        side={side}
        onSide={onSide}
        onCut={cut}
        onReplaceCard={replaceCard}
      />
      <div className="min-h-0 flex-1">
        {shownDecision ? (
          // No key: moving from one decision to the next keeps the component.
          <Decision ctx={ctx} node={shownDecision.node} pending={shownDecision !== cur} />
        ) : !cur && nodeErrors.has(current.id) ? (
          <div className="space-y-2 p-5 text-sm">
            <p className="text-red-500">{nodeErrors.get(current.id)}</p>
            <button type="button" onClick={retryNodes} className="rounded-md border border-line px-3 py-1.5 hover:bg-inset">
              Retry
            </button>
          </div>
        ) : !cur ? (
          <p className="p-5 text-sm text-muted">Loading…</p>
        ) : cur.node.type === "END_NODE" || cur.children.length === 0 ? (
          <p className="p-5 text-sm text-muted">Hand over</p>
        ) : (
          <CardDeal key={current.id} ctx={ctx} data={cur} />
        )}
      </div>
      {groupsWin.open && (
        <Popout
          name="aderugy-desktop-groups"
          title={`Groups · ${file.split(/[\\/]/).pop() ?? file}`}
          raise={groupsWin.raise}
          onClose={closeGroups}
          // Keys in the window act on the page (Backspace, 1–9…).
          onKey={(e) => {
            const fwd = new KeyboardEvent("keydown", { key: e.key, code: e.code, altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey, cancelable: true });
            window.dispatchEvent(fwd);
            if (fwd.defaultPrevented) e.preventDefault();
          }}
        >
          <GroupsWindow ctx={ctx} id={current.id} data={cur} />
        </Popout>
      )}
      {spreadWin.open && (
        <Popout
          name="aderugy-desktop-spread"
          title={`Spread · ${file.split(/[\\/]/).pop() ?? file}`}
          width={1360}
          height={900}
          raise={spreadWin.raise}
          onClose={closeSpread}
          onKey={(e) => {
            const fwd = new KeyboardEvent("keydown", { key: e.key, code: e.code, altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey, cancelable: true });
            window.dispatchEvent(fwd);
            if (fwd.defaultPrevented) e.preventDefault();
          }}
        >
          <SpreadWindow file={file} stack={tree.effectiveStack} name={name} id={current.id} node={cur?.node} />
        </Popout>
      )}
    </>
  );
}

/* ============================================================ tree bar */

type Col =
  | { kind: "decision"; i: number; data: NodeData; options: PioAction[]; colors: string[]; chosen: string | null }
  | { kind: "card"; i: number; street: string; card: string | null; at: number; board: string[]; data: NodeData }
  | { kind: "end"; i: number; data: NodeData }
  | { kind: "loading"; i: number };

/**
 * The line on one row: the flop, then one chip per step. Click the player of a
 * step to go back to that decision, its action (▾) to switch to another one,
 * a card to deal another. The decision being studied lists its actions inline,
 * in their colours, to step forward without leaving the bar.
 */
function useOutside(ref: React.RefObject<HTMLElement | null>, on: boolean, close: () => void) {
  useEffect(() => {
    if (!on) return;
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [ref, on, close]);
}

function DeckPicker({
  board,
  current,
  onPick,
  split,
}: {
  board: string[];
  current: string | null;
  onPick: (card: string) => void;
  /** The node dealing the cards: each card is tagged with its node (right-click copy). */
  split?: string;
}) {
  return (
    <div className="grid grid-cols-[repeat(13,auto)] gap-px">
      {SUITS.map((s) =>
        RANKS.map((r) => {
          const card = `${r}${s}`;
          const dead = board.includes(card);
          const on = card === current;
          return (
            <button
              key={card}
              type="button"
              disabled={dead}
              onClick={() => onPick(card)}
              data-node={split && !dead ? `${split}:${card}` : undefined}
              className={cx(
                "h-[22px] w-[18px] rounded-[3px] text-[11px] font-bold leading-[22px] text-white",
                dead ? "opacity-10" : on ? "ring-2 ring-accent" : "opacity-70 hover:opacity-100",
              )}
              style={{ backgroundColor: SUIT_COLORS[s as Suit] === "#1a1a19" ? "#3f3f46" : SUIT_COLORS[s as Suit] }}
            >
              {r}
            </button>
          );
        }),
      )}
    </div>
  );
}

/** Copies text, with a fallback for webviews without the async clipboard. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea");
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
}

/** Right-click menu on a node of the bar: its id, or the save + id (as the MCP tools take them). */
function NodeMenu({ at, file, onClose }: { at: { x: number; y: number; id: string }; file: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [done, setDone] = useState<string | null>(null);
  useOutside(ref, true, onClose);
  const items: [string, string][] = [
    ["Copy node", at.id],
    ["Copy file + node", JSON.stringify({ file, id: at.id })],
  ];
  return (
    <div
      ref={ref}
      className="fixed z-50 min-w-[170px] rounded-md border border-line bg-surface py-1 text-xs shadow-lg"
      style={{ left: at.x, top: at.y }}
    >
      <div className="truncate px-2.5 pb-1 font-mono text-[10px] text-muted" title={at.id}>
        {at.id}
      </div>
      {items.map(([label, text]) => (
        <button
          key={label}
          type="button"
          onClick={() =>
            copyText(text).then(() => {
              setDone(label);
              window.setTimeout(onClose, 500);
            })
          }
          className="block w-full px-2.5 py-1 text-left hover:bg-inset"
        >
          {done === label ? "Copied ✓" : label}
        </button>
      ))}
    </div>
  );
}

function TreeBar({
  ctx,
  line,
  ghost,
  onRestore,
  nodes,
  side,
  onSide,
  onCut,
  onReplaceCard,
}: {
  ctx: Ctx;
  line: Step[];
  /** The path beyond the line, left when stepping back: shown faded, a click away. */
  ghost: Step[];
  onRestore: (k: number) => void;
  nodes: Map<string, NodeData>;
  side: boolean;
  onSide: () => void;
  onCut: (i: number) => void;
  onReplaceCard: (at: number, card: string) => void;
}) {
  const [menu, setMenu] = useState<number | null>(null);
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const openNodeMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    setNodeMenu({ x: e.clientX, y: e.clientY, id });
  };
  const barRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  useOutside(barRef, menu != null, closeMenu);
  useEffect(() => setMenu(null), [line]);
  const { tree, name } = ctx;

  const full = [...line, ...ghost];
  const cols: Col[] = full.map((s, i) => {
    const data = nodes.get(s.id);
    if (!data) return { kind: "loading", i };
    const n = data.node;
    const next = full[i + 1]?.id ?? null;
    if (n.type === "SPLIT_NODE") {
      const card = next ? next.split(":").pop()! : null;
      return { kind: "card", i, street: n.board.length === 3 ? "Turn" : "River", card, at: s.id.split(":").length, board: n.board, data };
    }
    if (n.type === "END_NODE" || data.children.length === 0) return { kind: "end", i, data };
    const start = nodes.get(streetStartId(s.id))?.node ?? n;
    const options = pioActions(n, data.children, start.pot, tree.effectiveStack);
    const colors = toStrategyActions(options).map((a) => a.color);
    return { kind: "decision", i, data, options, colors, chosen: next };
  });

  const behind = (n: PioNode) => bb(tree.effectiveStack - Math.max(n.pot.oop, n.pot.ip));
  const potOf = (n: PioNode) => bb(n.pot.oop + n.pot.ip + n.pot.start);
  const last = line.length - 1;
  /** Studies the node at index j of the path (the line or its ghost). */
  const select = (j: number) => (j <= last ? onCut(j) : onRestore(j - line.length));
  const chevron = (i: number, open: boolean, title: string) => (
    <button
      type="button"
      onClick={() => setMenu(open ? null : i)}
      title={title}
      className={cx(
        "flex h-6 w-5 items-center justify-center rounded text-sm leading-none text-muted hover:bg-inset hover:text-foreground",
        open && "bg-inset text-foreground",
      )}
    >
      ▾
    </button>
  );
  const pickCard = (c: Extract<Col, { kind: "card" }>, card: string) =>
    c.card ? onReplaceCard(c.at, card) : ctx.go(`${c.data.node.id}:${card}`);
  const sizeOf = (o: PioAction) => (o.sizeBb != null && o.kind === "bet" && !o.allIn ? fmtBb(o.sizeBb) : null);

  const chip = (c: Col) => {
    if (c.kind === "loading") return <div key={c.i} className="h-7 w-14 shrink-0 animate-pulse rounded-md bg-inset" />;
    const isLast = c.i === last;
    const isGhost = c.i > last;
    const open = !isGhost && menu === c.i;
    if (c.kind === "card") {
      return (
        <div key={c.i} className="relative flex shrink-0 items-center">
          <button
            type="button"
            onClick={() => (c.card ? select(c.i + 1) : setMenu(open ? null : c.i))}
            data-node={full[c.i + 1]?.id ?? c.data.node.id}
            title={`${c.street} · pot ${potOf(c.data.node)}bb`}
            className={cx("flex h-7 items-center gap-1 rounded-md px-1.5", isLast || open ? "bg-accent/15" : "hover:bg-inset")}
          >
            {c.card ? <Card card={c.card} /> : <span className="text-xs font-semibold text-accent">{c.street}</span>}
            <span className="text-[11px] tabular-nums text-muted">{potOf(c.data.node)}</span>
          </button>
          {!isGhost && chevron(c.i, open, `Another ${c.street.toLowerCase()}`)}
          {open && (
            <div className="absolute left-0 top-full z-30 mt-1 rounded-md border border-line bg-surface p-2 shadow-lg">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted">
                <span className="font-semibold uppercase tracking-wide">{c.street}</span>
                <button
                  type="button"
                  onClick={() => {
                    reportWanted = c.data.node.id;
                    window.dispatchEvent(new CustomEvent("pio-report", { detail: c.data.node.id }));
                    onCut(c.i);
                  }}
                  data-node={c.data.node.id}
                  title={`The report on every ${c.street.toLowerCase()}`}
                  className="rounded px-1 hover:bg-inset hover:text-foreground"
                >
                  Report
                </button>
              </div>
              <DeckPicker board={c.board} current={c.card} onPick={(card) => pickCard(c, card)} split={c.data.node.id} />
            </div>
          )}
        </div>
      );
    }
    if (c.kind === "end") return <span key={c.i} className="shrink-0 px-1.5 text-xs text-muted">Hand over</span>;
    const n = c.data.node;
    const kidOf = (o: PioAction) => c.data.children.find((ch) => ch.id === o.childId);
    const k = c.options.findIndex((o) => o.childId === c.chosen);
    const opt = k >= 0 ? c.options[k] : null;
    return (
      <div key={c.i} className="relative flex shrink-0 items-center">
        <button
          type="button"
          onClick={() => select(c.i)}
          data-node={n.id}
          title={[`${name(n.player)}`, `${behind(n)}bb behind`, lockNote(n)].filter(Boolean).join(" · ")}
          className={cx(
            "flex h-7 items-center gap-1 rounded-md px-1.5 text-xs",
            isLast ? "bg-accent/15 font-semibold text-foreground" : "text-muted hover:bg-inset hover:text-foreground",
          )}
        >
          {name(n.player)}
          {n.locked ? <LockIcon className="text-amber-500" /> : null}
        </button>
        {opt && !isLast && (
          <>
            <button
              type="button"
              onClick={() => select(c.i + 1)}
              data-node={opt.childId}
              title={sizeOf(opt) ? `${opt.label} · ${sizeOf(opt)}bb` : opt.label}
              className={cx(
                "ml-px flex h-6 items-center rounded px-1.5 text-xs font-semibold text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.45)]",
                open && "ring-2 ring-accent",
              )}
              style={{ backgroundColor: c.colors[k] }}
            >
              {opt.label}
            </button>
            {!isGhost && chevron(c.i, open, "Other actions")}
          </>
        )}
        {/* The decision being studied: its actions, one click to step forward
            (the one of the ghost path ringed). */}
        {isLast && (
          <span className="ml-1 flex items-center gap-1">
            {c.options.map((o, j) => (
              <button
                key={o.childId}
                type="button"
                onClick={() => ctx.go(o.childId)}
                data-node={o.childId}
                title={[`${j + 1}`, lockNote(kidOf(o)) && `next decision ${lockNote(kidOf(o))}`].filter(Boolean).join(" · ")}
                className={cx(
                  "flex h-6 items-center gap-1 rounded px-1.5 text-xs font-semibold text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.45)] hover:opacity-100",
                  o.childId === c.chosen ? "opacity-100 ring-2 ring-foreground/60" : "opacity-75",
                )}
                style={{ backgroundColor: c.colors[j] }}
              >
                {o.label}
                {sizeOf(o) && <span className="tabular-nums opacity-70">{sizeOf(o)}</span>}
                {kidOf(o)?.locked ? <LockIcon className="opacity-80" /> : null}
              </button>
            ))}
          </span>
        )}
        {open && (
          <div className="absolute left-0 top-full z-30 mt-1 min-w-[140px] rounded-md border border-line bg-surface py-1 shadow-lg">
            {c.options.map((o, j) => (
              <button
                key={o.childId}
                type="button"
                onClick={() => ctx.go(o.childId)}
                data-node={o.childId}
                className={cx(
                  "flex w-full items-center gap-2 px-2.5 py-1 text-left text-xs hover:bg-inset",
                  o.childId === c.chosen && "bg-inset font-semibold",
                )}
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: c.colors[j] }} />
                <span className="flex-1">{o.label}</span>
                {kidOf(o)?.locked ? <LockIcon className="text-amber-500" /> : null}
                {sizeOf(o) && <span className="tabular-nums text-muted">{sizeOf(o)}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      ref={barRef}
      // Right-click copies the node under the pointer (any step, ghost, option
      // or card of the bar and its menus), else the one studied.
      onContextMenu={(e) => openNodeMenu(e, (e.target as Element).closest("[data-node]")?.getAttribute("data-node") ?? line[line.length - 1].id)}
      className="relative z-20 flex h-9 shrink-0 items-center gap-0.5 border-b border-line bg-background px-2"
    >
      {nodeMenu && <NodeMenu key={`${nodeMenu.id}@${nodeMenu.x},${nodeMenu.y}`} at={nodeMenu} file={ctx.file} onClose={() => setNodeMenu(null)} />}
      <button
        type="button"
        onClick={onSide}
        title={side ? "Hide the saves" : "Change save"}
        className="flex h-7 max-w-[150px] shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted hover:bg-inset hover:text-foreground"
      >
        <span>☰</span>
        <span className="truncate">{ctx.file.split("/").pop()?.replace(/\.cfr$/i, "")}</span>
      </button>
      <span className="mx-1 h-4 w-px shrink-0 bg-line" />
      <button
        type="button"
        onClick={() => onCut(0)}
        data-node={full[0].id}
        title={`Flop · ${ctx.seats ? `${ctx.seats.OOP} vs ${ctx.seats.IP}` : "OOP vs IP"} · ${bb(tree.effectiveStack)}bb deep · pot ${bb(tree.root.pot.start)}bb`}
        className={cx("flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5", last === 0 ? "bg-accent/15" : "hover:bg-inset")}
      >
        <span className="flex gap-px">
          {tree.board.map((c) => (
            <Card key={c} card={c} />
          ))}
        </span>
        <span className="text-[11px] tabular-nums text-muted">{bb(tree.root.pot.start)}</span>
      </button>
      {cols.map((c) =>
        c.i > last ? (
          <span
            key={c.i}
            className="flex shrink-0 items-center gap-0.5 opacity-40 transition-opacity hover:opacity-90"
          >
            <span className="text-[10px] text-muted/50">›</span>
            {chip(c)}
          </span>
        ) : (
          <span key={c.i} className="contents">
            <span className="shrink-0 text-[10px] text-muted/50">›</span>
            {chip(c)}
          </span>
        ),
      )}
    </div>
  );
}

/* ============================================================ runouts */

type Runouts = { report: RunoutReport | null; busy: boolean; error: string | null; unsolved: number; load: (resolve: boolean) => void };

type RunoutState = { report: RunoutReport | null; busy: boolean; error: string | null };

/**
 * Runout reports by key, shared by every view of the page (the Turns tab, the
 * deal, the Groups window): one load, one on-the-fly solve, the same state
 * everywhere. Emptied when a save is opened.
 */
const runoutStore = {
  states: new Map<string, RunoutState>(),
  tried: new Set<string>(),
  solved: new Set<string>(),
  subs: new Set<() => void>(),
  get(key: string, modified: number | undefined): RunoutState {
    let s = this.states.get(key);
    if (!s) {
      s = { report: keptReport(load(key, null), modified), busy: false, error: null };
      this.states.set(key, s);
    }
    return s;
  },
  patch(key: string, modified: number | undefined, p: Partial<RunoutState>) {
    this.states.set(key, { ...this.get(key, modified), ...p });
    for (const f of this.subs) f();
  },
  clear() {
    this.states.clear();
    this.tried.clear();
    this.solved.clear();
  },
};

/** The report on every card below `splitId`, loaded as soon as it is shown (kept until the save changes). */
function useRunouts(ctx: Ctx, splitId: string, after: string, enabled: boolean): Runouts {
  const key = STORE.runouts(ctx.file, splitId, after);
  const { file, tree } = ctx;
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((x) => x + 1);
    runoutStore.subs.add(f);
    return () => {
      runoutStore.subs.delete(f);
    };
  }, []);
  const { report, busy, error } = runoutStore.get(key, tree.modified);
  const loadIt = useCallback(
    (resolve: boolean) => {
      // Answers for a key no longer shown are kept, for when it is again.
      const patch = (p: Partial<RunoutState>) => runoutStore.patch(key, tree.modified, p);
      patch({ busy: true, error: null });
      desktopApp
        .runouts(file, splitId, after || undefined, resolve)
        .then((r) => {
          const rep = runoutReport(r, tree.effectiveStack, new Date().toISOString(), after);
          store(key, keepReport(rep, tree.modified));
          patch({ report: rep, busy: false });
        })
        .catch((e) => patch({ error: errText(e), busy: false }));
    },
    [file, splitId, after, tree.effectiveStack, tree.modified, key],
  );
  useEffect(() => {
    if (!enabled || !splitId || busy) return;
    if (!runoutStore.tried.has(key) && !report) {
      runoutStore.tried.add(key);
      loadIt(false);
    } else if (!runoutStore.solved.has(key) && report && report.missing.length > 0) {
      // Cards the save doesn't hold: solved on the fly, once.
      runoutStore.solved.add(key);
      loadIt(true);
    }
  }, [enabled, splitId, key, report, busy, loadIt]);
  return { report: report && report.rows.length ? report : null, busy, error, unsolved: report?.missing.length ?? 0, load: loadIt };
}

function RunoutsPanel({
  runouts,
  groups,
  onGroups,
  seats,
  street,
  inTree,
  onOpen,
  lineLabel,
  compact,
  current,
  onWindow,
}: {
  runouts: Runouts;
  /** Groups of cards; left out in the compact view (the Turns side tab). */
  groups: RunoutGroup[];
  onGroups: (next: RunoutGroup[]) => void;
  seats: Seats;
  street: "turn" | "river";
  inTree: Set<string>;
  onOpen: (card: string) => void;
  lineLabel?: string;
  /** Narrow column: the table on its side, an info box instead of tooltips, no groups. */
  compact?: boolean;
  /** The card of the line studied, marked in the report. */
  current?: string | null;
  /** Opens the Groups window (a button above the report). */
  onWindow?: () => void;
}) {
  const { report, busy, error, unsolved } = runouts;
  const windowButton = onWindow && (
    <div className="flex justify-end">
      <GroupsButton onClick={onWindow} />
    </div>
  );
  if (!report) {
    return (
      <div className="space-y-2">
        {windowButton}
        <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-line text-sm text-muted">
          {error ? (
            <span className="flex items-center gap-2 text-red-500">
              {error}
              <button type="button" onClick={() => runouts.load(false)} className="rounded-md border border-line px-2 py-0.5 text-muted hover:text-foreground">
                Retry
              </button>
            </span>
          ) : (
            "Loading…"
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {windowButton}
      {unsolved > 0 && busy && (
        <p className="flex items-center gap-2 text-xs text-muted">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-transparent" />
          Solving {unsolved} {street === "river" ? "rivers" : "cards"} the save doesn&apos;t hold (~{unsolved} s)…
        </p>
      )}
      {unsolved > 0 && !busy && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {unsolved} {street === "river" ? "rivers" : "cards"} aren&apos;t in the save.
          <button
            type="button"
            disabled={busy}
            onClick={() => runouts.load(true)}
            className="rounded-md border border-line px-2 py-0.5 hover:border-accent hover:text-foreground disabled:opacity-50"
          >
            Solve them on the fly (~{unsolved} s)
          </button>
        </p>
      )}
      {compact ? (
        <RunoutReportCompact
          report={report}
          seats={{ OOP: seats?.OOP ?? "OOP", IP: seats?.IP ?? "IP" }}
          street={street}
          inTree={inTree}
          busy={busy}
          onCompute={() => runouts.load(false)}
          onOpen={onOpen}
        />
      ) : (
        <RunoutReportView
          report={report}
          groups={groups}
          seats={{ OOP: seats?.OOP ?? "OOP", IP: seats?.IP ?? "IP" }}
          street={street}
          inTree={inTree}
          busy={busy}
          lineLabel={lineLabel}
          current={current ?? undefined}
          onCompute={() => runouts.load(false)}
          onGroups={onGroups}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

function GroupsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="The full report with groups of cards, in a second window that follows this one"
      className="flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-foreground"
    >
      Groups
      <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
        <path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

type RunoutLine = { splitId: string; after: string; street: "turn" | "river"; card: string | null; board: string[]; split: NodeData | null };

/** The turn / river report the node `id` sits in: its split, the actions after the card, the card. */
function runoutLine(id: string, data: NodeData | undefined): RunoutLine | null {
  if (data?.node.type === "SPLIT_NODE") {
    return { splitId: id, after: "", street: data.node.board.length === 3 ? "turn" : "river", card: null, board: data.node.board, split: data };
  }
  const at = lastCardAt(id);
  if (at < 0) return null;
  const parts = id.split(":");
  const cards = parts.filter((p, i) => i >= 1 && isCardToken(p)).length;
  const board = data?.node.board ?? [];
  const street = board.length ? (board.length >= 5 ? "river" : "turn") : cards >= 2 ? "river" : "turn";
  return { splitId: parts.slice(0, at).join(":"), after: parts.slice(at + 1).join(":"), street, card: parts[at], board, split: null };
}

/**
 * The Groups window: the full report on every turn / river of the line the
 * page is on, with its groups of cards. It follows the page (another node,
 * another card, another line) and drives it: a card opens that line in the
 * page, keys act on the page.
 */
function GroupsWindow({ ctx, id, data }: { ctx: Ctx; id: string; data: NodeData | undefined }) {
  // While the next node loads, the report of the last one stays.
  const last = useRef<RunoutLine | null>(null);
  const ln = data ? runoutLine(id, data) : (last.current ?? runoutLine(id, undefined));
  if (data) last.current = ln;
  const runouts = useRunouts(ctx, ln?.splitId ?? "", ln?.after ?? "", !!ln);
  const [groups, setGroups] = useLocal<RunoutGroup[]>(STORE.groups(ctx.file, ln?.splitId ?? ""), [], asRunoutGroups);
  const inTree = useMemo(
    () =>
      ln?.split
        ? new Set(ln.split.children.map((c) => c.last ?? c.id.split(":").pop()!))
        : new Set(runouts.report?.rows.map((r) => r.card) ?? []),
    [ln?.split, runouts.report],
  );
  if (!ln) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6 text-sm text-muted">
        No turn or river on this line yet: deal one in the main window.
      </div>
    );
  }
  const open = (card: string) => {
    if (ln.split) {
      const child = ln.split.children.find((c) => (c.last ?? c.id.split(":").pop()) === card);
      if (child) ctx.go(child.id);
    } else ctx.onCard(card);
  };
  return (
    <div className="h-full overflow-y-auto bg-background p-4 text-foreground">
      <div className="mb-3 flex items-center gap-2 text-sm">
        <span className="flex gap-0.5">
          {ln.board.slice(0, ln.street === "turn" ? 3 : 4).map((c) => (
            <Card key={c} card={c} />
          ))}
        </span>
        <span className="font-semibold capitalize">{ln.street}s</span>
        {ln.card ? (
          <span className="flex items-center gap-1 text-xs text-muted">
            on <Card card={ln.card} />
            {ln.after && " · this line"}
          </span>
        ) : (
          <span className="text-xs text-muted">pick a card</span>
        )}
      </div>
      <RunoutsPanel
        runouts={runouts}
        groups={groups}
        onGroups={setGroups}
        seats={ctx.seats}
        street={ln.street}
        inTree={inTree}
        onOpen={open}
        current={ln.card}
        lineLabel={ln.after ? "this line" : undefined}
      />
    </div>
  );
}

/** The split whose report the tree bar's "Report" asked for (opened at once). */
let reportWanted: string | null = null;

/**
 * A turn or river to deal: the deck, to pick the card. The report on every
 * card (Pio's aggregated report) is one click away, loaded only then.
 */
function CardDeal({ ctx, data }: { ctx: Ctx; data: NodeData }) {
  const { node, children } = data;
  const byCard = useMemo(() => new Map(children.map((c) => [c.last ?? c.id.split(":").pop()!, c])), [children]);
  const street = node.board.length === 3 ? "turn" : "river";
  const [showReport, setShowReport] = useState(() => {
    const want = reportWanted === node.id;
    reportWanted = null;
    return want;
  });
  useEffect(() => {
    // "Report" in the tree bar while this deal is already open.
    const on = (e: Event) => (e as CustomEvent<string>).detail === node.id && setShowReport(true);
    window.addEventListener("pio-report", on);
    return () => window.removeEventListener("pio-report", on);
  }, [node.id]);
  const runouts = useRunouts(ctx, node.id, "", showReport);
  const [groups, setGroups] = useLocal<RunoutGroup[]>(STORE.groups(ctx.file, node.id), [], asRunoutGroups);
  const open = (card: string) => {
    const child = byCard.get(card);
    if (child) ctx.go(child.id);
  };
  const deck = (big: boolean) => (
    <div className={cx("grid w-fit grid-cols-[repeat(13,auto)]", big ? "gap-1.5" : "gap-1")}>
      {SUITS.map((s) =>
        RANKS.map((r) => {
          const c = `${r}${s}`;
          const child = byCard.get(c);
          const group = groups.find((g) => g.cards.includes(c));
          return (
            <button
              key={c}
              type="button"
              disabled={!child}
              onClick={() => open(c)}
              title={group?.name ?? c}
              className={cx("rounded p-px", child ? "hover:ring-2 hover:ring-accent" : "opacity-15", big && "scale-125 m-1")}
              style={group ? { boxShadow: `inset 0 -3px 0 ${group.color}` } : undefined}
            >
              <Card card={c} big />
            </button>
          );
        }),
      )}
    </div>
  );
  if (!showReport) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-5 p-6">
        <div className="flex items-center gap-3 text-sm">
          <span className="font-semibold capitalize">{street}</span>
          <span className="text-muted">Pick a card</span>
          <button
            type="button"
            onClick={() => setShowReport(true)}
            title={`Pio's aggregated report on every ${street}`}
            className="rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-foreground"
          >
            Report
          </button>
          <GroupsButton onClick={ctx.openGroups} />
        </div>
        {deck(true)}
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto p-4">
        <RunoutsPanel
          runouts={runouts}
          groups={groups}
          onGroups={setGroups}
          seats={ctx.seats}
          street={street}
          inTree={new Set(byCard.keys())}
          onOpen={open}
          onWindow={ctx.openGroups}
        />
      </div>
      <aside className="w-[430px] shrink-0 overflow-y-auto border-l border-line p-4">{deck(false)}</aside>
    </div>
  );
}

/* ============================================================ decision */

type Tab = "strategy" | "ranges" | "breakdown";
type GridMode = "strategy" | "strategyEv" | "strategyEq" | "ev" | "eq" | "eqr";
const GRID_MODES: { id: GridMode; label: string }[] = [
  { id: "strategy", label: "Strategy" },
  { id: "strategyEv", label: "Strategy + EV" },
  { id: "strategyEq", label: "Strategy + EQ" },
  { id: "ev", label: "EV" },
  { id: "eq", label: "EQ" },
  { id: "eqr", label: "EQR" },
];
type Metric = "ev" | "eq" | "eqr";
const MODE_METRIC: Partial<Record<GridMode | "range", Metric>> = { strategyEv: "ev", strategyEq: "eq", ev: "ev", eq: "eq", eqr: "eqr" };

/** EQR = EV / (equity × pot), in %. */
function eqrOf(ev: number | null, eq: number | null, potBb: number): number | null {
  return ev != null && eq != null && eq > 0 && potBb > 0 ? (ev / ((eq / 100) * potBb)) * 100 : null;
}
type SideTab = "hands" | "summary" | "filters" | "notes" | "reports";
const SIDE_TABS: SideTab[] = ["hands", "summary", "filters", "notes", "reports"];
const asSideTab = (v: unknown): SideTab => (SIDE_TABS.includes(v as SideTab) ? (v as SideTab) : "hands");

type View = {
  pa: PioAction[];
  colors: string[];
  freqs: number[];
  stats: StrategyStats | null;
  range: RangeCombo[];
  board: string[];
  dead: Set<string>;
  potBb: number;
  len: number;
};

type HandAgg = { reach: number; strategy: number[]; ev: number | null; eq: number | null; combos: RangeCombo[] };

/** Per grid hand: share in range, strategy, EV and equity of the combos that pass the filter. */
function aggregate(view: View, pass: ((c: RangeCombo) => boolean) | null): Map<string, HandAgg> {
  const out = new Map<string, HandAgg>();
  const actor = view.stats?.players[view.stats.actor];
  const acc = new Map<string, { w: number; s: number[]; ev: number; evW: number; eq: number; eqW: number; combos: RangeCombo[] }>();
  for (const c of view.range) {
    if (pass && !pass(c)) continue;
    let a = acc.get(c.hand);
    if (!a) acc.set(c.hand, (a = { w: 0, s: new Array(view.len).fill(0), ev: 0, evW: 0, eq: 0, eqW: 0, combos: [] }));
    a.w += c.reach;
    a.combos.push(c);
    for (let i = 0; i < view.len; i++) a.s[i] += (c.strategy[i] ?? 0) * c.reach;
    const ev = view.stats?.ev?.node[c.combo];
    if (ev != null) {
      a.ev += ev * c.reach;
      a.evW += c.reach;
    }
    const eq = actor?.equity[c.combo];
    if (eq != null) {
      a.eq += eq * c.reach;
      a.eqW += c.reach;
    }
  }
  for (const [hand, a] of acc) {
    out.set(hand, {
      reach: a.w / Math.max(1, liveCombos(hand, view.dead)),
      strategy: a.s.map((x) => (a.w > 0 ? x / a.w : 0)),
      ev: a.evW > 0 ? a.ev / a.evW : null,
      eq: a.eqW > 0 ? a.eq / a.eqW : null,
      combos: a.combos,
    });
  }
  return out;
}

/** A value that belongs to one node: back to `initial` when the node changes. */
function useNodeState<T>(id: string, initial: T): [T, (v: T) => void] {
  const [s, set] = useState<{ id: string; v: T }>({ id, v: initial });
  return [s.id === id ? s.v : initial, useCallback((v: T) => set({ id, v }), [id])];
}

/**
 * One decision. It outlives its node (no key): moving to another decision
 * keeps the tabs, filters, pinned hand and scroll, and the last strategy stays
 * on screen until the next one is read. Only what belongs to the node (the
 * action picked, errors) starts over.
 */
function Decision({ ctx, node, pending = false }: { ctx: Ctx; node: PioNode; pending?: boolean }) {
  const { file, tree, seats, name } = ctx;
  const [data, setData] = useState<{ id: string; d: PioDecision; start: PioNode; hands: string[] } | null>(null);
  const [error, setError] = useNodeState<{ code: string; message: string } | null>(node.id, null);
  const [resolve, setResolve] = useNodeState(node.id, false);
  const [attempt, setAttempt] = useState(0);
  // The action hovered, by its label: kept on a node offering the same action (another card).
  const [isolated, setIsolated] = useState<{ i: number; label: string } | null>(null);
  // The action clicked (a sizing filter), by its label: it outlives the node, like the other
  // filters, and lapses only where no action has that label.
  const [chosen, setChosen] = useState<string | null>(null);
  const [tab, setTabState] = useState<Tab>(() => load(STORE.tab, "strategy"));
  const [gridMode, setGridModeState] = useState<GridMode>(() => load(STORE.gridMode, "strategyEv"));
  const [modeMenu, setModeMenu] = useState(false);
  const setGridMode = (m: GridMode) => {
    setGridModeState(m);
    store(STORE.gridMode, m);
    setModeMenu(false);
    setTab("strategy");
  };
  const setTab = (t: Tab) => {
    setTabState(t);
    store(STORE.tab, t);
  };
  const [sideTab, setSideTab] = useLocal<SideTab>(STORE.sideTab, "hands", asSideTab);
  const [hover, setHover] = useState<string | null>(null);
  const { pinned, picked, suits } = ctx.focus;
  const { setFocus } = ctx;
  const setPinned = (h: string | null) => setFocus((f) => ({ ...f, pinned: h }));
  const setPicked = (p: Set<string>) => setFocus((f) => ({ ...f, picked: p }));
  const setSuits = (x: SuitFilter) => setFocus((f) => ({ ...f, suits: x }));

  useEffect(() => {
    let stop = false;
    const startId = streetStartId(node.id);
    Promise.all([
      desktopApp.decision(file, node.id, resolve),
      startId === node.id ? Promise.resolve(null) : desktopApp.node(file, startId),
      desktopApp.handOrder(),
    ])
      .then(([d, start, hands]) => !stop && setData({ id: node.id, d, start: start?.node ?? d.node, hands }))
      .catch((e) => {
        if (stop) return;
        // Not in the save (a turn or river it doesn't store): solve it on the fly.
        if (e instanceof DesktopAppError && e.code === "not_in_save" && !resolve) return setResolve(true);
        setError(e instanceof DesktopAppError ? { code: e.code, message: e.message } : { code: "", message: String(e) });
      });
    return () => {
      stop = true;
    };
  }, [file, node.id, resolve, attempt]);

  const view = useMemo<View | null>(() => {
    if (!data) return null;
    const { d, start, hands } = data;
    const board = d.node.board;
    const dead = new Set(board);
    const pa = pioActions(d.node, d.children, start.pot, tree.effectiveStack);
    const actions = toStrategyActions(pa);
    const weights = pioWeights(d, hands, board);
    const stats = pioStats(d, hands, { seats, importedAt: "" });
    const freqs = globalFrequencies(weights, actions.length, dead) ?? [];
    const range = rangeCombos(weights, actions.length, dead);
    const pot = d.node.pot;
    const potBb = (pot.oop + pot.ip + pot.start) / CHIPS_PER_BB;
    return { pa, colors: actions.map((a) => a.color), freqs, stats, range, board, dead, potBb, len: actions.length };
  }, [data, tree.effectiveStack, seats]);
  // The node on screen: the last one read, until the next one is.
  const shown = data?.d.node ?? node;
  const hovered = isolated && view?.pa[isolated.i]?.label === isolated.label ? isolated.i : null;
  const chosenAt = chosen != null && view ? view.pa.findIndex((a) => a.label === chosen) : -1;
  const pinnedAction = chosenAt >= 0 ? chosenAt : null;
  // Hover previews an action; with none hovered, the clicked one holds.
  const isolate = hovered ?? pinnedAction;
  const hardIsolate = hovered == null && pinnedAction != null;
  const toggleChosen = (i: number) => {
    const l = view?.pa[i]?.label;
    if (l != null) setChosen(chosen === l ? null : l);
  };
  const setIsolate = (i: number | null) => setIsolated(i != null && view?.pa[i] ? { i, label: view.pa[i].label } : null);
  const loading = pending || (!!data && data.id !== node.id);

  const sections = useMemo(() => (view ? quickSections(view.range, view.board, view.stats, view.potBb) : []), [view]);
  const pass = useMemo(() => bothFilters(groupFilter(sections, picked), suitFilter(suits)), [sections, picked, suits]);
  const agg = useMemo(() => (view ? aggregate(view, pass) : new Map<string, HandAgg>()), [view, pass]);

  const pick = useCallback(
    (i: number) => {
      if (view?.pa[i]) ctx.go(view.pa[i].childId);
    },
    [view, ctx],
  );
  useEffect(() => {
    if (!ctx.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= 9) {
        e.preventDefault();
        pick(n - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx.active, pick]);

  // Below a turn / river: the same line on every card, loaded when its tab opens.
  const cardAt = lastCardAt(shown.id);
  const parts = shown.id.split(":");
  const street: "turn" | "river" | null = cardAt < 0 ? null : shown.board.length >= 5 ? "river" : "turn";
  const splitId = cardAt < 0 ? "" : parts.slice(0, cardAt).join(":");
  const after = cardAt < 0 ? "" : parts.slice(cardAt + 1).join(":");
  // Older saves may still hold "reports" as the grid tab: it now lives in the side column.
  const shownTab: Tab = (tab as string) === "reports" ? "strategy" : tab;
  // Turns / Rivers exists only below a card: Hands meanwhile, back to it on the next card.
  const shownSide: SideTab = sideTab === "reports" && !street ? "hands" : sideTab;
  const lineRunouts = useRunouts(ctx, splitId, after, shownSide === "reports");

  // An action picked (isolated): the graph shows the range taking it against
  // the other player's range as it stands — the solver's numbers at the child
  // decision when there is one, else this node's reweighted by the action.
  const gi = isolate;
  const picked1 = gi != null && view ? view.pa[gi] : null;
  const childNode = picked1 && data ? data.d.children.find((c) => c.id === picked1.childId) : undefined;
  const childIsDecision = !!childNode?.player && childNode.type !== "END_NODE";
  const [childStats, setChildStats] = useState<{ id: string; stats: StrategyStats | null } | null>(null);
  useEffect(() => {
    if (shownTab !== "ranges" || !picked1 || !childIsDecision || !data || childStats?.id === picked1.childId) return;
    let stop = false;
    const id = picked1.childId;
    desktopApp
      .decision(file, id, true)
      .then((d) => !stop && setChildStats({ id, stats: pioStats(d, data.hands, { seats, importedAt: "" }) }))
      .catch(() => !stop && setChildStats({ id, stats: null }));
    return () => {
      stop = true;
    };
  }, [shownTab, picked1, childIsDecision, data, file, seats, childStats]);
  const graph = useMemo<{ stats: StrategyStats | null; note: string | null }>(() => {
    const stats = view?.stats ?? null;
    if (!stats || !view || gi == null || !picked1) return { stats, note: null };
    if (childStats?.id === picked1.childId && childStats.stats) return { stats: childStats.stats, note: `after ${picked1.label}` };
    const me = stats.players[stats.actor];
    if (!me) return { stats, note: null };
    const freq = new Map(view.range.map((c) => [c.combo, (c.strategy[gi] ?? 0) / 100]));
    const range: Record<string, number> = {};
    const ev: Record<string, number> = {};
    for (const [c, r] of Object.entries(me.range)) {
      const w = r * (freq.get(c) ?? 0);
      if (w <= 0) continue;
      range[c] = w;
      const e = stats.ev?.actions[c]?.[gi];
      if (e != null) ev[c] = e;
    }
    return {
      stats: { ...stats, players: { ...stats.players, [stats.actor]: { ...me, range, ev } }, ev: stats.ev && { ...stats.ev, node: ev } },
      note:
        childIsDecision && childStats?.id !== picked1.childId
          ? `after ${picked1.label} (loading…)`
          : `${picked1.label} range · the other range vs the whole range`,
    };
  }, [view, gi, picked1, childStats, childIsDecision]);

  if (error) {
    return (
      <div className="space-y-2 p-5 text-sm">
        <p className="text-red-500">{error.message}</p>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setAttempt((x) => x + 1);
          }}
          className="rounded-md border border-line px-3 py-1.5 hover:bg-inset"
        >
          Retry
        </button>
      </div>
    );
  }
  if (!data || !view)
    return (
      <p className="flex items-center gap-2 p-5 text-sm text-muted">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-transparent" />
        {resolve ? "Not in the save: solving it on the fly…" : "Reading the strategy…"}
      </p>
    );

  const actor = data.d.player;
  const villain: PioPlayer = actor === "OOP" ? "IP" : "OOP";
  const filtered = picked.size > 0 || Object.keys(suits.high).length + Object.keys(suits.low).length > 0;
  const tabs: { id: Tab; label: string }[] = [
    { id: "strategy", label: GRID_MODES.find((m) => m.id === gridMode)?.label ?? "Strategy" },
    { id: "ranges", label: "Ranges" },
    { id: "breakdown", label: "Breakdown" },
  ];
  const sideTabs: { id: SideTab; label: string }[] = [
    { id: "hands", label: "Hands" },
    { id: "summary", label: "Summary" },
    { id: "filters", label: filtered ? "Filters •" : "Filters" },
  ];
  if (street) sideTabs.push({ id: "reports", label: street === "turn" ? "Turns" : "Rivers" });
  sideTabs.push({ id: "notes", label: "Notes" });
  const focus = pinned ?? hover;

  return (
    <div className="flex h-full min-h-0">
      {/* ------------------------------------------------ left: the grid */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-3">
          {tabs.map((t) => (
            <div key={t.id} className="relative flex h-full items-center" onMouseLeave={t.id === "strategy" ? () => setModeMenu(false) : undefined}>
              <button
                type="button"
                onClick={() => (t.id === "strategy" && shownTab === "strategy" ? setModeMenu(!modeMenu) : setTab(t.id))}
                className={cx(
                  "relative flex h-full items-center gap-1 px-2.5 text-xs",
                  shownTab === t.id ? "font-semibold text-foreground" : "text-muted hover:text-foreground",
                )}
              >
                {t.label}
                {t.id === "strategy" && (
                  <span
                    role="button"
                    title="View"
                    onClick={(e) => {
                      e.stopPropagation();
                      setModeMenu(!modeMenu);
                    }}
                    className="-mr-1 rounded px-0.5 text-[10px] text-muted hover:bg-inset hover:text-foreground"
                  >
                    ▾
                  </span>
                )}
                {shownTab === t.id && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />}
              </button>
              {t.id === "strategy" && modeMenu && (
                <div className="absolute left-0 top-full z-30 min-w-[140px] rounded-md border border-line bg-surface py-1 shadow-lg">
                  {GRID_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setGridMode(m.id)}
                      className={cx(
                        "block w-full px-3 py-1.5 text-left text-xs hover:bg-inset",
                        gridMode === m.id ? "font-semibold text-accent" : "text-foreground",
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          <div className="ml-auto flex items-center gap-2">
            {loading && <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-transparent" title="Loading…" />}
            <button
              type="button"
              onClick={ctx.openSpread}
              title={
                street
                  ? `Spread: each hand's average strategy over every ${street} of this line, and how much it moves (between ${street}s, between combos), for hands, filters and groups; ${street}s similarity. In a second window that follows this one.`
                  : "Spread: each hand's average strategy and how much its combos differ, for hands, filters and groups. In a second window that follows this one."
              }
              className="flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-foreground"
            >
              <span className="font-serif italic">σ</span>
              Spread
              <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {pinnedAction != null && view && (
              <button
                type="button"
                onClick={() => setChosen(null)}
                title="Clear the action filter"
                className="flex items-center gap-1 rounded-md bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
              >
                <span className="size-2 rounded-full" style={{ backgroundColor: view.colors[pinnedAction] }} />
                {view.pa[pinnedAction].label} ✕
              </button>
            )}
            {filtered && (
              <button
                type="button"
                onClick={() => {
                  setFocus((f) => ({ ...f, picked: new Set(), suits: NO_SUITS }));
                }}
                className="rounded-md bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
              >
                Filter ✕
              </button>
            )}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {shownTab === "strategy" && (
            <HandGrid view={view} agg={agg} isolate={isolate} hard={hardIsolate} focus={focus} onHover={setHover} onPin={(h) => {
              setPinned(pinned === h ? null : h);
              setSideTab("hands");
            }} mode={gridMode} />
          )}
          {shownTab === "ranges" && (
            <RangesTab
              view={view}
              actor={actor}
              villain={villain}
              name={name}
              pass={pass}
              agg={agg}
              isolate={isolate}
              hard={hardIsolate}
              focus={focus}
              onHover={setHover}
              graph={graph}
            />
          )}
          {shownTab === "breakdown" && <Breakdown view={view} sections={sections} picked={picked} onPick={setPicked} name={name} />}
        </div>
      </section>

      {/* ------------------------------------------------ right: actions + tabs */}
      <aside className="flex w-[400px] shrink-0 flex-col border-l border-line xl:w-[440px]">
        <SpotInfo ctx={ctx} node={shown} actor={actor} view={view} pass={pass} />
        <Actions
          view={view}
          actor={actor}
          name={name}
          isolate={isolate}
          pinned={pinnedAction}
          onIsolate={setIsolate}
          onChoose={toggleChosen}
          onPick={pick}
          pass={pass}
        />
        <div className="flex h-9 shrink-0 items-end gap-1 border-y border-line px-3">
          {sideTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSideTab(t.id)}
              className={cx(
                "relative px-2 pb-2 text-xs",
                shownSide === t.id ? "font-semibold text-foreground" : "text-muted hover:text-foreground",
              )}
            >
              {t.label}
              {shownSide === t.id && <span className="absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-accent" />}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {shownSide === "hands" && <HandsTab view={view} hand={focus} agg={agg} pinned={!!pinned} />}
          {shownSide === "summary" && <SummaryTab view={view} pass={pass} />}
          {shownSide === "filters" && (
            <FiltersTab view={view} sections={sections} picked={picked} onPick={setPicked} suits={suits} onSuits={setSuits} />
          )}
          {shownSide === "reports" && street && (
            <RunoutsPanel
              runouts={lineRunouts}
              groups={[]}
              onGroups={() => {}}
              compact
              seats={seats}
              street={street}
              inTree={new Set(lineRunouts.report?.rows.map((r) => r.card) ?? [])}
              onOpen={ctx.onCard}
              lineLabel="this line"
              current={cardAt < 0 ? null : parts[cardAt]}
              onWindow={ctx.openGroups}
            />
          )}
          {shownSide === "notes" && <Notes key={shown.id} file={file} id={shown.id} />}
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------- totals under a filter */

type Side = { combos: number; eq: number | null; ev: number | null; buckets: number[] };

/**
 * One range cut by the filters (hand groups, suits): combos, mean equity and EV,
 * equity buckets. With no filter the solver's own totals are kept; with one,
 * means are weighted by reach.
 */
function rangeSide(
  range: RangeCombo[],
  ps: NonNullable<StrategyStats["players"][PioPlayer]> | undefined,
  ev: Record<string, number> | undefined,
  pass: ((c: RangeCombo) => boolean) | null,
): Side {
  const kept = pass ? range.filter(pass) : range;
  let n = 0;
  let eqS = 0;
  let eqW = 0;
  let evS = 0;
  let evW = 0;
  const buckets = [0, 0, 0, 0];
  for (const c of kept) {
    if (c.reach <= 0) continue;
    n += c.reach;
    const e = ps?.equity[c.combo];
    if (e != null) {
      eqS += e * c.reach;
      eqW += c.reach;
      buckets[e >= 75 ? 0 : e >= 50 ? 1 : e >= 25 ? 2 : 3] += c.reach;
    }
    const v = ev?.[c.combo];
    if (v != null) {
      evS += v * c.reach;
      evW += c.reach;
    }
  }
  return {
    combos: n,
    eq: !pass ? (ps?.equityTotal ?? null) : eqW > 0 ? eqS / eqW : null,
    ev: !pass ? (ps?.evTotal ?? null) : evW > 0 ? evS / evW : null,
    buckets: buckets.map((x) => (eqW > 0 ? (x / eqW) * 100 : 0)),
  };
}

/** Both players' totals under the filters. */
function rangeTotals(view: View, actor: PioPlayer, villain: PioPlayer, pass: ((c: RangeCombo) => boolean) | null) {
  const as = view.stats?.players[actor];
  const vs = view.stats?.players[villain];
  return {
    actor: rangeSide(view.range, as, as?.ev ?? view.stats?.ev?.node, pass),
    villain: vs
      ? rangeSide(
          Object.entries(vs.range).map(([combo, reach]) => ({ combo, hand: comboToHandSafe(combo), reach, strategy: [100] })),
          vs,
          vs.ev,
          pass,
        )
      : null,
  };
}

/**
 * The actions' global numbers for the combos that pass the filters: how often
 * each is taken (% of the kept range, by reach), the combos taking it, and its
 * mean EV over those combos. With no filter, the solver's own totals.
 */
function actionTotals(view: View, pass: ((c: RangeCombo) => boolean) | null) {
  if (!pass) {
    const total = view.range.reduce((a, c) => a + c.reach, 0);
    return { freqs: view.freqs, total, evs: view.stats?.ev?.actionTotals ?? null };
  }
  const w = new Array(view.len).fill(0);
  const evS = new Array(view.len).fill(0);
  const evW = new Array(view.len).fill(0);
  let total = 0;
  for (const c of view.range) {
    if (c.reach <= 0 || !pass(c)) continue;
    total += c.reach;
    const evs = view.stats?.ev?.actions[c.combo];
    for (let i = 0; i < view.len; i++) {
      const x = c.reach * ((c.strategy[i] ?? 0) / 100);
      w[i] += x;
      const e = evs?.[i];
      if (e != null && x > 0) {
        evS[i] += e * x;
        evW[i] += x;
      }
    }
  }
  return {
    freqs: w.map((x) => (total > 0 ? (x / total) * 100 : 0)),
    total,
    evs: view.stats?.ev ? evS.map((x, i) => (evW[i] > 0 ? x / evW[i] : null)) : null,
  };
}

/* ---------------------------------------------------------------- grid */

function HandGrid({
  view,
  agg,
  isolate,
  hard = false,
  focus,
  onHover,
  onPin,
  mode = "strategyEv",
  compact = false,
}: {
  view: View;
  agg: Map<string, HandAgg>;
  isolate: number | null;
  /** The isolated action is a filter (clicked), not a hover preview: other actions hidden. */
  hard?: boolean;
  focus: string | null;
  onHover: (h: string | null) => void;
  onPin?: (h: string) => void;
  mode?: GridMode | "range";
  compact?: boolean;
}) {
  const metric = MODE_METRIC[mode] ?? null;
  const heatMode = mode === "ev" || mode === "eq" || mode === "eqr";
  const value = (a: HandAgg): number | null =>
    metric === "ev" ? a.ev : metric === "eq" ? a.eq : metric === "eqr" ? eqrOf(a.ev, a.eq, view.potBb) : null;
  const fmt = (v: number) => (metric === "ev" ? fmtBb(v) : `${Math.round(v)}${metric === "eq" ? "%" : ""}`);
  // Heat views: red (low) → green (high). EQ on a fixed 0–100 scale, EV and EQR
  // from the lowest to the highest value among the hands shown (EQR clamped to 0–200).
  let lo = Infinity;
  let hi = -Infinity;
  if (heatMode) {
    for (const a of agg.values()) {
      const v = a.reach > 0.005 ? value(a) : null;
      if (v == null) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    if (mode === "eq") [lo, hi] = [0, 100];
    if (mode === "eqr") [lo, hi] = [Math.max(0, lo), Math.min(200, hi)];
  }
  const heat = (v: number) => evHeat(hi > lo ? (v - lo) / (hi - lo) : 1);
  return (
    <div
      className="grid grid-cols-13 gap-px overflow-hidden rounded-md bg-line"
      style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))", maxWidth: compact ? undefined : "calc((100vh - 200px) * 1.45)" }}
      onMouseLeave={() => onHover(null)}
    >
      {GRID_HANDS.map((hand) => {
        const a = agg.get(hand);
        const reach = a ? Math.min(1, a.reach) : 0;
        const on = reach > 0.005;
        return (
          <button
            key={hand}
            type="button"
            onMouseEnter={() => onHover(hand)}
            onClick={() => onPin?.(hand)}
            className={cx(
              "relative overflow-hidden bg-surface text-left",
              compact ? "aspect-[1.25]" : "aspect-[1.45]",
              focus === hand && "z-10 outline outline-2 outline-accent",
            )}
          >
            {on && (
              <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${Math.max(8, reach * 100)}%` }}>
                {mode === "range" ? (
                  <span className="h-full w-full bg-accent/70" />
                ) : heatMode ? (
                  <span className="h-full w-full" style={{ backgroundColor: value(a!) != null ? heat(value(a!)!) : "rgb(113 113 122 / 0.5)" }} />
                ) : (
                  a!.strategy.map((f, i) => (
                    <span
                      key={i}
                      className="h-full"
                      style={{
                        // Filtered on an action: only its share, from the left.
                        width: `${hard && isolate !== i ? 0 : f}%`,
                        backgroundColor: view.colors[i],
                        opacity: isolate == null || isolate === i ? 1 : 0.12,
                      }}
                    />
                  ))
                )}
              </span>
            )}
            <span
              className={cx(
                "absolute left-1 top-0.5 font-semibold leading-none",
                compact ? "text-[10px]" : "text-[12px]",
                !on ? "text-muted/50" : reach > 0.8 ? "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.55)]" : "text-foreground",
              )}
            >
              {hand}
            </span>
            {metric && on && value(a!) != null && !compact && (
              <span className={cx("absolute bottom-0.5 right-1 text-[11px] font-medium leading-none tabular-nums", reach > 0.25 ? "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]" : "text-foreground")}>
                {fmt(value(a!)!)}
              </span>
            )}
            {mode === "range" && on && a!.eq != null && !compact && (
              <span className="absolute bottom-0.5 right-1 text-[10px] tabular-nums text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">
                {Math.round(a!.eq)}%
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** 0 = lowest EV (red) → orange → yellow → 1 = highest EV (green). */
function evHeat(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  return `hsl(${Math.round(x * 125)} 65% ${Math.round(46 - x * 10)}%)`;
}

/* ----------------------------------------------------------- spot info */

function SpotInfo({
  ctx,
  node,
  actor,
  view,
  pass,
}: {
  ctx: Ctx;
  node: PioNode;
  actor: PioPlayer;
  view: View;
  pass: ((c: RangeCombo) => boolean) | null;
}) {
  const { tree, name } = ctx;
  const potBb = view.potBb;
  const mine = actor === "OOP" ? node.pot.oop : node.pot.ip;
  const theirs = actor === "OOP" ? node.pot.ip : node.pot.oop;
  const behind = (p: PioPlayer) => bb(tree.effectiveStack - (p === "OOP" ? node.pot.oop : node.pot.ip));
  const call = Math.max(0, theirs - mine) / CHIPS_PER_BB;
  // Both ranges cut by the filters, like the Ranges tab's centre stats.
  const totals = useMemo(() => {
    const t = rangeTotals(view, actor, actor === "OOP" ? "IP" : "OOP", pass);
    return { [actor]: t.actor, [actor === "OOP" ? "IP" : "OOP"]: t.villain } as Record<PioPlayer, Side | null>;
  }, [view, actor, pass]);
  const eq = (p: PioPlayer) => totals[p]?.eq;
  const ev = (p: PioPlayer) => totals[p]?.ev;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
      {(["OOP", "IP"] as PioPlayer[]).map((p) => (
        <div
          key={p}
          className={cx(
            "flex min-w-[64px] flex-col items-center rounded-md px-2 py-1 text-[11px] leading-tight",
            p === actor ? "bg-accent/15 ring-1 ring-accent" : "bg-inset",
          )}
        >
          <span className="font-semibold">{name(p)}</span>
          <span className="tabular-nums text-muted">{behind(p)}bb</span>
        </div>
      ))}
      <div className="flex flex-col text-[11px] leading-tight">
        <span className="font-semibold tabular-nums">Pot {fmtBb(potBb)}bb</span>
        <span className="tabular-nums text-muted">
          {call > 0 ? `Call ${fmtBb(call)} · ${Math.round((call / (potBb + call)) * 100)}%` : ""}
        </span>
      </div>
      <div className="ml-auto flex flex-col items-end text-[11px] leading-tight tabular-nums text-muted">
        <span>
          Eq {name("OOP")} {eq("OOP") != null ? `${fmtBb(eq("OOP")!)}%` : "–"} · {name("IP")} {eq("IP") != null ? `${fmtBb(eq("IP")!)}%` : "–"}
        </span>
        <span>
          EV {name("OOP")} {ev("OOP") != null ? fmtBb(ev("OOP")!) : "–"} · {name("IP")} {ev("IP") != null ? fmtBb(ev("IP")!) : "–"}
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- actions */

function Actions({
  view,
  actor,
  name,
  isolate,
  pinned,
  onIsolate,
  onChoose,
  onPick,
  pass,
}: {
  view: View;
  actor: PioPlayer;
  name: (p: PioPlayer) => string;
  isolate: number | null;
  pinned: number | null;
  onIsolate: (i: number | null) => void;
  onChoose: (i: number) => void;
  onPick: (i: number) => void;
  pass: ((c: RangeCombo) => boolean) | null;
}) {
  // Global frequencies, combos and EVs of the combos the filters keep.
  const { freqs, total, evs } = useMemo(() => actionTotals(view, pass), [view, pass]);
  return (
    <div className="shrink-0 p-3">
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(view.pa.length, 4)}, minmax(0, 1fr))` }}>
        {view.pa.map((a, i) => {
          const f = freqs[i] ?? 0;
          return (
            <button
              key={a.childId}
              type="button"
              title={pinned === i ? "Click: clear the filter · Double-click: play it" : "Click: filter on it · Double-click: play it"}
              onClick={() => onChoose(i)}
              onDoubleClick={() => onPick(i)}
              onPointerEnter={() => onIsolate(i)}
              onPointerLeave={() => onIsolate(null)}
              className={cx(
                "relative flex min-h-[92px] select-none flex-col justify-between overflow-hidden rounded-md p-2 text-left text-white transition",
                pinned === i ? "ring-2 ring-foreground ring-offset-2 ring-offset-surface" : isolate === i && "ring-2 ring-foreground/60",
                pinned != null && pinned !== i && isolate !== i && "opacity-45",
              )}
              style={{ backgroundColor: view.colors[i] }}
            >
              <span className="text-[10px] opacity-70">{i < 9 ? i + 1 : ""}</span>
              <span className="text-sm font-semibold leading-tight [text-shadow:0_1px_2px_rgb(0_0_0/0.35)]">
                {a.label}
                {a.sizeBb != null && a.kind === "bet" && <span className="block text-[11px] font-normal opacity-85">{fmtBb(a.sizeBb)}bb</span>}
              </span>
              <span className="flex items-end justify-between gap-1">
                <span className="text-2xl font-semibold leading-none tabular-nums [text-shadow:0_1px_2px_rgb(0_0_0/0.35)]">
                  {formatFrequency(f)}
                </span>
                <span className="whitespace-nowrap text-right text-[10px] leading-tight tabular-nums opacity-90">
                  <span title="Combos">{((f / 100) * total).toFixed(1)}</span>
                  {evs?.[i] != null && <span className="block">EV {fmtBb(evs[i]!)}</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex h-2 overflow-hidden rounded-full">
        {view.pa.map((a, i) => (
          <span key={a.childId} style={{ width: `${freqs[i] ?? 0}%`, backgroundColor: view.colors[i] }} />
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- hands */

function HandsTab({ view, hand, agg, pinned }: { view: View; hand: string | null; agg: Map<string, HandAgg>; pinned: boolean }) {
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

/* -------------------------------------------------------------- summary */

type SortKey = "hand" | "range" | "ev" | "eq" | "eqr";
const SORT_KEYS: SortKey[] = ["hand", "range", "ev", "eq", "eqr"];
function asSort(v: unknown): { key: SortKey; desc: boolean } {
  const o = v as { key?: unknown; desc?: unknown } | null;
  return o && SORT_KEYS.includes(o.key as SortKey) ? { key: o.key as SortKey, desc: !!o.desc } : { key: "ev", desc: true };
}

function SummaryTab({ view, pass }: { view: View; pass: ((c: RangeCombo) => boolean) | null }) {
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

/* -------------------------------------------------------------- filters */

function FiltersTab({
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

/* ------------------------------------------------------------ breakdown */

function Breakdown({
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

/* --------------------------------------------------------------- ranges */

function RangesTab({
  view,
  actor,
  villain,
  name,
  pass,
  agg,
  isolate,
  hard,
  focus,
  onHover,
  graph,
}: {
  view: View;
  actor: PioPlayer;
  villain: PioPlayer;
  name: (p: PioPlayer) => string;
  pass: ((c: RangeCombo) => boolean) | null;
  agg: Map<string, HandAgg>;
  isolate: number | null;
  hard?: boolean;
  focus: string | null;
  onHover: (h: string | null) => void;
  graph: { stats: StrategyStats | null; note: string | null };
}) {
  // The villain's range as combos (reach and equity from the stats).
  const vView = useMemo<{ agg: Map<string, HandAgg> } | null>(() => {
    const vs = view.stats?.players[villain];
    if (!vs) return null;
    const range: RangeCombo[] = Object.entries(vs.range).map(([combo, reach]) => ({
      combo,
      hand: comboToHandSafe(combo),
      reach,
      strategy: [100],
    }));
    const v: View = { ...view, range, len: 1, stats: { ...view.stats!, actor: villain, ev: null } };
    const a = aggregate(v, pass);
    for (const [hand, h] of a) {
      let s = 0;
      let w = 0;
      for (const c of h.combos) {
        const e = vs.equity[c.combo];
        if (e != null) {
          s += e * c.reach;
          w += c.reach;
        }
      }
      h.eq = w > 0 ? s / w : null;
      a.set(hand, h);
    }
    return { agg: a };
  }, [view, villain, pass]);
  // Centre stats: both ranges cut by the filters (hand groups, suits).
  const { actor: sa, villain: sv } = rangeTotals(view, actor, villain, pass);
  const pairs: { label: string; a: number | null; b: number | null; fmt: (x: number) => string }[] = [
    { label: "Combos", a: sa.combos, b: sv?.combos ?? null, fmt: (x) => x.toFixed(1) },
    { label: "Equity", a: sa.eq, b: sv?.eq ?? null, fmt: (x) => `${x.toFixed(1)}%` },
    { label: "EV", a: sa.ev, b: sv?.ev ?? null, fmt: (x) => fmtBb(x) },
  ];
  const ba = sa.buckets;
  const bv = sv?.buckets ?? [0, 0, 0, 0];
  // Grids on top and the graph below share the height: no scrolling.
  const gridW = "min(calc((100vh - 190px) * 0.55 * 1.25), calc((100% - 224px) / 2))";
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="grid shrink-0 items-start gap-3" style={{ gridTemplateColumns: `${gridW} 200px ${gridW}` }}>
      <div>
        <p className="mb-1 text-xs font-semibold">
          {name(actor)}
        </p>
        <HandGrid view={view} agg={agg} isolate={isolate} hard={hard} focus={focus} onHover={onHover} mode="strategy" compact />
      </div>
      <div className="space-y-3 pt-6 text-[11px] tabular-nums">
        {pairs.map((p) => {
          const sum = (p.a ?? 0) + (p.b ?? 0);
          const share = sum > 0 && p.a != null && p.b != null && p.a >= 0 && p.b >= 0 ? (p.a / sum) * 100 : 50;
          return (
            <div key={p.label}>
              <div className="flex justify-between">
                <span className="font-semibold text-accent">{p.a != null ? p.fmt(p.a) : "–"}</span>
                <span className="text-muted">{p.label}</span>
                <span className="font-semibold">{p.b != null ? p.fmt(p.b) : "–"}</span>
              </div>
              <div className="mt-0.5 flex h-1.5 overflow-hidden rounded-full bg-inset">
                <span className="bg-accent" style={{ width: `${share}%` }} />
              </div>
            </div>
          );
        })}
        <p className="pt-1 text-center text-muted">Eq</p>
        {["75+", "50–75", "25–50", "< 25"].map((l, i) => (
          <div key={l}>
            <div className="flex justify-between">
              <span className="font-semibold text-accent">{ba[i].toFixed(1)}%</span>
              <span className="text-muted">{l}</span>
              <span className="font-semibold">{bv[i].toFixed(1)}%</span>
            </div>
            <div className="mt-0.5 grid grid-cols-2 gap-1">
              <span className="flex h-1.5 justify-end overflow-hidden rounded-full bg-inset">
                <span className="bg-accent" style={{ width: `${ba[i]}%` }} />
              </span>
              <span className="flex h-1.5 overflow-hidden rounded-full bg-inset">
                <span className="bg-foreground/60" style={{ width: `${bv[i]}%` }} />
              </span>
            </div>
          </div>
        ))}
      </div>
      <div>
        <p className="mb-1 text-xs font-semibold">
          {name(villain)}
        </p>
        {vView ? (
          <HandGrid view={view} agg={vView.agg} isolate={null} focus={focus} onHover={onHover} mode="range" compact />
        ) : (
          <p className="text-xs text-muted">–</p>
        )}
      </div>
      </div>
      {graph.stats && (
        <RangeCurves
          stats={graph.stats}
          dead={view.dead}
          name={name}
          note={graph.note}
          cols={`${gridW} 200px ${gridW}`}
        />
      )}
    </div>
  );
}

type CurveKind = "equity" | "density" | "cdf" | "ev";
const CURVE_KINDS: { k: CurveKind; label: string; hint: string }[] = [
  { k: "equity", label: "Equity", hint: "Equity of each combo, sorted, along the share of the range" },
  { k: "density", label: "Density", hint: "Share of the range in each 5% equity bucket" },
  { k: "cdf", label: "CDF", hint: "Share of the range below each equity (5% buckets)" },
  { k: "ev", label: "EV", hint: "EV of each combo, sorted, along the share of the range" },
];

/**
 * Both players' equity (or EV) graphs. The classic curve sorts combos by value
 * with the share of the range along the bottom; Density and CDF put the combos
 * in 5 % equity buckets and draw, on equity along the bottom, the share of the
 * range in each bucket and the share below each edge. The graph takes the left
 * two columns of the grid row above; hovering it lists, on the right, the
 * combos of each range at that point of the curve (or in that bucket).
 */
function RangeCurves({
  stats,
  dead,
  name,
  note,
  cols,
}: {
  stats: StrategyStats;
  dead: Set<string>;
  name: (p: PioPlayer) => string;
  note?: string | null;
  cols: string;
}) {
  const [kind, setKind] = useLocal<CurveKind>(STORE.curveKind, "equity", (v) =>
    CURVE_KINDS.some((c) => c.k === v) ? (v as CurveKind) : "equity",
  );
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverX, setHoverX] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const colors: Record<PioPlayer, string> = { OOP: "#2563eb", IP: "#e8590c" };
  const dist = kind === "density" || kind === "cdf";
  const curves = useMemo(
    () =>
      (["OOP", "IP"] as PioPlayer[]).flatMap((p) => {
        const ps = stats.players[p];
        if (!ps) return [];
        // Live combos in the range (dead cards removed), whatever the curve shows.
        const combos = Object.entries(ps.range).reduce((a, [c, r]) => (r > 0 && !comboBlocked(c, dead) ? a + r : a), 0);
        const values = kind !== "ev" ? ps.equity : (ps.ev ?? (p === stats.actor ? stats.ev?.node : undefined));
        if (!values || !Object.keys(values).length) return [];
        const pts = curvePoints(values, ps.range, dead);
        if (!pts.length) return [];
        const w = pts.reduce((a, q) => a + (q.x1 - q.x0), 0);
        const avg = w > 0 ? pts.reduce((a, q) => a + q.v * (q.x1 - q.x0), 0) / w : null;
        const density = equityDensity(pts);
        return [{ p, pts, avg, combos, range: ps.range, density, cdf: equityCdf(density) }];
      }),
    [stats, kind, dead],
  );
  const all = curves.flatMap((c) => c.pts.map((q) => q.v));
  const densMax = Math.max(0, ...curves.flatMap((c) => c.density));
  // Density: top of the axis on a round step above the highest bucket.
  const densStep = densMax > 40 ? 10 : densMax > 20 ? 5 : densMax > 8 ? 2 : 1;
  const densTop = Math.max(densStep * 2, Math.ceil((densMax * 1.05) / densStep) * densStep);
  const lo = kind === "ev" ? Math.min(0, ...all) : 0;
  const hi = kind === "ev" ? Math.max(1, ...all) : kind === "density" ? densTop : 100;
  const pad = { l: 30, r: 8, t: 6, b: 18 };
  const W = Math.max(0, size.w - pad.l - pad.r);
  const H = Math.max(0, size.h - pad.t - pad.b);
  const X = (x: number) => pad.l + (x / 100) * W;
  const Y = (v: number) => pad.t + H - ((v - lo) / (hi - lo || 1)) * H;
  const fmt = (v: number) => (kind === "ev" ? fmtBb(v) : `${v.toFixed(1)}%`);
  const ticks =
    kind === "ev"
      ? [lo, (lo + hi) / 2, hi]
      : kind === "density"
        ? Array.from({ length: 5 }, (_, i) => (densTop * i) / 4)
        : [0, 25, 50, 75, 100];
  const tickLabel = (t: number) => (kind === "ev" ? fmtBb(t) : `${Math.round(t * 10) / 10}`);
  const atIdx = (pts: { x1: number }[], x: number) => {
    const i = pts.findIndex((q) => q.x1 >= x);
    return i < 0 ? pts.length - 1 : i;
  };
  // Density and CDF: the bucket under the cursor, and where the crosshair snaps
  // (bucket middle for the density, its upper edge for the CDF).
  const bucket = hoverX != null && dist ? bucketOf(hoverX) : null;
  const snapX = bucket == null ? hoverX : kind === "density" ? (bucket + 0.5) * BUCKET : (bucket + 1) * BUCKET;
  const distY = (c: { density: number[]; cdf: number[] }, b: number) => (kind === "density" ? c.density[b] : c.cdf[b + 1]);
  const distLabel = (b: number) => (kind === "density" ? `${b * BUCKET}–${(b + 1) * BUCKET}%` : `≤ ${(b + 1) * BUCKET}%`);
  // Rows that fit the hand list (one row ≈ 18px, minus its header).
  const rows = Math.max(3, Math.floor((size.h - 22) / 18));
  return (
    <div className="grid min-h-[140px] flex-1 gap-3" style={{ gridTemplateColumns: cols, gridTemplateRows: "minmax(0, 1fr)" }}>
      <div className="flex min-h-0 flex-col" style={{ gridColumn: "1 / 3" }}>
        <div className="mb-1 flex items-center gap-3 text-[11px]">
          <span className="flex items-center gap-2">
            {CURVE_KINDS.map(({ k, label, hint }) => (
              <button
                key={k}
                type="button"
                title={hint}
                onClick={() => setKind(k)}
                className={cx(kind === k ? "font-semibold text-foreground" : "text-muted hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </span>
          {curves.map((c) => (
            <span key={c.p} className="flex items-center gap-1 tabular-nums" title={`${name(c.p)} (${c.p}): average · combos`}>
              <span className="h-0.5 w-3 rounded" style={{ background: colors[c.p] }} />
              <b className="font-medium">{name(c.p)}</b>
              <span className="text-muted">{c.avg != null ? fmt(c.avg) : "–"}</span>
              <span className="text-muted">· {c.combos.toFixed(1)}c</span>
            </span>
          ))}
          {note && <span className="truncate text-muted">{note}</span>}
        </div>
        <div ref={box} className="relative min-h-0 flex-1 rounded-md border border-line">
          {size.w > 0 && size.h > 0 && (
            <svg
              width={size.w}
              height={size.h}
              className="absolute inset-0"
              onPointerMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setHoverX(Math.min(100, Math.max(0, ((e.clientX - r.left - pad.l) / (W || 1)) * 100)));
              }}
              onPointerLeave={() => setHoverX(null)}
            >
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={pad.l} x2={pad.l + W} y1={Y(t)} y2={Y(t)} stroke="currentColor" className="text-foreground/10" />
                  <text x={pad.l - 4} y={Y(t) + 3} textAnchor="end" className="fill-muted text-[9px] tabular-nums">
                    {tickLabel(t)}
                  </text>
                </g>
              ))}
              {dist && (
                <line x1={X(50)} x2={X(50)} y1={pad.t} y2={pad.t + H} stroke="currentColor" strokeDasharray="2 3" className="text-foreground/15" />
              )}
              {[0, 25, 50, 75, 100].map((x) => (
                <text key={x} x={X(x)} y={pad.t + H + 13} textAnchor="middle" className="fill-muted text-[9px] tabular-nums">
                  {dist ? `${x}%` : x}
                </text>
              ))}
              {curves.map((c) => {
                if (!dist)
                  return (
                    <path
                      key={c.p}
                      d={c.pts.map((q, i) => `${i ? "L" : "M"}${X(q.x0).toFixed(1)},${Y(q.v).toFixed(1)}H${X(q.x1).toFixed(1)}`).join("")}
                      fill="none"
                      stroke={colors[c.p]}
                      strokeWidth={1.6}
                    />
                  );
                // Density through the bucket middles, CDF through the bucket edges.
                const xy =
                  kind === "density"
                    ? c.density.map((d, b) => [X((b + 0.5) * BUCKET), Y(d)])
                    : c.cdf.map((f, e) => [X(e * BUCKET), Y(f)]);
                const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
                return (
                  <g key={c.p}>
                    {kind === "density" && (
                      <path
                        d={`${line}L${xy[xy.length - 1][0].toFixed(1)},${Y(0).toFixed(1)}L${xy[0][0].toFixed(1)},${Y(0).toFixed(1)}Z`}
                        fill={colors[c.p]}
                        fillOpacity={0.08}
                      />
                    )}
                    <path d={line} fill="none" stroke={colors[c.p]} strokeWidth={1.6} strokeLinejoin="round" />
                  </g>
                );
              })}
              {snapX != null && (
                <>
                  <line x1={X(snapX)} x2={X(snapX)} y1={pad.t} y2={pad.t + H} stroke="currentColor" className="text-foreground/30" />
                  {curves.map((c) => {
                    const v = bucket != null ? distY(c, bucket) : c.pts[atIdx(c.pts, hoverX!)].v;
                    return <circle key={c.p} cx={X(snapX)} cy={Y(v)} r={3} fill={colors[c.p]} />;
                  })}
                </>
              )}
            </svg>
          )}
        </div>
      </div>
      <div className="grid min-h-0 grid-cols-2 gap-3 overflow-hidden pt-5 text-[11px] tabular-nums">
        {curves.map((c) => {
          if (bucket != null) {
            // The combos in the hovered bucket, best equity on top.
            const inB = c.pts.filter((q) => bucketOf(q.v) === bucket).reverse();
            const shown = inB.slice(0, inB.length > rows ? rows - 1 : rows);
            return (
              <div key={c.p} className="min-w-0">
                <p className="mb-1 flex items-center gap-1.5 font-semibold" title={`${distLabel(bucket)}: share of ${name(c.p)}'s range`}>
                  <span className="h-0.5 w-3 rounded" style={{ background: colors[c.p] }} />
                  {name(c.p)}
                  <span className="font-normal text-muted">
                    {distLabel(bucket)} · {distY(c, bucket).toFixed(1)}%
                  </span>
                </p>
                {shown.map((q) => (
                  <div key={q.combo} className="flex h-[18px] items-center gap-2 rounded px-1">
                    <Combo combo={q.combo} />
                    <span className="ml-auto">{fmt(q.v)}</span>
                    <span className="w-8 text-right text-muted" title="Weight (combos)">
                      {(c.range[q.combo] ?? 0).toFixed(2)}
                    </span>
                  </div>
                ))}
                {inB.length > shown.length && <p className="px-1 text-muted">+{inB.length - shown.length}</p>}
                {!inB.length && <p className="px-1 text-muted">–</p>}
              </div>
            );
          }
          const i = hoverX != null ? atIdx(c.pts, hoverX) : -1;
          // A window of combos centred on the hovered one, best value on top.
          const start = i < 0 ? 0 : Math.max(0, Math.min(c.pts.length - rows, i - Math.floor(rows / 2)));
          const win = i < 0 ? [] : c.pts.slice(start, start + rows).map((q, k) => ({ ...q, k: start + k })).reverse();
          return (
            <div key={c.p} className="min-w-0">
              <p className="mb-1 flex items-center gap-1.5 font-semibold">
                <span className="h-0.5 w-3 rounded" style={{ background: colors[c.p] }} />
                {name(c.p)}
                {i >= 0 && <span className="font-normal text-muted">{Math.round(hoverX!)}%</span>}
              </p>
              {i < 0 ? (
                <p className="text-muted" title="Hover the graph to list the hands at that point">
                  ↔
                </p>
              ) : (
                win.map((q) => (
                  <div
                    key={q.combo}
                    className={cx("flex h-[18px] items-center gap-2 rounded px-1", q.k === i ? "bg-inset" : "opacity-70")}
                    style={q.k === i ? { boxShadow: `inset 2px 0 0 ${colors[c.p]}` } : undefined}
                  >
                    <Combo combo={q.combo} />
                    <span className="ml-auto">{fmt(q.v)}</span>
                    <span className="w-8 text-right text-muted" title="Weight (combos)">
                      {(c.range[q.combo] ?? 0).toFixed(2)}
                    </span>
                  </div>
                ))
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function comboToHandSafe(combo: string): string {
  const r1 = combo[0];
  const r2 = combo[2];
  if (r1 === r2) return r1 + r2;
  const order = "AKQJT98765432";
  const [hi, lo] = order.indexOf(r1) < order.indexOf(r2) ? [r1, r2] : [r2, r1];
  return `${hi}${lo}${combo[1] === combo[3] ? "s" : "o"}`;
}

/* ---------------------------------------------------------------- notes */

function Notes({ file, id }: { file: string; id: string }) {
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

