import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StrategyDetail } from "@/components/poker/StrategyReview";
import { StatsDetail, rangeTotal, type StatsMode } from "@/components/poker/StatsGrid";
import { StatsGraph } from "@/components/poker/StatsGraph";
import { CategoryList, CategoryPanel } from "@/components/poker/CategoryPanel";
import { RunoutReportView } from "@/components/poker/RunoutReport";
import { Segmented } from "@/components/poker/ui";
import { formatFrequency } from "@/components/poker/format";
import { BoardCards, PlayingCard } from "@/components/poker/trainer/Cards";
import { DECK, RANKS, SUITS } from "@/lib/solver/cards";
import { asCategories, type HandCategory } from "@/lib/solver/categories";
import { fmtBb } from "@/lib/solver/gameState";
import {
  isCardToken,
  pioActions,
  pioStats,
  pioWeights,
  seatsFromPath,
  streetStartId,
  toStrategyActions,
  type PioDecision,
  type PioNode,
  type PioPlayer,
  type PioTree,
} from "@/lib/solver/pio";
import { asRunoutGroups, asRunoutReport, runoutReport, type RunoutGroup, type RunoutReport } from "@/lib/solver/runouts";
import { desktopApp, DesktopAppError, type PioFileEntry } from "@/lib/solver/desktopApp";
import { POSTFLOP_ORDER, type Seat } from "@/lib/solver/seats";
import { globalFrequencies } from "@/lib/solver/strategy";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { load, store } from "../api";

const STORE = {
  dir: "aderugy-desktop.pio.dir",
  file: "aderugy-desktop.pio.file",
  /** Per save and node: what the user keeps about it (the site keeps the same on a spot's nodes). */
  categories: (file: string, id: string) => `aderugy-desktop.pio.categories:${file}:${id}`,
  groups: (file: string, splitId: string) => `aderugy-desktop.pio.groups:${file}:${splitId}`,
  runouts: (file: string, splitId: string, after: string) => `aderugy-desktop.pio.runouts:${file}:${splitId}:${after}`,
  notes: (file: string, id: string) => `aderugy-desktop.pio.notes:${file}:${id}`,
};

type Step = { id: string; label: string };
type Seats = { OOP: Seat; IP: Seat } | null;

const errText = (e: unknown) => (e instanceof DesktopAppError || e instanceof Error ? e.message : String(e));

/** Typing in a field: the page's shortcuts stay off. */
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

/**
 * Browse PioSOLVER saves straight from the solves folder: pick a .cfr, then
 * walk its tree like a spot on the site — the acting player's strategy,
 * both players' equity, EV and EqR by hand, the graph, hand categories, the
 * report on every turn / river (with groups of cards), the same line on
 * another card, and notes on any node. Categories, groups and notes are kept
 * on this computer, per save.
 */
