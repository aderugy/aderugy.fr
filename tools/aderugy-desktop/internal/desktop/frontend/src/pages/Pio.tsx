import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isCardToken, type PioPlayer, type PioTree, seatsFromPath, streetStartId } from "@/lib/solver/pio";
import { desktopApp, DesktopAppError } from "@/lib/solver/desktopApp";
import { POSTFLOP_ORDER } from "@/lib/solver/seats";
import { load, store } from "../api";
import { Popout } from "../popout";
import { cx, typing } from "./pioShared";
import { SpreadWindow } from "./PioSpread";
import { type Ctx, errText, type Focus, lastCardAt, NO_FOCUS, type NodeData, type Seats, type Step, STORE } from "./pio/common";
import { FileBrowser } from "./pio/files";
import { TreeBar } from "./pio/tree";
import { CardDeal, GroupsWindow, runoutStore } from "./pio/runouts";
import { Decision } from "./pio/Decision";

/** A node to open, asked by another page: `n` counts the requests, `hand` is pinned in the grid. */
export type PioTarget = { file: string; id: string; hand: string; n: number };

/**
 * Browse PioSOLVER saves from the solves folder and study a save's tree, in
 * GTO Wizard's layout: one bar holds the line (it unfolds on hover to every
 * option of every decision and every card), the grid sits in four tabs
 * (Strategy + EV, Ranges, Breakdown, the report on every turn / river, loaded
 * on its own), and the right column has the options, then Hands, Summary,
 * Filters and notes. The saves list is a drawer, opened from the bar.
 * Runout groups and notes stay on this computer (localStorage, per save and node).
 */
export function PioPage({ active, request = null }: { active: boolean; request?: PioTarget | null }) {
  const [dir, setDir] = useState(() => load(STORE.dir, ""));
  const [file, setFile] = useState<string | null>(() => load(STORE.file, null));
  const [side, setSide] = useState(false);
  // Why the last save could not be opened (shown above the saves list).
  const [lost, setLost] = useState<string | null>(null);
  const openDir = useCallback((d: string) => {
    setDir(d);
    store(STORE.dir, d);
  }, []);
  const [target, setTarget] = useState<PioTarget | null>(null);
  const openFile = useCallback((f: string) => {
    setTarget(null);
    setFile(f);
    store(STORE.file, f);
    setSide(false);
    setLost(null);
  }, []);
  useEffect(() => {
    if (!request) return;
    openFile(request.file);
    setTarget(request);
  }, [request, openFile]);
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
          <SaveView key={file} file={file} target={target?.file === file ? target : null} active={active} side={side} onSide={toggleSide} onGone={dropFile} />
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
  target,
  active,
  side,
  onSide,
  onGone,
}: {
  file: string;
  target: PioTarget | null;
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

  // Another page asked for a node: the line down to it, once per request.
  const reached = useRef(0);
  const forward = useRef(false);
  useEffect(() => {
    if (!tree || !target || reached.current === target.n) return;
    reached.current = target.n;
    const parts = target.id.split(":");
    const path: Step[] = [];
    for (let k = tree.first.id.split(":").length; k <= parts.length; k++) path.push({ id: parts.slice(0, k).join(":") });
    if (path[0]?.id !== tree.first.id) return;
    forward.current = false;
    setNav({ path, depth: path.length });
    setFocus({ ...NO_FOCUS, pinned: target.hand || null });
  }, [tree, target]);

  // Stepping forward into a turn / river asks for the card, unless the step
  // follows the ghost path (its card is dealt again).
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
