import { useCallback, useEffect, useMemo, useState } from "react";
import { bothFilters, groupFilter, NO_SUITS, quickSections, rangeCombos, type SuitFilter, suitFilter } from "@/lib/solver/categories";
import { pioActions, type PioDecision, type PioNode, type PioPlayer, pioStats, pioWeights, streetStartId, toStrategyActions } from "@/lib/solver/pio";
import { desktopApp, DesktopAppError } from "@/lib/solver/desktopApp";
import { globalFrequencies } from "@/lib/solver/strategy";
import { CHIPS_PER_BB } from "@/lib/solver/csvImport";
import type { StrategyStats } from "@/lib/solver/types";
import { load, store } from "../../api";
import { cx, typing, useLocal } from "../pioShared";
import { type Ctx, lastCardAt, STORE } from "./common";
import { RunoutsPanel, useRunouts } from "./runouts";
import { aggregate, asSideTab, GRID_MODES, type GridMode, type HandAgg, type SideTab, type Tab, useNodeState, type View } from "./view";
import { Actions, HandGrid, SpotInfo } from "./grid";
import { FiltersTab, HandsTab, Notes, SummaryTab } from "./sideTabs";
import { Breakdown } from "./Breakdown";
import { RangesTab } from "./ranges";

/**
 * One decision. It outlives its node (no key): moving to another decision
 * keeps the tabs, filters, pinned hand and scroll, and the last strategy stays
 * on screen until the next one is read. Only what belongs to the node (the
 * action picked, errors) starts over.
 */
export function Decision({ ctx, node, pending = false }: { ctx: Ctx; node: PioNode; pending?: boolean }) {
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