export function PioPage({ active }: { active: boolean }) {
  const [dir, setDir] = useState(() => load(STORE.dir, ""));
  const [file, setFile] = useState<string | null>(() => load(STORE.file, null));

  const openDir = useCallback((d: string) => {
    setDir(d);
    store(STORE.dir, d);
  }, []);
  const openFile = useCallback((f: string) => {
    setFile(f);
    store(STORE.file, f);
  }, []);

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-60 shrink-0 flex-col border-r border-line">
        <FileBrowser active={active} dir={dir} file={file} onDir={openDir} onFile={openFile} />
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-4">
        {file ? (
          <SaveView key={file} file={file} active={active} />
        ) : (
          <p className="text-sm text-muted">Pick a save on the left.</p>
        )}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------- files */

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
        if (dir) onDir(""); // the folder is gone: back to the root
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
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter (e.g. Kh7, BTN)"
          className="w-full rounded-md border border-line bg-transparent px-2 py-1 text-xs outline-none focus:border-accent"
        />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && <li className="px-2 py-1 text-xs text-red-500">{error}</li>}
        {entries === null && <li className="px-2 py-1 text-xs text-muted">Loading…</li>}
        {shown?.length === 0 && !error && (
          <li className="px-2 py-1 text-xs text-muted">{q ? "Nothing matches." : "Empty folder."}</li>
        )}
        {shown?.map((e) => (
          <li key={e.path}>
            <button
              type="button"
              onClick={() => (e.kind === "dir" ? onDir(e.path) : onFile(e.path))}
              title={e.path}
              className={[
                "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm",
                e.path === file ? "bg-accent/15 font-medium" : "hover:bg-inset",
              ].join(" ")}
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

/* -------------------------------------------------------------- save */

/** What every node view of a save needs. */
type Ctx = {
  file: string;
  tree: PioTree;
  seats: Seats;
  active: boolean;
  who: (p: PioPlayer | undefined) => string;
  onGo: (s: Step) => void;
  onBack: () => void;
  /** The same line on another turn / river card (the last card dealt). */
  onCard: (card: string) => void;
};

/** Where the last card of a node's line sits in its id ("r:0:c:c:Kh:b30" → 4), -1 on the flop. */
function lastCardAt(id: string): number {
  const parts = id.split(":");
  for (let i = parts.length - 1; i >= 1; i--) if (isCardToken(parts[i])) return i;
  return -1;
}

function SaveView({ file, active }: { file: string; active: boolean }) {
  const [tree, setTree] = useState<PioTree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState<Step[]>([]);

  useEffect(() => {
    let stop = false;
    setTree(null);
    setError(null);
    desktopApp
      .tree(file)
      .then((t) => {
        if (stop) return;
        setTree(t);
        setLine([{ id: t.first.id, label: "Start" }]);
      })
      .catch((e) => !stop && setError(errText(e)));
    return () => {
      stop = true;
    };
  }, [file]);

  const onGo = useCallback((step: Step) => setLine((l) => [...l, step]), []);
  const onBack = useCallback(() => setLine((l) => (l.length > 1 ? l.slice(0, -1) : l)), []);
  const onCard = useCallback(
    (card: string) =>
      setLine((l) => {
        const cur = l[l.length - 1];
        const at = lastCardAt(cur.id);
        if (at < 0) return l;
        // The step where the card was dealt: from there on, same ids with the other card.
        const k = l.findIndex((s) => s.id.split(":").length === at + 1 && lastCardAt(s.id) === at);
        if (k < 0) return l;
        return l.map((s, i) => {
          if (i < k) return s;
          const parts = s.id.split(":");
          parts[at] = card;
          return { id: parts.join(":"), label: i === k ? card : s.label };
        });
      }),
    [],
  );

  // Back: Backspace or Alt+←.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.ctrlKey || e.metaKey) return;
      if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onBack]);

  // OOP / IP as seats when the path names them ("BB vs BTN/…").
  const seats = useMemo<Seats>(() => {
    const s = seatsFromPath(file);
    if (!s) return null;
    const [a, b] = s;
    return POSTFLOP_ORDER.indexOf(a) < POSTFLOP_ORDER.indexOf(b) ? { OOP: a, IP: b } : { OOP: b, IP: a };
  }, [file]);
  const who = useCallback((p: PioPlayer | undefined) => (p ? (seats ? `${seats[p]} (${p})` : p) : ""), [seats]);

  if (error) return <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">{error}</p>;
  if (!tree) return <p className="text-sm text-muted">Loading the save… (PioSOLVER starts if it isn&apos;t running)</p>;

  const current = line[line.length - 1];
  const ctx: Ctx = { file, tree, seats, active, who, onGo, onBack, onCard };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="truncate text-base font-semibold tracking-tight" title={file}>
          {file.split("/").pop()?.replace(/\.cfr$/i, "")}
        </h1>
        <BoardCards cards={tree.board} />
        <span className="text-xs text-muted">
          {seats && `${seats.OOP} vs ${seats.IP} · `}Stack {fmtBb(tree.effectiveStack / CHIPS_PER_BB)}bb · pot{" "}
          {fmtBb(tree.root.pot.start / CHIPS_PER_BB)}bb
        </span>
      </div>
      <nav className="flex flex-wrap items-center gap-1 text-xs">
        {line.length > 1 && (
          <button
            type="button"
            onClick={onBack}
            title="Back (Backspace)"
            className="mr-1 rounded-md border border-line px-1.5 py-0.5 text-muted hover:border-accent hover:text-foreground"
          >
            ‹ Back
          </button>
        )}
        {line.map((s, i) => (
          <span key={`${i}:${s.id}`} className="flex items-center gap-1">
            {i > 0 && <span className="text-muted">›</span>}
            <button
              type="button"
              disabled={i === line.length - 1}
              onClick={() => setLine(line.slice(0, i + 1))}
              className={i === line.length - 1 ? "font-medium" : "text-muted hover:text-foreground"}
            >
              {s.label}
            </button>
          </span>
        ))}
      </nav>
      <NodeView key={current.id} ctx={ctx} id={current.id} />
      <NodeNotesBox key={`notes:${current.id}`} file={file} id={current.id} />
    </div>
  );
}

