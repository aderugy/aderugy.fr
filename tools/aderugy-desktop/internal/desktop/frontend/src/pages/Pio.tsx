import { useCallback, useEffect, useMemo, useState } from "react";
import { StrategyDetail } from "@/components/poker/StrategyReview";
import { BoardCards, PlayingCard } from "@/components/poker/trainer/Cards";
import { DECK, RANKS, SUITS } from "@/lib/solver/cards";
import { fmtBb } from "@/lib/solver/gameState";
import {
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
import { desktopApp, DesktopAppError, type PioFileEntry } from "@/lib/solver/desktopApp";
import { POSTFLOP_ORDER } from "@/lib/solver/seats";
import { globalFrequencies } from "@/lib/solver/strategy";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import { load, store } from "../api";

const STORE = { dir: "aderugy-desktop.pio.dir", file: "aderugy-desktop.pio.file" };

type Step = { id: string; label: string };

/**
 * Browse PioSOLVER saves straight from the solves folder: pick a .cfr, then
 * walk its tree — the acting player's strategy on the grid (EV and equity on
 * hover), the options to follow, turn and river cards to deal.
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
          <SaveView key={file} file={file} />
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

  useEffect(() => {
    if (!active) return;
    let stop = false;
    setEntries(null);
    desktopApp
      .files(dir)
      .then((r) => !stop && (setEntries(r.entries), setError(null)))
      .catch((e) => {
        if (stop) return;
        setError(e instanceof DesktopAppError ? e.message : String(e));
        setEntries([]);
        if (dir) onDir(""); // the folder is gone: back to the root
      });
    return () => {
      stop = true;
    };
  }, [active, dir, onDir]);

  const parts = dir ? dir.split("/") : [];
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
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && <li className="px-2 py-1 text-xs text-red-500">{error}</li>}
        {entries === null && <li className="px-2 py-1 text-xs text-muted">Loading…</li>}
        {entries?.length === 0 && !error && <li className="px-2 py-1 text-xs text-muted">Empty folder.</li>}
        {entries?.map((e) => (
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

function SaveView({ file }: { file: string }) {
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
      .catch((e) => !stop && setError(e instanceof DesktopAppError ? e.message : String(e)));
    return () => {
      stop = true;
    };
  }, [file]);

  const go = useCallback((step: Step) => setLine((l) => [...l, step]), []);

  // OOP / IP as seats when the path names them ("BB vs BTN/…").
  const seats = useMemo(() => {
    const s = seatsFromPath(file);
    if (!s) return null;
    const [a, b] = s;
    return POSTFLOP_ORDER.indexOf(a) < POSTFLOP_ORDER.indexOf(b) ? { OOP: a, IP: b } : { OOP: b, IP: a };
  }, [file]);
  const who = (p: PioPlayer | undefined) => (p ? (seats ? `${seats[p]} (${p})` : p) : "");

  if (error) return <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">{error}</p>;
  if (!tree) return <p className="text-sm text-muted">Loading the save… (PioSOLVER starts if it isn&apos;t running)</p>;

  const current = line[line.length - 1];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="truncate text-base font-semibold tracking-tight" title={file}>
          {file.split("/").pop()?.replace(/\.cfr$/i, "")}
        </h1>
        <BoardCards cards={tree.board} />
        <span className="text-xs text-muted">
          Stack {fmtBb(tree.effectiveStack / CHIPS_PER_BB)}bb · pot {fmtBb(tree.root.pot.start / CHIPS_PER_BB)}bb
        </span>
      </div>
      <nav className="flex flex-wrap items-center gap-1 text-xs">
        {line.map((s, i) => (
          <span key={s.id} className="flex items-center gap-1">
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
      <NodeView key={current.id} file={file} id={current.id} tree={tree} who={who} onGo={go} />
    </div>
  );
}

function NodeView({
  file,
  id,
  tree,
  who,
  onGo,
}: {
  file: string;
  id: string;
  tree: PioTree;
  who: (p: PioPlayer | undefined) => string;
  onGo: (s: Step) => void;
}) {
  const [node, setNode] = useState<{ node: PioNode; children: PioNode[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    desktopApp
      .node(file, id)
      .then((n) => !stop && setNode(n))
      .catch((e) => !stop && setError(e instanceof DesktopAppError ? e.message : String(e)));
    return () => {
      stop = true;
    };
  }, [file, id]);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!node) return <p className="text-sm text-muted">Loading…</p>;

  const n = node.node;
  if (n.type === "END_NODE" || node.children.length === 0) {
    return <p className="text-sm text-muted">End of the hand: nothing more to decide.</p>;
  }
  if (n.type === "SPLIT_NODE") {
    return <CardDeal node={n} children={node.children} onGo={onGo} />;
  }
  return <Decision file={file} node={n} tree={tree} who={who} onGo={onGo} />;
}

/** A turn or river to deal: the cards the save holds. */
function CardDeal({ node, children, onGo }: { node: PioNode; children: PioNode[]; onGo: (s: Step) => void }) {
  const byCard = new Map(children.map((c) => [c.last ?? c.id.split(":").pop()!, c]));
  const street = node.board.length === 3 ? "turn" : "river";
  return (
    <div>
      <p className="mb-2 text-sm">
        Deal the {street} <span className="text-muted">({byCard.size} cards in the save)</span>
      </p>
      <div className="grid w-fit grid-cols-[repeat(13,auto)] gap-1">
        {SUITS.map((s) =>
          RANKS.map((r) => {
            const c = `${r}${s}`;
            const child = byCard.get(c);
            return (
              <button
                key={c}
                type="button"
                disabled={!child}
                onClick={() => child && onGo({ id: child.id, label: c })}
                className={["rounded-md p-0.5", child ? "hover:ring-2 hover:ring-accent" : "opacity-15"].join(" ")}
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
  );
}

function Decision({
  file,
  node,
  tree,
  who,
  onGo,
}: {
  file: string;
  node: PioNode;
  tree: PioTree;
  who: (p: PioPlayer | undefined) => string;
  onGo: (s: Step) => void;
}) {
  const [data, setData] = useState<{ d: PioDecision; start: PioNode; hands: string[] } | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [resolve, setResolve] = useState(false);
  const [isolate, setIsolate] = useState<number | null>(null);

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
    const stats = pioStats(d, hands, { seats: null, importedAt: "" });
    const freqs = globalFrequencies(weights, actions.length, dead);
    return { pa, actions, weights, stats, freqs, dead };
  }, [data, tree.effectiveStack]);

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

  const pot = (node.pot.oop + node.pot.ip + node.pot.start) / CHIPS_PER_BB;
  const total = view.stats?.ev?.total;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <BoardCards cards={node.board} />
        <span className="font-medium">{who(data.d.player)} to act</span>
        <span className="text-xs text-muted">
          pot {fmtBb(pot)}bb · click an option to follow it
          {view.stats?.players[data.d.player]?.equityTotal != null &&
            ` · equity ${view.stats.players[data.d.player]!.equityTotal!.toFixed(1)}%`}
          {total != null && ` · EV ${fmtBb(total)}bb`}
        </span>
      </div>

      <div>
        <StrategyDetail
          side
          onPick={(i) => onGo({ id: view.pa[i].childId, label: `${who(data.d.player).split(" ")[0]} ${view.pa[i].label}` })}
          actions={view.actions}
          weights={view.weights}
          dead={view.dead}
          frequencies={view.freqs}
          isolate={isolate}
          onIsolate={setIsolate}
          stats={view.stats}
        />
      </div>
      {data.d.stats?.notes?.length ? (
        <p className="text-[11px] text-muted">{data.d.stats.notes.join(" · ")}</p>
      ) : null}
    </div>
  );
}