function NodeView({ ctx, id }: { ctx: Ctx; id: string }) {
  const [node, setNode] = useState<{ node: PioNode; children: PioNode[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    desktopApp
      .node(ctx.file, id)
      .then((n) => !stop && setNode(n))
      .catch((e) => !stop && setError(errText(e)));
    return () => {
      stop = true;
    };
  }, [ctx.file, id]);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!node) return <p className="text-sm text-muted">Loading…</p>;

  const n = node.node;
  if (n.type === "END_NODE" || node.children.length === 0) {
    return <p className="text-sm text-muted">End of the hand: nothing more to decide.</p>;
  }
  if (n.type === "SPLIT_NODE") {
    return <CardDeal ctx={ctx} node={n} children={node.children} />;
  }
  return <Decision ctx={ctx} node={n} />;
}

/* -------------------------------------------------------------- deal */

/**
 * A turn or river to deal: the report on every card of the save (equity, EV
 * and the strategy of the player to act, with groups of cards), or the cards
 * to pick one.
 */
function CardDeal({ ctx, node, children }: { ctx: Ctx; node: PioNode; children: PioNode[] }) {
  const byCard = useMemo(() => new Map(children.map((c) => [c.last ?? c.id.split(":").pop()!, c])), [children]);
  const street = node.board.length === 3 ? "turn" : "river";
  const [tab, setTab] = useState<"report" | "cards">(() => load("aderugy-desktop.pio.dealTab", "report"));
  const open = (card: string) => {
    const child = byCard.get(card);
    if (child) ctx.onGo({ id: child.id, label: card });
  };
  const runouts = useRunouts(ctx, node.id, "");
  const [groups, setGroups] = useLocal<RunoutGroup[]>(STORE.groups(ctx.file, node.id), [], asRunoutGroups);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          size="sm"
          value={tab}
          onChange={(t) => {
            setTab(t);
            store("aderugy-desktop.pio.dealTab", t);
          }}
          options={[
            { id: "report", label: `Every ${street}` },
            { id: "cards", label: "Pick a card" },
          ]}
        />
        <span className="text-xs text-muted">
          Deal the {street} · {byCard.size} cards in the save
        </span>
      </div>
      {tab === "report" ? (
        <RunoutsPanel
          runouts={runouts}
          groups={groups}
          onGroups={setGroups}
          seats={ctx.seats}
          street={street}
          inTree={new Set(byCard.keys())}
          onOpen={open}
        />
      ) : (
        <div>
          <div className="grid w-fit grid-cols-[repeat(13,auto)] gap-1">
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
                    title={group ? group.name : undefined}
                    className={["rounded-md p-0.5", child ? "hover:ring-2 hover:ring-accent" : "opacity-15"].join(" ")}
                    style={group ? { boxShadow: `inset 0 -3px 0 ${group.color}` } : undefined}
                  >
                    <PlayingCard card={c} size="sm" />
                  </button>
                );
              }),
            )}
          </div>
          {byCard.size < DECK.length - node.board.length && byCard.size > 0 && (
            <p className="mt-2 text-[11px] text-muted">Faded cards aren&apos;t in the save.</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------- runouts */

type Runouts = {
  report: RunoutReport | null;
  busy: boolean;
  error: string | null;
  /** Cards the save doesn't hold that PioSOLVER could solve on the fly. */
  unsolved: number;
  load: (resolve: boolean) => void;
};

/** The report on every card below `splitId` (with `after`: that line below every card), kept per save. */
function useRunouts(ctx: Ctx, splitId: string, after: string): Runouts {
  const key = STORE.runouts(ctx.file, splitId, after);
  const [report, setReport] = useState<RunoutReport | null>(() => asRunoutReport(load(key, null)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { file, tree } = ctx;
  const loadIt = useCallback(
    (resolve: boolean) => {
      setBusy(true);
      setError(null);
      desktopApp
        .runouts(file, splitId, after || undefined, resolve)
        .then((r) => {
          const rep = runoutReport(r, tree.effectiveStack, new Date().toISOString(), after);
          if (rep.rows.length === 0) {
            setError("None of these cards is solved in this save (a save without rivers?). Solve them on the fly below.");
          }
          setReport(rep);
          store(key, rep);
        })
        .catch((e) => setError(errText(e)))
        .finally(() => setBusy(false));
    },
    [file, splitId, after, tree.effectiveStack, key],
  );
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
}: {
  runouts: Runouts;
  groups: RunoutGroup[];
  onGroups: (next: RunoutGroup[]) => void;
  seats: Seats;
  street: "turn" | "river";
  inTree: Set<string>;
  onOpen: (card: string) => void;
  lineLabel?: string;
}) {
  const { report, busy, error, unsolved } = runouts;
  return (
    <div className="space-y-2">
      {error && <p className="text-xs text-red-500">{error}</p>}
      {unsolved > 0 && (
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
      <RunoutReportView
        report={report}
        groups={groups}
        seats={{ OOP: seats?.OOP ?? "OOP", IP: seats?.IP ?? "IP" }}
        street={street}
        inTree={inTree}
        busy={busy}
        lineLabel={lineLabel}
        onCompute={() => runouts.load(false)}
        onGroups={onGroups}
        onOpen={onOpen}
      />
    </div>
  );
}

/* ---------------------------------------------------------- decision */

type GridMode = "strategy" | "eq-OOP" | "eq-IP" | "ev" | "eqr" | "graph" | "runouts" | "categories";

function Decision({ ctx, node }: { ctx: Ctx; node: PioNode }) {
  const { file, tree, seats, who, onGo } = ctx;
  const [data, setData] = useState<{ d: PioDecision; start: PioNode; hands: string[] } | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [resolve, setResolve] = useState(false);
  const [isolate, setIsolate] = useState<number | null>(null);
  const [mode, setMode] = useState<GridMode>("strategy");
  const [looked, setLooked] = useState<{ id: string; combos: Set<string> } | null>(null);
  const [categories, setCategories] = useLocal<HandCategory[]>(STORE.categories(file, node.id), [], asCategories);

  useEffect(() => {
    let stop = false;
    setError(null);
    const startId = streetStartId(node.id);
    Promise.all([
      desktopApp.decision(file, node.id, resolve),
      startId === node.id ? Promise.resolve(null) : desktopApp.node(file, startId),
      desktopApp.handOrder(),
    ])
      .then(([d, start, hands]) => !stop && setData({ d, start: start?.node ?? d.node, hands }))
      .catch(
        (e) =>
          !stop &&
          setError(e instanceof DesktopAppError ? { code: e.code, message: e.message } : { code: "", message: String(e) }),
      );
    return () => {
      stop = true;
    };
  }, [file, node.id, resolve]);

  const view = useMemo(() => {
    if (!data) return null;
    const { d, start, hands } = data;
    const board = d.node.board;
    const dead = new Set(board);
    const pa = pioActions(d.node, d.children, start.pot, tree.effectiveStack);
    const actions = toStrategyActions(pa);
    const weights = pioWeights(d, hands, board);
    const stats = pioStats(d, hands, { seats, importedAt: "" });
    const freqs = globalFrequencies(weights, actions.length, dead);
    return { pa, actions, weights, stats, freqs, dead, board };
  }, [data, tree.effectiveStack, seats]);

  // 1–9 follow an option.
  const pick = useCallback(
    (i: number) => {
      if (!view || !data || !view.pa[i]) return;
      onGo({ id: view.pa[i].childId, label: `${who(data.d.player).split(" ")[0]} ${view.pa[i].label}` });
    },
    [view, data, onGo, who],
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

  // Below a turn / river: the same line on every card.
  const cardAt = lastCardAt(node.id);
  const parts = node.id.split(":");
  const street: "turn" | "river" | null = cardAt < 0 ? null : node.board.length >= 5 ? "river" : "turn";
  const splitId = cardAt < 0 ? "" : parts.slice(0, cardAt).join(":");
  const after = cardAt < 0 ? "" : parts.slice(cardAt + 1).join(":");
  const lineRunouts = useRunouts(ctx, splitId, after);
  const [groups, setGroups] = useLocal<RunoutGroup[]>(STORE.groups(file, splitId), [], asRunoutGroups);

  if (error) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-red-500">{error.message}</p>
        {error.code === "not_in_save" && !resolve && (
          <button type="button" onClick={() => setResolve(true)} className="rounded-md border border-line px-3 py-1.5 hover:bg-inset">
            Solve it on the fly (~1 s)
          </button>
        )}
      </div>
    );
  }
  if (!data || !view) return <p className="text-sm text-muted">Reading the strategy…</p>;

  const { stats } = view;
  const actor = data.d.player;
  const name = (p: PioPlayer) => seats?.[p] ?? p;
  const potChips = node.pot.oop + node.pot.ip + node.pot.start;
  const potBb = potChips / CHIPS_PER_BB;
  const mine = actor === "OOP" ? node.pot.oop : node.pot.ip;
  const theirs = actor === "OOP" ? node.pot.ip : node.pot.oop;
  const behindBb = (tree.effectiveStack - Math.max(node.pot.oop, node.pot.ip)) / CHIPS_PER_BB;
  const callBb = Math.max(0, theirs - mine) / CHIPS_PER_BB;

  const tabs: { id: GridMode; label: string }[] = [{ id: "strategy", label: "Strategy" }];
  if (stats?.players.OOP) tabs.push({ id: "eq-OOP", label: `Equity ${name("OOP")}` });
  if (stats?.players.IP) tabs.push({ id: "eq-IP", label: `Equity ${name("IP")}` });
  if (stats?.ev) tabs.push({ id: "ev", label: `EV ${name(stats.actor)}` });
  if (stats?.ev && stats.players[stats.actor] && potBb > 0) tabs.push({ id: "eqr", label: `EqR ${name(stats.actor)}` });
  if (stats) tabs.push({ id: "graph", label: "Graph" });
  if (street) tabs.push({ id: "runouts", label: `Every ${street}` });
  tabs.push({ id: "categories", label: categories.length ? `Categories (${categories.length})` : "Categories" });
  const shown: GridMode = tabs.some((t) => t.id === mode) ? mode : "strategy";
  const statsMode: StatsMode | null =
    shown === "eq-OOP"
      ? { kind: "equity", player: "OOP" }
      : shown === "eq-IP"
        ? { kind: "equity", player: "IP" }
        : shown === "ev"
          ? { kind: "ev" }
          : shown === "eqr"
            ? { kind: "eqr" }
            : null;
  const eqrTotal = stats ? rangeTotal(stats, { kind: "eqr" }, potBb) : null;

  const grid = (focus: Set<string> | null) => (
    <StrategyDetail
      side
      onPick={pick}
      actions={view.actions}
      weights={view.weights}
      dead={view.dead}
      frequencies={view.freqs}
      isolate={isolate}
      onIsolate={setIsolate}
      stats={stats}
      focus={focus}
    />
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <BoardCards cards={node.board} />
        <span className="font-medium">{who(actor)} to act</span>
        <span className="text-xs tabular-nums text-muted">
          pot {fmtBb(potBb)}bb · behind {fmtBb(behindBb)}bb{callBb > 0 && ` · to call ${fmtBb(callBb)}bb`}
          {callBb > 0 && ` (${Math.round((callBb / (potBb + callBb)) * 100)}% pot odds)`}
        </span>
      </div>

      <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Segmented size="sm" value={shown} onChange={setMode} options={tabs} />
            {stats && (
              <span className="text-[11px] tabular-nums text-muted">
                {(["OOP", "IP"] as const)
                  .filter((p) => stats.players[p] && rangeTotal(stats, { kind: "equity", player: p }) != null)
                  .map((p) => `${name(p)} ${rangeTotal(stats, { kind: "equity", player: p })}`)
                  .join(" · ")}
                {stats.ev?.total != null && ` · EV ${name(stats.actor)} ${rangeTotal(stats, { kind: "ev" })}`}
                {eqrTotal != null && ` · EqR ${eqrTotal}`}
              </span>
            )}
          </div>
          {shown === "categories" ? (
            <CategoryPanel
              actions={view.actions}
              weights={view.weights}
              dead={view.dead}
              board={view.board}
              stats={stats}
              potBb={potBb}
              categories={categories}
              onChange={setCategories}
            />
          ) : shown === "runouts" && street ? (
            <RunoutsPanel
              runouts={lineRunouts}
              groups={groups}
              onGroups={setGroups}
              seats={seats}
              street={street}
              inTree={new Set(lineRunouts.report?.rows.map((r) => r.card) ?? [])}
              onOpen={ctx.onCard}
              lineLabel="this line"
            />
          ) : shown === "graph" && stats ? (
            <div className="max-w-[640px]">
              <StatsGraph stats={stats} dead={view.dead} seats={{ OOP: name("OOP"), IP: name("IP") }} />
            </div>
          ) : stats && statsMode ? (
            <div className="max-w-[560px]">
              <StatsDetail stats={stats} mode={statsMode} dead={view.dead} potBb={potBb} />
            </div>
          ) : categories.length > 0 ? (
            <div className="flex flex-col gap-3 2xl:flex-row 2xl:items-start 2xl:gap-4">
              <div className="min-w-0 2xl:order-2 2xl:w-52 2xl:shrink-0">
                <CategoryList
                  actions={view.actions}
                  weights={view.weights}
                  dead={view.dead}
                  stats={stats}
                  categories={categories}
                  selected={looked?.id ?? null}
                  onSelect={setLooked}
                />
              </div>
              <div className="min-w-0 max-w-[760px] 2xl:order-1 2xl:flex-1">{grid(looked?.combos ?? null)}</div>
            </div>
          ) : (
            <div className="max-w-[760px]">{grid(null)}</div>
          )}
          {data.d.stats?.notes?.length ? <p className="mt-2 text-[11px] text-muted">{data.d.stats.notes.join(" · ")}</p> : null}
        </div>

        <Options
          ctx={ctx}
          actor={actor}
          pa={view.pa}
          colors={view.actions.map((a) => a.color)}
          freqs={view.freqs}
          evs={stats?.ev?.actionTotals ?? null}
          children={data.d.children}
          isolate={isolate}
          onIsolate={setIsolate}
          onPick={pick}
        />
      </div>
    </div>
  );
}

/** Where each option leads: how often it is taken, its EV, and what comes next. Click or 1–9 to follow. */
function Options({
  ctx,
  actor,
  pa,
  colors,
  freqs,
  evs,
  children,
  isolate,
  onIsolate,
  onPick,
}: {
  ctx: Ctx;
  actor: PioPlayer;
  pa: ReturnType<typeof pioActions>;
  colors: string[];
  freqs: number[] | null;
  evs: (number | null)[] | null;
  children: PioNode[];
  isolate: number | null;
  onIsolate: (i: number | null) => void;
  onPick: (i: number) => void;
}) {
  const byId = new Map(children.map((c) => [c.id, c]));
  const next = (c: PioNode | undefined): string => {
    if (!c) return "";
    if (c.type === "END_NODE") return pa.find((a) => a.childId === c.id)?.kind === "fold" ? "hand over" : "showdown";
    if (c.type === "SPLIT_NODE") return c.board.length === 3 ? "turn dealt" : "river dealt";
    if (c.player) return `${ctx.who(c.player).split(" ")[0]} acts`;
    return "";
  };
  return (
    <aside className="w-full shrink-0 xl:w-64">
      <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">
        {ctx.who(actor).split(" ")[0]}&apos;s options
      </p>
      <ul className="space-y-1">
        {pa.map((a, i) => {
          const f = freqs?.[i] ?? 0;
          const ev = evs?.[i];
          return (
            <li key={a.childId}>
              <button
                type="button"
                onClick={() => onPick(i)}
                onPointerEnter={() => onIsolate(i)}
                onPointerLeave={() => onIsolate(null)}
                className={[
                  "w-full rounded-md border px-2 py-1.5 text-left transition-colors",
                  isolate === i ? "border-accent bg-inset" : "border-line hover:border-accent",
                ].join(" ")}
              >
                <div className="flex items-center gap-2 text-xs">
                  <span className="w-3 text-[10px] text-muted">{i < 9 ? i + 1 : ""}</span>
                  <span className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: colors[i] }} />
                  <span className="flex-1 truncate font-medium">
                    {a.label}
                    {a.sizeBb != null && a.kind !== "raise" && !a.allIn && (
                      <span className="font-normal text-muted"> · {fmtBb(a.sizeBb)}bb</span>
                    )}
                    {a.allIn && a.sizeBb != null && <span className="font-normal text-muted"> · {fmtBb(a.sizeBb)}bb</span>}
                  </span>
                  <span className="tabular-nums">{formatFrequency(f)}</span>
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-foreground/10">
                  <div className="h-full rounded-full" style={{ width: `${Math.min(100, f)}%`, backgroundColor: colors[i] }} />
                </div>
                <div className="mt-1 flex justify-between pl-5 text-[10px] tabular-nums text-muted">
                  <span>{next(byId.get(a.childId))}</span>
                  {ev != null && <span>EV {fmtBb(ev)}bb</span>}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[10px] text-muted">1–9 follow an option · Backspace goes back</p>
    </aside>
  );
}

/* ------------------------------------------------------------ notes */

/** Free notes on a node of the save, kept on this computer. */
function NodeNotesBox({ file, id }: { file: string; id: string }) {
  const key = STORE.notes(file, id);
  const [text, setText] = useState(() => load(key, ""));
  const [open, setOpen] = useState(() => load(key, "") !== "");
  const timer = useRef<number | null>(null);
  const latest = useRef(text);
  useEffect(
    () => () => {
      if (timer.current) {
        window.clearTimeout(timer.current);
        store(key, latest.current);
      }
    },
    [key],
  );
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs text-muted hover:text-foreground">
        + Notes on this node
      </button>
    );
  }
  return (
    <div className="max-w-[760px] border-t border-line pt-3">
      <label className="block text-xs text-muted">
        Notes <span className="text-[10px]">(kept on this computer)</span>
        <textarea
          value={text}
          rows={Math.min(12, Math.max(3, text.split("\n").length + 1))}
          onChange={(e) => {
            const v = e.target.value;
            setText(v);
            latest.current = v;
            if (timer.current) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => {
              timer.current = null;
              store(key, v);
            }, 400);
          }}
          placeholder="What to remember about this spot…"
          className="mt-1 block w-full rounded-md border border-line bg-transparent px-2 py-1.5 text-sm text-foreground outline-none focus:border-accent"
        />
      </label>
    </div>
  );
}

/* ------------------------------------------------------------ store */

/** State kept in localStorage under `key` (read again when the key changes). */
function useLocal<T>(key: string, fallback: T, parse: (raw: unknown) => T): [T, (next: T) => void] {
  const [state, setState] = useState<{ key: string; value: T }>(() => ({ key, value: parse(load(key, fallback)) }));
  const value = state.key === key ? state.value : parse(load(key, fallback));
  const set = useCallback(
    (next: T) => {
      setState({ key, value: next });
      store(key, next);
    },
    [key],
  );
  return [value, set];
}
