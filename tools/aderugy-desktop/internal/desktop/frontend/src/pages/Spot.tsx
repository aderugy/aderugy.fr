import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GRID_HANDS, handCombos, SUIT_COLORS, SUIT_SYMBOLS, type Suit } from "@/lib/solver/cards";
import { betRamp, foldColor, passiveColor, PREFLOP_COLOR } from "@/lib/solver/colors";
import { api, load, SignedOutError, type SpotRow, store } from "../api";
import { buildBook, type RangeBook } from "../ranges";
import { copyText } from "../rangeFormat";
import { catsOf, ZILLA_HINTS, ZILLA_ORDER, zillaLabel, type ZillaCat } from "../zillaCats";
const GROUP_NAMES: Record<string, string> = { m: "Made hands", d: "Draws", c: "Combos" };
import { Card, Combo, cx } from "./pioShared";
import {
  actionLabel,
  unsized,
  after,
  amountOf,
  addAction,
  answerTo,
  canRaise,
  rootState,
  type CardNode,
  comboEquities,
  type DecisionNode,
  engine,
  type Engine,
  evaluate,
  freshTree,
  handsToWeights,
  heroDecision,
  liveCards,
  newDecision,
  newId,
  newUuid,
  nextStreet,
  RAKE_PRESETS,
  rangeEquity,
  goesOn,
  illegal,
  minSize,
  missingActions,
  passiveOf,
  play,
  rangeWeights,
  repaired,
  sameAs,
  ROW_ORDER,
  emptySpot,
  ready,
  splitFor,
  stateWeights,
  weightsToFlopzilla,
  spotName,
  type Spot,
  type SpotAction,
  type SpotNode,
  type State,
  sum,
  textToWeights,
  walk,
  weightsToPio,
  withAction,
  withoutAction,
  withSize,
} from "../spot";

const KEY = "aderugy-desktop.spot.v2";
const DISPLAY_KEY = "aderugy-desktop.spot.display";
const TREE_HIDDEN_KEY = "aderugy-desktop.spot.treeHidden";
const UNSAVED_KEY = "aderugy-desktop.spot.unsaved";
const fmt = (x: number, d = 2) => (Number.isFinite(x) ? String(Math.round(x * 10 ** d) / 10 ** d) : "–");
const sgn = (x: number) => (Number.isFinite(x) ? (x > 0 ? "+" : "") + fmt(x) : "–");
const pct = (x: number, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "–");
const STREET = ["", "", "", "Flop", "Turn", "River"];
const potOf = (s: State) => s.pot + s.hero + s.vil;

/** What the grid's numbers and the categories show: combos, or % of the range there. Tab switches. */
type Display = "combos" | "pct";

const sizeRank = (a: SpotAction) => (a.allin ? 1e6 : (a.size ?? 0));

/** Fold blue, check/call green, bets and raises along the bet ramp, biggest darkest. */
/** Order in a cell or bar, left to right (Pio's): aggressive actions by sizing, largest first, then check / call, then fold. */
function drawOrder(actions: SpotAction[]): number[] {
  const rank = (a: SpotAction) => (a.kind === "bet" || a.kind === "raise" ? 0 : a.kind === "fold" ? 2 : 1);
  return actions.map((_, i) => i).sort((i, j) => rank(actions[i]) - rank(actions[j]) || (sizeRank(actions[j]) - sizeRank(actions[i])) || i - j);
}

function colorsOf(actions: SpotAction[]): string[] {
  const ramp = betRamp();
  const aggr = actions
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => a.kind === "bet" || a.kind === "raise")
    .sort((x, y) => (y.a.kind === "raise" ? 100 : 0) + sizeRank(y.a) - ((x.a.kind === "raise" ? 100 : 0) + sizeRank(x.a)));
  const out: string[] = actions.map((a) => (a.kind === "fold" ? foldColor() : passiveColor()));
  aggr.forEach(({ i }, k) => (out[i] = ramp[Math.min(ramp.length - 1, Math.round((k * (ramp.length - 1)) / Math.max(1, aggr.length - 1)))]));
  return out;
}

/** What the main area shows: villain's range, the node reached, or the whole action tree. */
type Mode = "range" | "tree" | "actions";

/** Follows hero's picks (and dealt cards) from the end of the path, so the line always lands on villain's answer. */
function follow(e: Engine, path: string[]): string[] {
  const p = [...path];
  for (let guard = 0; guard < 40; guard++) {
    const steps = walk(e, p);
    if (steps.length !== p.length + 1) return p.slice(0, steps.length - 1);
    const last = steps[steps.length - 1].node;
    if (last.type === "card") {
      if (last.card && last.next) p.push(last.next);
      else return p;
    } else if (last.actor === "hero") {
      const a = last.actions[last.pick ?? 0];
      if (a && a.kind !== "fold" && a.next) p.push(a.next);
      else return p;
    } else return p;
  }
  return p;
}

/* ---------------------------------------------------------------- suits */

/**
 * Suit filter (Flopzilla's): which suit pairs a click paints. Keys: shape and
 * the two cards' suits, "p:sh" (pair), "s:hh" (suited), "o:sd" (offsuit, high card first).
 */
const SUIT_ORDER = "shdc";
const PAIR_KEYS = ["sh", "sd", "sc", "hd", "hc", "dc"].map((k) => "p:" + k);
const SUITED_KEYS = ["ss", "hh", "dd", "cc"].map((k) => "s:" + k);
const OFFSUIT_KEYS = [...SUIT_ORDER].flatMap((a) => [...SUIT_ORDER].filter((b) => b !== a).map((b) => "o:" + a + b));
const ALL_SUITS = [...PAIR_KEYS, ...SUITED_KEYS, ...OFFSUIT_KEYS];
const suitKey = (combo: string) => {
  const a = combo[1];
  const b = combo[3];
  if (combo[0] !== combo[2]) return (a === b ? "s:" : "o:") + a + b;
  return "p:" + (SUIT_ORDER.indexOf(a) < SUIT_ORDER.indexOf(b) ? a + b : b + a);
};

/**
 * Spot study, Flopzilla-like. First villain's range (the Range step, pastel
 * orange): a base range from the range sets on the left, then reworked on the
 * grid. Then the tree: villain's range split across his actions at each of his
 * decisions, the EV of each hero action. Pick a colour and a frequency, click
 * hands or category funnels; the grid shows the range at its real frequency.
 */
export function SpotPage({ active = true }: { active?: boolean }) {
  const [spot, setSpotRaw] = useState<Spot>(() => {
    const s = load<Spot | null>(KEY, null);
    return s && s.nodes && s.root ? repaired({ ...s, id: s.id ?? newUuid() }) : emptySpot();
  });
  const [path, setPath] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>("tree");
  const [display, setDisplayRaw] = useState<Display>(() => load<Display>(DISPLAY_KEY, "combos"));
  const [suits, setSuits] = useState<Set<string>>(() => new Set(ALL_SUITS));
  const [treeHidden, setTreeHidden] = useState(() => load<boolean>(TREE_HIDDEN_KEY, false));
  const toggleTree = () => {
    setTreeHidden(!treeHidden);
    store(TREE_HIDDEN_KEY, !treeHidden);
  };
  // Manual save (Arthur): edits stay on this PC (draft in localStorage, so nothing is lost on a restart)
  // until Save or Ctrl+S writes the study on the account.
  const [save, setSave] = useState<SaveState>(() => (load<boolean>(UNSAVED_KEY, false) ? { kind: "pending" } : { kind: "idle" }));
  const setSpot = (s: Spot) => {
    setSpotRaw(s);
    store(KEY, s);
    store(UNSAVED_KEY, true);
    setSave({ kind: "pending" });
  };
  /** Another study (opened or new): shown as is, nothing to save until edited. */
  const replaceSpot = (s: Spot, m: Mode = "tree") => {
    setSpotRaw(s);
    store(KEY, s);
    store(UNSAVED_KEY, false);
    setPath([]);
    setMode(m);
    setSave({ kind: "idle" });
  };
  const saveNow = (s: Spot) => {
    setSave({ kind: "saving" });
    api
      .saveSpot(s.id!, spotName(s), s)
      .then(() => {
        // Edited again while saving: still unsaved.
        if (latest.current !== s) return setSave({ kind: "pending" });
        store(UNSAVED_KEY, false);
        setSave({ kind: "saved" });
      })
      .catch((err) => setSave(err instanceof SignedOutError ? { kind: "local" } : { kind: "error", message: String(err.message ?? err) }));
  };

  // Ctrl+N (as in Flopzilla): clear everything, i.e. a new study with an empty tree, from its range.
  // Tab: combos ↔ % of the range.
  const latest = useRef(spot);
  latest.current = spot;
  useEffect(() => {
    if (!active) return;
    const key = (ev: KeyboardEvent) => {
      const typing = ev.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName);
      if (ev.key === "Tab" && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !typing) {
        ev.preventDefault();
        setDisplayRaw((d) => {
          const n = d === "combos" ? "pct" : "combos";
          store(DISPLAY_KEY, n);
          return n;
        });
        return;
      }
      if (!ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
      const k = ev.key.toLowerCase();
      if (k === "s") {
        ev.preventDefault();
        saveNow(latest.current);
      } else if (k === "n") {
        ev.preventDefault();
        replaceSpot(newFrom(latest.current), "range");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const e = useMemo(() => engine(spot), [spot]);
  const [preview, setPreview] = useState<{ name: string; hands: Map<string, number> } | null>(null);
  const pe = useMemo(() => (preview ? engine({ ...spot, range: handsToWeights(preview.hands), rangeName: preview.name }) : null), [preview, spot]);
  const full = useMemo(() => follow(e, path), [e, path]);
  const steps = useMemo(() => walk(e, full), [e, full]);
  const cur = steps[steps.length - 1];

  /** The node after action i of a decision, created if missing. */
  const ensure = (node: DecisionNode, i: number, state: State): { node: DecisionNode; extra: Record<string, SpotNode>; child: string | null } => {
    const a = node.actions[i];
    if (!goesOn(a, node.actor, state)) return { node, extra: {}, child: null };
    if (a.next) return { node, extra: {}, child: a.next };
    const { state: st, closes } = after(a, node.actor, state);
    const extra: Record<string, SpotNode> = {};
    let child: string;
    if (closes) {
      child = newId();
      extra[child] = { id: child, type: "card", card: null, next: null };
    } else {
      const made = answerTo(a, node.actor, st);
      made.forEach((n) => (extra[n.id] = n));
      child = made[0].id;
    }
    return { node: { ...node, actions: node.actions.map((x, j) => (j === i ? { ...x, next: child } : x)) }, extra, child };
  };

  const putNodes = (nodes: Record<string, SpotNode>) => setSpot({ ...spot, nodes: { ...spot.nodes, ...nodes } });

  /** Villain's action i at step k: go down that branch. */
  const playVillain = (k: number, i: number) => {
    const s = steps[k];
    const r = ensure(s.node as DecisionNode, i, s.state);
    if (!r.child) return;
    putNodes({ [r.node.id]: r.node, ...r.extra });
    setPath([...full.slice(0, k), r.child]);
    setMode("tree");
  };

  /** Hero plays action i at step k on this line. */
  const pickHero = (k: number, i: number) => {
    const s = steps[k];
    const r = ensure({ ...(s.node as DecisionNode), pick: i }, i, s.state);
    putNodes({ [r.node.id]: r.node, ...r.extra });
    setPath(full.slice(0, k));
    setMode("tree");
  };

  /** A new hero line at step k (a sizing he typed, or check). The first one becomes the line played. */
  const addHero = (k: number, a: SpotAction) => {
    const s = steps[k];
    const n0 = s.node as DecisionNode;
    const node = withAction(n0, a);
    const i = node.actions.findIndex((x) => x.id === a.id);
    if (n0.actions.length) {
      putNodes({ [node.id]: node });
      return;
    }
    const r = ensure({ ...node, pick: i }, i, s.state);
    putNodes({ [r.node.id]: r.node, ...r.extra });
    setPath(full.slice(0, k));
    setMode("tree");
  };

  /** Tree view: the branch after action i of any node, built if missing (the line on screen doesn't move). */
  const grow = (node: DecisionNode, i: number, state: State) => {
    const r = ensure(node, i, state);
    if (r.child && r.child !== node.actions[i].next) putNodes({ [r.node.id]: r.node, ...r.extra });
  };

  /** Tree view: study the node at the end of this path; hero plays the actions that lead there. */
  const openPath = (p: string[]) => {
    const nodes: Record<string, SpotNode> = {};
    walk(e, p).forEach(({ node }, k) => {
      if (node.type !== "decision" || node.actor !== "hero" || k >= p.length) return;
      const i = node.actions.findIndex((a) => a.next === p[k]);
      if (i >= 0 && i !== (node.pick ?? 0)) nodes[node.id] = { ...node, pick: i };
    });
    if (Object.keys(nodes).length) putNodes(nodes);
    setPath(p);
    setMode("tree");
  };

  const deal = (k: number, card: string) => {
    const s = steps[k];
    const node = s.node as CardNode;
    const board = [...s.state.board, card];
    const extra: Record<string, SpotNode> = {};
    let next = node.next;
    if (!next) {
      const made = spot.heroIp ? [newDecision("villain", false, board)] : heroDecision(false, board);
      made.forEach((n) => (extra[n.id] = n));
      next = made[0].id;
    }
    putNodes({ [node.id]: { ...node, card, next }, ...extra });
    setPath(full.slice(0, k));
    setMode("tree");
  };

  /** A new flop: the tree no longer fits it, it starts over (range kept). */
  const setBoard = (board: string[]) => {
    setSpot({ ...spot, board, ...freshTree(board, spot.heroIp) });
    setPath([]);
    setMode("tree"); // next: hero's hand if missing, else the tree
  };
  const setHand = (hero: string) => {
    setSpot({ ...spot, hero });
    setMode("tree");
  };
  const setRange = (range: Record<string, number>, rangeName?: string) =>
    setSpot({ ...spot, range, rangeName: rangeName ?? spot.rangeName, villainRange: rangeName ? weightsToPio(range) : spot.villainRange });

  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const heroStep = [...steps].reverse().find((s) => s.node.type === "decision" && s.node.actor === "hero");
  // Flopzilla mode: an unsized bet or raise on the line → no EV anywhere below it.
  const evOff = steps.some((st, k) => {
    const nx = steps[k + 1];
    if (st.node.type !== "decision") return false;
    const a = nx ? st.node.actions.find((x) => x.next === nx.id) : st.node.actor === "hero" ? st.node.actions[st.node.pick ?? 0] : undefined;
    return !!a && unsized(a);
  });

  // Copy: right-click menus, and Ctrl+C / Ctrl+V (the range on screen, Pio text; paste loads a range).
  const [copyAt, setCopyAt] = useState<{ x: number; y: number; title: string; weights: () => Record<string, number> } | null>(null);
  const askCopy: CopyAsk = (ev, title, weights) => {
    ev.preventDefault();
    setCopyAt({ x: Math.min(ev.clientX, window.innerWidth - 200), y: ev.clientY, title, weights });
  };
  const clip = useRef<{ copy: () => string; paste: (t: string) => void }>({ copy: () => "", paste: () => {} });
  clip.current = {
    copy: () => weightsToPio(mode === "range" || !ready(spot) ? rangeWeights(spot) : stateWeights(e, cur.state)),
    paste: (t: string) => {
      const w = textToWeights(t);
      if (!Object.keys(w).length) return;
      setRange(w, "Pasted");
      setMode("range");
    },
  };
  useEffect(() => {
    if (!active) return;
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
    const onCopy = (ev: ClipboardEvent) => {
      if (typing(ev.target) || String(window.getSelection() ?? "").trim()) return;
      ev.preventDefault();
      ev.clipboardData?.setData("text/plain", clip.current.copy());
    };
    const onPaste = (ev: ClipboardEvent) => {
      if (typing(ev.target)) return;
      const t = ev.clipboardData?.getData("text/plain") ?? "";
      if (!t.trim()) return;
      ev.preventDefault();
      clip.current.paste(t);
    };
    window.addEventListener("copy", onCopy);
    window.addEventListener("paste", onPaste);
    return () => (window.removeEventListener("copy", onCopy), window.removeEventListener("paste", onPaste));
  }, [active]);

  return (
    <CopyCtx.Provider value={askCopy}>
    <div className="flex h-full min-h-0 flex-col">
      {copyAt && <CopyMenu at={copyAt} onClose={() => setCopyAt(null)} />}
      <LineBar
        evOff={evOff}
        treeHidden={treeHidden}
        onToggleTree={toggleTree}
        saves={<SavesMenu spot={spot} save={save} onOpen={replaceSpot} onSave={() => saveNow(spot)} onRename={(name) => setSpot({ ...spot, name })} />}
        e={e}
        steps={steps}
        mode={mode}
        onRange={() => setMode("range")}
        onActions={() => setMode(mode === "actions" ? "tree" : "actions")}
        onBoard={setBoard}
        onHand={setHand}
        onGo={(k) => (setPath(full.slice(0, k)), setMode("tree"))}
        onVillain={playVillain}
        onHero={pickHero}
        onDeal={deal}
        onChangeNode={(n) => putNodes({ [n.id]: n })}
        onAddHero={addHero}
        onSpot={(s) => {
          setSpot(s);
          setPath([]);
        }}
      />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <RangeTree
          active={active}
          hidden={treeHidden}
          current={spot.rangeName}
          onPick={(name, hands) => (setRange(handsToWeights(hands), name), setMode("range"), setPreview(null))}
          onPreview={setPreview}
        />
        <div className="min-w-0 flex-1 overflow-hidden">
          {pe ? (
            <RangeScreen e={pe} display={display} preview onRange={() => {}} onNext={() => {}} />
          ) : mode === "range" ? (
            <RangeScreen e={e} display={display} onRange={setRange} onNext={() => setMode("tree")} />
          ) : !ready(spot) ? (
            <Setup spot={spot} onBoard={setBoard} onHand={setHand} />
          ) : mode === "actions" ? (
            <TreeScreen e={e} line={steps.map((s) => s.id)} folded={folded} onFolded={setFolded} onChange={(n) => putNodes({ [n.id]: n })} onGrow={grow} onOpen={openPath} />
          ) : cur.node.type === "card" ? (
            <div className="p-4">
              <div className="mb-2 text-[13px] font-semibold">{STREET[cur.state.board.length + 1]}: pick the card</div>
              {sum(cur.state.w) <= 0 && <Unreached />}
              <Deck e={e} state={cur.state} current={null} onPick={(c) => deal(steps.length - 1, c)} />
            </div>
          ) : cur.node.actor === "villain" ? (
            <VillainScreen
              e={e}
              node={cur.node}
              state={cur.state}
              heroStep={heroStep}
              steps={steps}
              display={display}
              suits={suits}
              onSuits={setSuits}
              onChange={(n) => putNodes({ [n.id]: n })}
              onHero={pickHero}
              onVillain={(i) => playVillain(steps.length - 1, i)}
              evOff={evOff}
            />
          ) : (
            <div className="p-6">
              <div className="mb-2 text-[13px] font-semibold">Hero</div>
              <div className="w-72 rounded-lg border border-line bg-surface p-2">
                <ActionMenu
                  key={cur.id}
                  node={cur.node}
                  state={cur.state}
                  values={heroValues(e, cur.node, cur.state)}
                  onPick={(i) => pickHero(steps.length - 1, i)}
                  onChange={(n) => putNodes({ [n.id]: n })}
                  onAdd={(a) => addHero(steps.length - 1, a)}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
    </CopyCtx.Provider>
  );
}

/** Before the tree: the flop and hero's hand, picked here (or from the line bar). */
function Setup({ spot, onBoard, onHand }: { spot: Spot; onBoard: (cards: string[]) => void; onHand: (combo: string) => void }) {
  const hero = [spot.hero.slice(0, 2), spot.hero.slice(2, 4)].filter(Boolean);
  return (
    <div className="flex flex-wrap gap-8 p-6">
      {spot.board.length < 3 && (
        <div>
          <div className="mb-2 text-[13px] font-semibold">Flop</div>
          <CardPicker count={3} value={spot.board} dead={hero} title="Pick 3 cards" onDone={onBoard} big />
        </div>
      )}
      {!spot.hero && (
        <div>
          <div className="mb-2 text-[13px] font-semibold">Hero's hand</div>
          <CardPicker count={2} value={hero} dead={spot.board} title="Pick 2 cards" onDone={(c) => onHand(c.join(""))} big />
        </div>
      )}
    </div>
  );
}

function Unreached() {
  return <div className="mb-3 rounded-md bg-inset px-3 py-2 text-[12px] text-muted">Villain never gets here: no hand of his range takes this line. Give some hands this action earlier on the line.</div>;
}

/* ------------------------------------------------------------- line bar */

function useOutside(ref: React.RefObject<HTMLElement | null>, on: boolean, close: () => void) {
  useEffect(() => {
    if (!on) return;
    const down = (ev: MouseEvent) => ref.current && !ref.current.contains(ev.target as Node) && close();
    const key = (ev: KeyboardEvent) => ev.key === "Escape" && close();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [ref, on, close]);
}

function Pop({ open, onClose, children, className }: { open: boolean; onClose: () => void; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, open, onClose);
  if (!open) return null;
  return (
    <div ref={ref} className={cx("absolute top-8 z-40 rounded-md border border-line bg-surface p-1.5 shadow-xl", className)}>
      {children}
    </div>
  );
}

/** Right-click on a range (preflop, a street, one of villain's actions): copy it as Pio or Flopzilla text. */
type CopyAsk = (ev: React.MouseEvent, title: string, weights: () => Record<string, number>) => void;
const CopyCtx = createContext<CopyAsk>(() => {});

function CopyMenu({ at, onClose }: { at: { x: number; y: number; title: string; weights: () => Record<string, number> }; onClose: () => void }) {
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    const off = (ev: MouseEvent) => !(ev.target instanceof Element && ev.target.closest("[data-copy-menu]")) && onClose();
    const esc = (ev: KeyboardEvent) => ev.key === "Escape" && onClose();
    window.addEventListener("mousedown", off);
    window.addEventListener("keydown", esc);
    return () => (window.removeEventListener("mousedown", off), window.removeEventListener("keydown", esc));
  }, [onClose]);
  const copy = (kind: "Pio" | "Flopzilla") => {
    const w = at.weights();
    copyText(kind === "Pio" ? weightsToPio(w) : weightsToFlopzilla(w)).then(() => (setDone(kind), setTimeout(onClose, 500)));
  };
  return (
    <div data-copy-menu className="fixed z-50 w-48 rounded-md border border-line bg-surface p-1 text-[12px] shadow-lg" style={{ left: at.x, top: at.y }}>
      <div className="truncate px-2 py-1 text-[11px] text-muted">{at.title}</div>
      {(["Pio", "Flopzilla"] as const).map((k) => (
        <button key={k} type="button" onClick={() => copy(k)} className="flex w-full items-center rounded px-2 py-1 text-left hover:bg-inset">
          Copy {k}
          {done === k && <span className="ml-auto text-accent">✓</span>}
        </button>
      ))}
    </div>
  );
}

function LineBar({
  treeHidden,
  onToggleTree,
  saves,
  e,
  steps,
  mode,
  onRange,
  onActions,
  onBoard,
  onHand,
  onGo,
  onVillain,
  onHero,
  onDeal,
  onChangeNode,
  onAddHero,
  onSpot,
  evOff,
}: {
  treeHidden: boolean;
  onToggleTree: () => void;
  saves: React.ReactNode;
  e: Engine;
  steps: ReturnType<typeof walk>;
  mode: Mode;
  onRange: () => void;
  onActions: () => void;
  onBoard: (cards: string[]) => void;
  onHand: (combo: string) => void;
  onGo: (k: number) => void;
  onVillain: (k: number, i: number) => void;
  onHero: (k: number, i: number) => void;
  onDeal: (k: number, card: string) => void;
  onChangeNode: (n: DecisionNode) => void;
  onAddHero: (k: number, a: SpotAction) => void;
  evOff: boolean;
  onSpot: (s: Spot) => void;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const close = () => setMenu(null);
  const toggle = (id: string) => setMenu(menu === id ? null : id);
  const last = steps.length - 1;
  const hero = [e.spot.hero.slice(0, 2), e.spot.hero.slice(2, 4)].filter(Boolean);
  const rangeCombos = sum(Float64Array.from(e.combos, (c) => c.w));
  const askCopy = useContext(CopyCtx);
  return (
    <div className="relative flex h-10 shrink-0 items-center gap-1 border-b border-line bg-surface px-3 text-[12px]">
      <button
        type="button"
        onClick={onToggleTree}
        aria-label="Range tree"
        aria-pressed={!treeHidden}
        title={treeHidden ? "Show the range tree" : "Hide the range tree"}
        className={cx("-ml-1 rounded p-1 hover:bg-inset hover:text-foreground", treeHidden ? "text-muted" : "text-foreground")}
      >
        <SidebarIcon filled={!treeHidden} />
      </button>
      {saves}
      <span className="mx-1 h-5 w-px bg-line" />
      <button
        type="button"
        onClick={onRange}
        onContextMenu={(ev) => askCopy(ev, "Villain's range", () => rangeWeights(e.spot))}
        className={cx("flex items-center gap-1.5 rounded px-1.5 py-0.5 font-medium text-[#1a1a19]", mode === "range" ? "ring-2 ring-foreground/70" : "opacity-80 hover:opacity-100")}
        style={{ backgroundColor: PREFLOP_COLOR }}
        title={`Villain's range${e.spot.rangeName ? `: ${e.spot.rangeName}` : ""}`}
      >
        Range
        <span className="tabular-nums opacity-70">{fmt(rangeCombos, 0)}</span>
      </button>
      <span className="text-muted/60">›</span>
      <span className="relative">
        <button
          type="button"
          onClick={() => toggle("board")}
          className={cx("flex items-center gap-0.5 rounded-md px-1 py-1", e.spot.board.length ? "hover:bg-inset" : "font-semibold text-accent hover:bg-accent/10")}
          title="Flop: click to pick it"
        >
          {e.spot.board.length ? e.spot.board.map((c) => <Card key={c} card={c} />) : "Flop ?"}
        </button>
        <Pop open={menu === "board"} onClose={close} className="left-0">
          <CardPicker count={3} value={e.spot.board} dead={hero} title="Flop" onDone={(cards) => (close(), onBoard(cards))} />
        </Pop>
      </span>
      <span className="relative">
        <button
          type="button"
          onClick={() => toggle("hand")}
          className={cx("rounded-md px-1.5 py-1", e.spot.hero ? "hover:bg-inset" : "font-semibold text-accent hover:bg-accent/10")}
          title="Hero's hand: click to pick it"
        >
          {e.spot.hero ? <Combo combo={e.spot.hero} /> : "Hand ?"}
        </button>
        <Pop open={menu === "hand"} onClose={close} className="left-0">
          <CardPicker count={2} value={hero} dead={e.spot.board} title="Hero's hand" onDone={(cards) => (close(), onHand(cards.join("")))} />
        </Pop>
      </span>

      {ready(e.spot) && steps.map((s, k) => {
        if (s.node.type === "card") {
          const node = s.node;
          return (
            <span key={s.id} className="relative flex items-center gap-1">
              <span className="text-muted/60">›</span>
              <button type="button" onClick={() => toggle(s.id)} className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-inset">
                {node.card ? <Card card={node.card} /> : <span className="font-semibold text-accent">{STREET[s.state.board.length + 1]} ?</span>}
                <span className="text-[10px] text-muted">▾</span>
              </button>
              <Pop open={menu === s.id} onClose={close} className="left-0">
                <Deck e={e} state={s.state} current={node.card} small onPick={(c) => (close(), onDeal(k, c))} />
              </Pop>
            </span>
          );
        }
        const node = s.node;
        const colors = colorsOf(node.actions);
        if (node.actor === "hero") {
          const pick = node.pick ?? 0;
          const none = !node.actions.length;
          return (
            <span key={s.id} className="relative flex items-center gap-1">
              <span className="text-muted/60">›</span>
              <button
                type="button"
                onClick={() => toggle(s.id)}
                className={cx("flex items-center gap-1 rounded px-1.5 py-0.5 font-medium", none ? "font-semibold text-accent hover:bg-accent/10" : "text-[#1a1a19]")}
                style={none ? undefined : { backgroundColor: colors[pick] }}
                title={none ? "Hero's action" : "Hero's action on this line: ▾ for the other branches"}
              >
                {none ? "Hero ?" : actionLabel(node.actions[pick])}
                <span className="text-[10px]">▾</span>
              </button>
              <Pop open={menu === s.id} onClose={close} className="left-3 w-72">
                <ActionMenu
                  node={node}
                  state={s.state}
                  values={heroValues(e, node, s.state)}
                  onPick={(i) => (close(), onHero(k, i))}
                  onChange={onChangeNode}
                  onAdd={(a) => (node.actions.length || close(), onAddHero(k, a))}
                />
              </Pop>
            </span>
          );
        }
        // Villain.
        const next = steps[k + 1];
        if (k === last || !next) {
          return (
            <span key={s.id} className="flex items-center gap-1">
              <span className="text-muted/60">›</span>
              <button
                type="button"
                onClick={() => onGo(k)}
                className={cx("rounded px-1.5 py-0.5", mode === "tree" ? "bg-inset font-semibold text-foreground" : "text-muted hover:bg-inset hover:text-foreground")}
                title="Villain's split here"
              >
                Villain
              </button>
              {node.actions.map((a, i) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={!goesOn(a, "villain", s.state)}
                  onClick={() => onVillain(k, i)}
                  onContextMenu={(ev) => askCopy(ev, `Villain ${actionLabel(a).toLowerCase()}`, () => stateWeights(e, s.state, node, i))}
                  title={a.kind === "fold" ? "" : `Continue after villain's ${actionLabel(a).toLowerCase()}`}
                  className="rounded border px-1.5 py-0.5 disabled:opacity-40"
                  style={{ borderColor: colors[i], color: colors[i] }}
                >
                  {actionLabel(a)}
                  {a.kind !== "fold" && a.kind !== "check" && amountOf(a, "villain", s.state) > 0 && ` ${fmt(amountOf(a, "villain", s.state), 1)}`}
                </button>
              ))}
            </span>
          );
        }
        const i = node.actions.findIndex((a) => a.next === next.id);
        return (
          <span key={s.id} className="relative flex items-center gap-1">
            <span className="text-muted/60">›</span>
            <button
              type="button"
              onClick={() => onGo(k)}
              onContextMenu={(ev) => askCopy(ev, `Villain ${actionLabel(node.actions[i]).toLowerCase()}`, () => stateWeights(e, s.state, node, i))}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-inset"
              title="Back to villain's split here · right-click: copy this range"
            >
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
              {actionLabel(node.actions[i])}
            </button>
          </span>
        );
      })}

      {ready(e.spot) && (
        <button
          type="button"
          onClick={onActions}
          aria-label="Action tree"
          aria-pressed={mode === "actions"}
          title="Action tree"
          className={cx("ml-auto rounded p-1", mode === "actions" ? "bg-accent/15 text-accent" : "text-muted hover:bg-inset hover:text-foreground")}
        >
          <BranchIcon />
        </button>
      )}
      <span className={cx("relative", !ready(e.spot) && "ml-auto")}>
        <button type="button" onClick={() => toggle("spot")} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted hover:bg-inset hover:text-foreground" title="Pot, stacks, position, rake, EQR">
          <span className="tabular-nums">
            Pot {fmt(e.spot.potBb)} · {fmt(e.spot.stackBb)} · {e.spot.heroIp ? "IP" : "OOP"}
          </span>
          <span className="text-[10px]">▾</span>
        </button>
        <Pop open={menu === "spot"} onClose={close} className="right-0 w-[300px] p-3">
          <SpotForm spot={e.spot} onChange={onSpot} />
        </Pop>
      </span>
    </div>
  );
}

/** Pick `count` cards (flop, hero's hand): click them in turn; done when there are enough. */
function CardPicker({ count, value, dead, title, onDone, big = false }: { count: number; value: string[]; dead: string[]; title: string; onDone: (cards: string[]) => void; big?: boolean }) {
  const [sel, setSel] = useState<string[]>([]);
  const deadSet = new Set(dead);
  const click = (c: string) => {
    const next = sel.includes(c) ? sel.filter((x) => x !== c) : [...sel, c];
    if (next.length === count) onDone(next);
    else setSel(next);
  };
  return (
    <div className="p-1">
      <div className="mb-1.5 flex items-center justify-between px-0.5 text-[11px] text-muted">
        <span>
          {title}: pick {count - sel.length} more
        </span>
        <span className="flex gap-0.5 opacity-60">
          {value.map((c) => (
            <Card key={c} card={c} />
          ))}
        </span>
      </div>
      <div className="inline-grid gap-1" style={{ gridTemplateColumns: `repeat(13, ${big ? 40 : 30}px)` }}>
        {"shdc".split("").map((s) =>
          "AKQJT98765432".split("").map((r) => {
            const c = `${r}${s}`;
            return (
              <PickCard
                key={c}
                card={c}
                big={big}
                on={sel.includes(c)}
                off={deadSet.has(c)}
                current={!sel.length && value.includes(c)}
                onClick={() => click(c)}
              />
            );
          }),
        )}
      </div>
    </div>
  );
}

/** One card of a picker: a face with the rank over the suit in the suit's colour; picked = filled with that colour. */
function PickCard({
  card,
  big = false,
  on = false,
  off = false,
  current = false,
  title,
  foot,
  onClick,
}: {
  card: string;
  big?: boolean;
  on?: boolean;
  off?: boolean;
  current?: boolean;
  title?: string;
  foot?: React.ReactNode;
  onClick: () => void;
}) {
  const suit = card[1] as Suit;
  const fill = suit === "s" ? "#52525b" : SUIT_COLORS[suit];
  return (
    <button
      type="button"
      disabled={off}
      onClick={onClick}
      title={title}
      aria-label={card}
      className={cx(
        "flex flex-col items-center rounded-md border text-center leading-none transition-[transform,border-color] duration-75",
        big ? "pb-1 pt-1.5" : "pb-0.5 pt-1",
        off ? "border-transparent opacity-[0.12]" : on ? "border-white/80 shadow-md" : "border-line bg-surface hover:-translate-y-px hover:border-foreground/50",
        current && !on && "ring-2 ring-accent",
      )}
      style={on ? { backgroundColor: fill } : undefined}
    >
      <span className={cx("font-bold", big ? "text-[15px]" : "text-[12px]")} style={{ color: on ? "#fff" : `var(--suit-${suit})` }}>
        {card[0]}
      </span>
      <span className={cx(big ? "mt-0.5 text-[13px]" : "text-[10px]")} style={{ color: on ? "#fff" : `var(--suit-${suit})` }}>
        {SUIT_SYMBOLS[suit]}
      </span>
      {foot && <span className="w-full px-0.5">{foot}</span>}
    </button>
  );
}

/* ------------------------------------------------------------- saves */

type SaveState = { kind: "idle" | "pending" | "saving" | "saved" | "local" } | { kind: "error"; message: string };

function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function SidebarIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <path d="M6 2.75v10.5" />
      {filled && <rect x="2" y="3" width="4" height="10" fill="currentColor" stroke="none" opacity="0.45" />}
    </svg>
  );
}

function BranchIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
      <circle cx="3" cy="8" r="1.7" />
      <circle cx="13" cy="3" r="1.7" />
      <circle cx="13" cy="13" r="1.7" />
      <path d="M4.7 8h2.6M11.3 3H9.3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.2l1.5 1.5H13c.69 0 1.25.56 1.25 1.25v6.5c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z" />
    </svg>
  );
}

/**
 * The study's name and where it is kept; the menu lists the saved studies
 * (open, delete), renames this one and starts a new one. Saving is manual: the Save
 * button beside it (or Ctrl+S); opening another study with unsaved edits asks first.
 */
function SavesMenu({
  spot,
  save,
  onOpen,
  onSave,
  onRename,
}: {
  spot: Spot;
  save: SaveState;
  onOpen: (s: Spot, mode?: Mode) => void;
  onSave: () => void;
  onRename: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SpotRow[] | "signed_out" | null>(null);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  /** Row id (or "new") clicked while the study has unsaved edits: the next click discards them. */
  const [discard, setDiscard] = useState<string | null>(null);
  const unsaved = save.kind === "pending" || save.kind === "error";
  const guard = (id: string, go: () => void) => {
    if (unsaved && id !== spot.id && discard !== id) return setDiscard(id);
    setDiscard(null);
    go();
  };
  const refresh = () =>
    api
      .spots()
      .then((rows) => (setList(rows), setErr("")))
      .catch((x) => (x instanceof SignedOutError ? setList("signed_out") : setErr(String(x.message ?? x))));
  useEffect(() => {
    if (open) refresh();
  }, [open, save.kind === "saved"]); // eslint-disable-line react-hooks/exhaustive-deps

  const openRow = (row: SpotRow) =>
    api
      .spot(row.id)
      .then((r) => {
        const data = r.data as Spot;
        if (!data?.nodes || !data.root) throw new Error("This study can't be read");
        onOpen(repaired({ ...data, id: r.id, name: r.name }));
        setOpen(false);
      })
      .catch((x) => setErr(String(x.message ?? x)));
  const remove = (row: SpotRow) =>
    api
      .deleteSpot(row.id)
      .then(() => {
        setConfirm(null);
        if (row.id === spot.id) onOpen(newFrom(spot), "range");
        refresh();
      })
      .catch((x) => setErr(String(x.message ?? x)));

  const status =
    save.kind === "local"
      ? { dot: "bg-amber-400", text: "On this PC only: sign in (Settings) to save on aderugy.fr" }
      : save.kind === "error"
        ? { dot: "bg-red-500", text: `Not saved: ${save.message}` }
        : save.kind === "pending"
          ? { dot: "bg-amber-400", text: "Unsaved changes (Ctrl+S)" }
          : save.kind === "saving"
            ? { dot: "bg-muted animate-pulse", text: "Saving…" }
            : { dot: "bg-emerald-500", text: save.kind === "saved" ? "Saved on aderugy.fr" : "No changes" };
  const field = "w-full rounded border border-line bg-inset px-2 py-1 text-[12px]";
  return (
    <span className="relative flex items-center">
      <button type="button" onClick={() => setOpen(!open)} className="flex max-w-[220px] items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-inset" title={status.text}>
        <FolderIcon />
        <span className="truncate font-medium">{spotName(spot)}</span>
        <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", status.dot)} />
      </button>
      {(unsaved || save.kind === "saving") && (
        <button
          type="button"
          onClick={onSave}
          disabled={save.kind === "saving"}
          className="ml-1 rounded-md bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-accent/25 disabled:opacity-60"
          title="Save on aderugy.fr (Ctrl+S)"
        >
          {save.kind === "saving" ? "Saving…" : "Save"}
        </button>
      )}
      <Pop open={open} onClose={() => (setOpen(false), setConfirm(null), setDiscard(null))} className="left-0 w-[300px] p-2">
        <input key={spot.id} defaultValue={spot.name} placeholder={spotName(spot)} onChange={(ev) => onRename(ev.target.value)} className={field} title="Name" />
        <div className="mt-1 flex items-center gap-1.5 px-0.5 text-[10px] text-muted">
          <span className={cx("h-1.5 w-1.5 rounded-full", status.dot)} />
          {status.text}
        </div>
        <div className="mt-2 max-h-[300px] overflow-auto border-t border-line pt-1">
          {list === "signed_out" ? (
            <div className="p-2 text-[11px] text-muted">Sign in to aderugy.fr (Settings) to keep your studies.</div>
          ) : list === null ? (
            <div className="p-2 text-[11px] text-muted">Loading…</div>
          ) : list.length === 0 ? (
            <div className="p-2 text-[11px] text-muted">No saved study yet.</div>
          ) : (
            list.map((row) => (
              <div key={row.id} className={cx("group flex items-center gap-1 rounded px-1.5 py-1 hover:bg-inset", row.id === spot.id && "bg-accent/10")}>
                <button type="button" onClick={() => guard(row.id, () => openRow(row))} className="min-w-0 flex-1 truncate text-left" title="Open">
                  {row.name || "Untitled"}
                </button>
                {discard === row.id && <span className="shrink-0 rounded bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-400">Discard changes? Click again</span>}
                <span className="shrink-0 text-[10px] text-muted">{ago(row.updated_at)}</span>
                {confirm === row.id ? (
                  <button type="button" onClick={() => remove(row)} className="shrink-0 rounded bg-red-500/15 px-1.5 text-[10px] font-semibold text-red-400">
                    Delete?
                  </button>
                ) : (
                  <button type="button" onClick={() => setConfirm(row.id)} className="shrink-0 px-1 text-muted opacity-0 hover:text-red-400 group-hover:opacity-100" title="Delete">
                    ×
                  </button>
                )}
              </div>
            ))
          )}
        </div>
        {err && <div className="mt-1 px-1 text-[11px] text-red-400">{err}</div>}
        <button type="button" onClick={() => guard("new", () => (onOpen(newFrom(spot), "range"), setOpen(false)))} className="mt-1.5 w-full rounded bg-inset py-1 text-muted hover:text-foreground" title="Ctrl+N">
          {discard === "new" ? "Discard changes? Click again" : "+ New study"}
        </button>
      </Pop>
    </span>
  );
}

/** A new study with nothing picked (flop, hand, range); pot, stack, position, rake and EQR carry over. */
function newFrom(s: Spot): Spot {
  return emptySpot(s);
}

/** A typed size: "4x", "x4" or "4" for a raise (× the bet faced), "33%" or "33" for a bet; NaN otherwise. */
function parseSize(text: string, kind: SpotAction["kind"]): number {
  const t = text.trim().toLowerCase().replace(",", ".");
  const unit = kind === "raise" ? /^[x×]\s*|\s*[x×]$/ : /\s*%$/;
  const n = t.replace(unit, "");
  return n ? Number(n) : NaN;
}

/** Inline sizing editor: Enter saves, Escape or blur cancels, empty = no sizing. */
function SizeInput({ action, bad, onSave, onCancel }: { action: SpotAction; bad: (size: number) => string | null; onSave: (size: number | undefined) => void; onCancel: () => void }) {
  const [v, setV] = useState(action.size == null ? "" : String(action.size));
  const save = () => {
    const t = v.trim().replace(",", ".");
    if (!t) return onSave(undefined);
    const x = parseSize(t, action.kind);
    if (x > 0 && !bad(x)) onSave(x);
  };
  const typed = parseSize(v, action.kind);
  const why = typed > 0 && typed !== action.size ? bad(typed) : null;
  return (
    <span className="flex items-center gap-1" onClick={(ev) => ev.stopPropagation()}>
      <span>{action.kind === "raise" ? "Raise ×" : "Bet %"}</span>
      <input
        autoFocus
        value={v}
        onChange={(ev) => setV(ev.target.value)}
        onKeyDown={(ev) => {
          ev.stopPropagation();
          if (ev.key === "Enter") save();
          if (ev.key === "Escape") onCancel();
        }}
        onBlur={onCancel}
        onFocus={(ev) => ev.target.select()}
        placeholder={action.kind === "raise" ? "3" : "75"}
        title={why ?? undefined}
        className={cx("w-12 rounded border bg-inset px-1 py-0 text-foreground", why ? "border-red-500" : "border-line")}
      />
    </span>
  );
}

const resizable = (a: SpotAction) => a.kind === "bet" || a.kind === "raise";

/** Why this size can't be given to that action here: illegal, or already one of the node's. */
function badSize(node: DecisionNode, a: SpotAction, size: number, state: State): string | null {
  const next = { ...a, size, allin: undefined };
  return illegal(next, node.actor, state) ?? (sameAs({ ...node, actions: node.actions.filter((b) => b.id !== a.id) }, next, state) ? "Already there" : null);
}

/** Hero's EV for each action, counted from this decision (NaN with no sizing). */
function heroValues(e: Engine, node: DecisionNode, state: State): number[] {
  return evaluate(e, node.id, state, "hero").actions!.map((v, i) => (unsized(node.actions[i]) ? NaN : v + state.heroAdded));
}

/**
 * The actions of any decision, hero's or villain's: resize or remove each one,
 * add any legal one that is missing. `values`: hero's EV of each action.
 */
function ActionMenu({
  node,
  state,
  values,
  onPick,
  onChange,
  onAdd = (a) => onChange(node.actor === "villain" ? addAction(node, a) : withAction(node, a)),
}: {
  node: DecisionNode;
  state: State;
  values?: number[];
  onPick?: (i: number) => void;
  onChange: (n: DecisionNode) => void;
  onAdd?: (a: SpotAction) => void;
}) {
  const [size, setSize] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const colors = colorsOf(node.actions);
  const missing = missingActions(node, state);
  const canSize = !state.facing || canRaise(node.actor, state);
  const x = parseSize(size, state.facing ? "raise" : "bet");
  const typed: SpotAction = { id: "", kind: state.facing ? "raise" : "bet", size: x, next: null };
  const why = x > 0 ? badSize(node, typed, x, state) : size.trim() ? (state.facing ? "4x" : "33%") : null;
  const add = () => {
    if (!(x > 0) || why) return;
    onAdd({ ...typed, id: newId() });
    setSize("");
  };
  const best = values?.length ? values.reduce((b, v, i) => (v > values[b] || Number.isNaN(values[b]) ? i : b), 0) : -1;
  const chip = "rounded bg-inset px-2 py-0.5 text-muted hover:text-foreground";
  return (
    <div className="text-[12px]">
      {node.actions.map((a, i) => {
        const wrong = illegal(a, node.actor, state);
        const amount = a.kind === "bet" || a.kind === "raise" ? amountOf(a, node.actor, state) : 0;
        const face = (
          <>
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: colors[i] }} />
            <span className={cx(i === best && "font-semibold", wrong && "text-red-400 line-through")} title={wrong ?? undefined}>
              {actionLabel(a)}
            </span>
            {amount > 0 && <span className="tabular-nums text-muted">{fmt(amount, 1)}</span>}
            {values && <span className="ml-auto tabular-nums text-muted">{sgn(values[i])}</span>}
          </>
        );
        return (
          <div key={a.id} className={cx("flex items-center gap-2 rounded px-2 py-1 hover:bg-inset", onPick && (node.pick ?? 0) === i && "bg-inset")}>
            {editing === a.id ? (
              <span className="flex flex-1 items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
                <SizeInput action={a} bad={(y) => badSize(node, a, y, state)} onSave={(y) => (setEditing(null), onChange(withSize(node, i, y)))} onCancel={() => setEditing(null)} />
              </span>
            ) : onPick ? (
              <button type="button" onClick={() => onPick(i)} onDoubleClick={() => resizable(a) && setEditing(a.id)} className="flex flex-1 items-center gap-2 text-left">
                {face}
              </button>
            ) : (
              <span onDoubleClick={() => resizable(a) && setEditing(a.id)} className="flex flex-1 items-center gap-2">
                {face}
              </span>
            )}
            {resizable(a) && editing !== a.id && (
              <button type="button" title="Sizing" aria-label={`Sizing of ${actionLabel(a)}`} onClick={() => setEditing(a.id)} className="text-muted hover:text-foreground">
                ✎
              </button>
            )}
            {node.actions.length > 1 && (
              <button type="button" title="Remove" aria-label={`Remove ${actionLabel(a)}`} onClick={() => onChange(withoutAction(node, i))} className="text-muted hover:text-red-400">
                ×
              </button>
            )}
          </div>
        );
      })}
      <div className={cx("flex flex-wrap items-center gap-1 px-1", node.actions.length > 0 && "mt-1 border-t border-line pt-1.5")}>
        {missing.map((a) => (
          <button key={`${a.kind}${a.size ?? ""}${a.allin ? "!" : ""}`} type="button" onClick={() => onAdd(a)} className={chip} aria-label={`Add ${actionLabel(a)}`}>
            {a.size == null ? actionLabel(a) : a.kind === "bet" ? `${a.size}%` : `${a.size}x`}
          </button>
        ))}
        {canSize && (
          <span className="flex items-center gap-1">
            <input
              value={size}
              onChange={(ev) => setSize(ev.target.value)}
              onKeyDown={(ev) => ev.key === "Enter" && add()}
              placeholder={state.facing ? "4x" : "33%"}
              aria-label={state.facing ? "Raise ×" : "Bet %"}
              title={why ?? `${state.facing ? "Raise ×" : "Bet %"} · min ${minSize(node.actor, state)}`}
              className={cx("w-14 rounded border bg-inset px-1.5 py-0.5", why ? "border-red-500" : "border-line")}
            />
            <button type="button" onClick={add} className={chip} aria-label="Add this sizing" title="Add">
              +
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

/** A "+" that opens the actions of a decision. */
function EditActions(props: Parameters<typeof ActionMenu>[0]) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative">
      <button
        type="button"
        onMouseDown={(ev) => open && ev.stopPropagation()}
        onClick={() => setOpen(!open)}
        aria-label={`Actions of ${props.node.actor}`}
        aria-expanded={open}
        title="Actions"
        className={cx("rounded-md border border-dashed px-2 py-0.5 text-[13px]", open ? "border-accent text-accent" : "border-line text-muted hover:border-foreground/50 hover:text-foreground")}
      >
        +
      </button>
      <Pop open={open} onClose={() => setOpen(false)} className="left-0 w-72">
        <ActionMenu {...props} />
      </Pop>
    </span>
  );
}

/* ---------------------------------------------------------- action tree */

/**
 * The whole tree, one row per decision or card: its actions (click: show or
 * hide what follows, built if missing), "+" to edit them, the player's name to
 * study that node.
 */
function TreeScreen({
  e,
  line,
  folded,
  onFolded,
  onChange,
  onGrow,
  onOpen,
}: {
  e: Engine;
  line: string[];
  folded: Set<string>;
  onFolded: (s: Set<string>) => void;
  onChange: (n: DecisionNode) => void;
  onGrow: (n: DecisionNode, i: number, s: State) => void;
  onOpen: (path: string[]) => void;
}) {
  const rows = useMemo(() => {
    const out: { node: SpotNode; state: State; path: string[]; via?: { a: SpotAction; color: string } }[] = [];
    const visit = (id: string, state: State, path: string[], via?: { a: SpotAction; color: string }) => {
      const node = e.spot.nodes[id];
      if (!node || path.length > 60) return;
      out.push({ node, state, path, via });
      if (node.type === "card") {
        if (node.card && node.next) visit(node.next, nextStreet(state, node.card, e.combos), [...path, node.next]);
        return;
      }
      const colors = colorsOf(node.actions);
      node.actions.forEach((a, i) => {
        if (!a.next || folded.has(a.next) || !goesOn(a, node.actor, state)) return;
        visit(a.next, play(e, node, i, state).state, [...path, a.next], { a, color: colors[i] });
      });
    };
    visit(e.spot.root, rootState(e), []);
    return out;
  }, [e, folded]);
  const toggle = (node: DecisionNode, i: number, state: State) => {
    const next = node.actions[i].next;
    if (!next || !e.spot.nodes[next]) return onGrow(node, i, state);
    const s = new Set(folded);
    if (!s.delete(next)) s.add(next);
    onFolded(s);
  };
  return (
    <div className="h-full overflow-auto p-4 pb-64 text-[12px]">
      {rows.map(({ node, state, path, via }) => {
        const colors = node.type === "decision" ? colorsOf(node.actions) : [];
        const total = sum(state.w);
        const freqs = node.type === "decision" && node.actor === "villain" ? splitFor(node, e.combos, state.board) : null;
        return (
          <div key={path.join("/")} className={cx("flex w-max items-center gap-1.5 rounded py-1 pr-2 hover:bg-inset/50", line.includes(node.id) && "bg-inset/60")} style={{ paddingLeft: 8 + path.length * 22 }}>
            {via && (
              <span className="flex items-center gap-1 text-muted">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: via.color }} />
                {actionLabel(via.a)}
                <span className="text-muted/60">›</span>
              </span>
            )}
            {node.type === "card" ? (
              <button type="button" onClick={() => onOpen(path)} className="flex items-center gap-1 rounded px-1 py-0.5 font-semibold hover:bg-inset">
                {STREET[state.board.length + 1]} {node.card ? <Card card={node.card} /> : <span className="text-accent">?</span>}
              </button>
            ) : (
              <>
                <button type="button" onClick={() => onOpen(path)} className="rounded px-1 py-0.5 font-semibold hover:bg-inset hover:text-accent" title={`Study · pot ${fmt(potOf(state))}`}>
                  {node.actor === "hero" ? "Hero" : "Villain"}
                </button>
                {node.actions.map((a, i) => {
                  const on = goesOn(a, node.actor, state);
                  const shown = on && !!a.next && !folded.has(a.next);
                  const wrong = illegal(a, node.actor, state);
                  const amount = a.kind === "bet" || a.kind === "raise" ? amountOf(a, node.actor, state) : 0;
                  const share = freqs && total > 0 ? state.w.reduce((t, w, k) => t + w * (freqs[k][i] ?? 0), 0) / total : NaN;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      disabled={!on}
                      onClick={() => toggle(node, i, state)}
                      aria-expanded={on ? shown : undefined}
                      title={wrong ?? undefined}
                      className={cx("flex items-center gap-1 rounded-md px-2 py-0.5 font-medium tabular-nums text-[#1a1a19] enabled:hover:brightness-110", on && !shown && "opacity-60", wrong && "line-through outline outline-2 outline-red-500")}
                      style={{ backgroundColor: colors[i] }}
                    >
                      {actionLabel(a)}
                      {amount > 0 && <span className="opacity-70">{fmt(amount, 1)}</span>}
                      {Number.isFinite(share) && <span className="opacity-70">{pct(share, 0)}</span>}
                      {on && <span className="text-[9px]">{shown ? "▾" : "▸"}</span>}
                    </button>
                  );
                })}
                <EditActions node={node} state={state} onChange={onChange} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* --------------------------------------------------------- main screen */

function Funnel({ color }: { color: string }) {
  return (
    <svg width="11" height="12" viewBox="0 0 11 12" aria-hidden>
      <path d="M0.5 0.5h10L6.5 6v5l-2 -1V6z" fill={color} />
    </svg>
  );
}

/* ----------------------------------------------------------- range sets */

/**
 * The range sets of the Ranges page, as a tree: set › position › situation ›
 * action. Clicking an action loads that range (absolute weights) as villain's
 * base range, to rework on the Range step.
 */
type TreeLeaf = { kind: "leaf"; key: string; label: string; name: string; hands: Map<string, number>; color: string; combos: number };
type TreeFolder = { kind: "folder"; key: string; label: string; children: TreeNode[] };
type TreeNode = TreeLeaf | TreeFolder;

/** A folder with a single child is merged into it ("BB › vs open vs BTN"), and a folder holding one range becomes that range. */
function squash(n: TreeNode): TreeNode {
  if (n.kind === "leaf") return n;
  const children = n.children.map(squash);
  if (children.length !== 1) return { ...n, children };
  const [c] = children;
  return { ...c, label: `${n.label} › ${c.label}` };
}

function RangeTree({
  active,
  hidden,
  current,
  onPick,
  onPreview,
}: {
  active: boolean;
  /** Hidden from the line bar: kept mounted, so its folders and scroll are as left when shown again. */
  hidden: boolean;
  current?: string;
  onPick: (name: string, hands: Map<string, number>) => void;
  onPreview: (p: { name: string; hands: Map<string, number> } | null) => void;
}) {
  const [book, setBook] = useState<RangeBook | null>(null);
  const [state, setState] = useState<"loading" | "signed_out" | "error" | "ok">("loading");
  const [open, setOpen] = useState<Set<string>>(() => new Set(load<string[]>("aderugy-desktop.spot.tree", [])));
  const asked = useRef(false);
  const [width, setWidth] = useState(() => load<number>("aderugy-desktop.spot.treeW", 220));
  const drag = (ev: React.MouseEvent) => {
    ev.preventDefault();
    const x0 = ev.clientX;
    const w0 = width;
    let w = w0;
    const move = (m: MouseEvent) => setWidth((w = Math.max(160, Math.min(600, w0 + m.clientX - x0))));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.style.cursor = "";
      store("aderugy-desktop.spot.treeW", w);
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  useEffect(() => {
    if (!active || asked.current) return;
    asked.current = true;
    api
      .ranges()
      .then((rows) => (setBook(buildBook(rows)), setState("ok")))
      .catch((x) => setState(x instanceof SignedOutError ? "signed_out" : "error"));
  }, [active]);
  const flip = (k: string) => {
    const n = new Set(open);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setOpen(n);
    store("aderugy-desktop.spot.tree", [...n]);
  };
  const tree = useMemo<TreeNode[]>(() => {
    if (!book) return [];
    return book.collections.map((col) => {
      const charts = book.charts.filter((c) => c.collection === col);
      const positions = book.positions.filter((p) => charts.some((c) => c.hero === p));
      const kids: TreeNode[] = positions.map((p) => ({
        kind: "folder",
        key: `${col}|${p}`,
        label: p,
        children: charts
          .filter((c) => c.hero === p)
          .map((c): TreeNode => {
            const k = `${col}|${p}|${c.villain ?? ""}|${c.situation}`;
            const label = `${c.situation}${c.villain ? ` vs ${c.villain}` : ""}`;
            return {
              kind: "folder",
              key: k,
              label,
              children: c.actions.map((a) => ({
                kind: "leaf",
                key: `${k}|${a.name}`,
                label: a.name,
                name: `${col} · ${p} ${label} · ${a.name}`,
                hands: a.hands,
                color: a.color,
                combos: [...a.hands].reduce((s, [h, f]) => s + handCombos(h).length * Math.min(1, f), 0),
              })),
            };
          }),
      }));
      // The set keeps its own row; everything below it is squashed.
      return { kind: "folder", key: col, label: col, children: kids.map(squash) };
    });
  }, [book]);
  const render = (n: TreeNode, depth: number): React.ReactNode => {
    const pad = { paddingLeft: 4 + depth * 10 };
    if (n.kind === "leaf")
      return (
        <button
          key={n.key}
          type="button"
          onClick={() => onPick(n.name, n.hands)}
          onMouseEnter={() => onPreview({ name: n.name, hands: n.hands })}
          onMouseLeave={() => onPreview(null)}
          title={`${n.label}: click to load as villain's range (${fmt(n.combos, 0)} combos)`}
          className={cx("flex w-full items-center gap-1.5 rounded py-0.5 pr-1 text-left hover:bg-inset", current === n.name && "bg-accent/15 text-accent")}
          style={pad}
        >
          <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: n.color }} />
          <span className="min-w-0 flex-1 truncate first-letter:uppercase">{n.label}</span>
          <span className="tabular-nums text-[10px] text-muted">{fmt(n.combos, 0)}</span>
        </button>
      );
    return (
      <div key={n.key}>
        <button type="button" onClick={() => flip(n.key)} title={n.label} className="flex w-full items-center gap-1 rounded py-0.5 pr-1 text-left hover:bg-inset" style={pad}>
          <span className={cx("inline-block w-2.5 text-[9px] text-muted transition-transform", open.has(n.key) && "rotate-90")}>▶</span>
          <span className={cx("min-w-0 flex-1 truncate", depth === 0 && "font-semibold")}>{n.label}</span>
        </button>
        {open.has(n.key) && n.children.map((c) => render(c, depth + 1))}
      </div>
    );
  };
  return (
    <div className={cx("relative shrink-0 flex-col border-r border-line bg-surface/40 text-[12px]", hidden ? "hidden" : "flex")} style={{ width }} onMouseLeave={() => onPreview(null)}>
      <div
        onMouseDown={drag}
        onDoubleClick={() => (setWidth(220), store("aderugy-desktop.spot.treeW", 220))}
        title="Drag to resize · double-click: default width"
        className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize hover:bg-accent/40"
      />
      <div className="px-3 pb-1 pt-2.5 text-[11px] text-muted" title="Hover a range: preview it. Click: load it.">
        Ranges
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {state === "loading" && <div className="px-2 py-1 text-muted">Loading…</div>}
        {state === "signed_out" && <div className="px-2 py-1 text-muted">Sign in to aderugy.fr (Settings) to see your range sets.</div>}
        {state === "error" && <div className="px-2 py-1 text-muted">Couldn&apos;t load the range sets.</div>}
        {tree.map((n) => render(n, 0))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- suit filter */

const SYM: Record<string, string> = { s: "♠", h: "♥", d: "♦", c: "♣" };
function SuitPair({ k }: { k: string }) {
  return (
    <span className="inline-flex leading-none">
      {[k[2], k[3]].map((x, i) => (
        <span key={i} style={{ color: `var(--suit-${x})` }}>
          {SYM[x]}
        </span>
      ))}
    </span>
  );
}

/** Flopzilla's suit selection (postflop steps only): a click on the grid paints only the suit pairs switched on here. */
function SuitPicker({ suits, onChange }: { suits: Set<string>; onChange: (s: Set<string>) => void }) {
  const flip = (k: string) => {
    const n = new Set(suits);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    onChange(n);
  };
  const group = (label: string, keys: string[]) => {
    const all = keys.every((k) => suits.has(k));
    return (
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={() => {
            const n = new Set(suits);
            keys.forEach((k) => (all ? n.delete(k) : n.add(k)));
            onChange(n);
          }}
          className={cx("mr-0.5 rounded px-1 py-0.5 text-[10px]", all ? "text-foreground" : "text-muted")}
          title={all ? "None of these" : "All of these"}
        >
          {label}
        </button>
        {keys.map((k) => (
          <button key={k} type="button" onClick={() => flip(k)} className={cx("rounded px-0.5 py-0.5 text-[11px]", suits.has(k) ? "bg-inset ring-1 ring-line" : "opacity-25 hover:opacity-60")}>
            <SuitPair k={k} />
          </button>
        ))}
      </div>
    );
  };
  const every = suits.size === ALL_SUITS.length;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
      <button type="button" onClick={() => onChange(new Set(ALL_SUITS))} className={cx("rounded px-1.5 py-0.5", every ? "text-muted" : "bg-accent/15 text-accent")} title="Paint every combo">
        Suits{every ? "" : " ×"}
      </button>
      {group("Pairs", PAIR_KEYS)}
      {group("Suited", SUITED_KEYS)}
      {group("Offsuit", OFFSUIT_KEYS)}
    </div>
  );
}

/* ----------------------------------------------------------------- grid */

type Cell = { w: number; full: number; segs: number[]; eq: number };

/**
 * The 13×13 grid at real frequency: a hand's colours fill the share of its
 * combos that is there at this point (half of top pair called → half-empty
 * cells after). Click or drag paints, right-click takes the hand out.
 */
/** Dark outline so white text reads on any action colour and on the dark part of a partly filled cell. */
const HALO = { textShadow: "0 0 2px rgba(0,0,0,.95), 0 0 1px rgba(0,0,0,.95), 0 1px 1px rgba(0,0,0,.6)" };

/**
 * Cell size of a 13-wide grid in whole screen pixels. With Windows scaling (125 %, 150 %)
 * fractional cells are rounded one by one, which makes the gaps uneven or hides them.
 */
function useCellPx(box: React.RefObject<HTMLElement | null>): { w: number; h: number; gap: number } {
  const [px, setPx] = useState({ w: 50, h: 38, gap: 1 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      if (!width) return; // page hidden
      const dpr = window.devicePixelRatio || 1;
      const gap = Math.max(1, Math.round(dpr));
      const w = Math.max(1, Math.floor((width * dpr - 12 * gap) / 13));
      const next = { w: w / dpr, h: Math.round(w / 1.3) / dpr, gap: gap / dpr };
      setPx((p) => (p.w === next.w && p.h === next.h && p.gap === next.gap ? p : next));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    window.addEventListener("resize", measure); // also a change of zoom or screen
    return () => (seen.disconnect(), window.removeEventListener("resize", measure));
  }, [box]);
  return px;
}

function HandGrid({
  cells,
  colors,
  order,
  total,
  display,
  onPaint,
  onUnpaint,
}: {
  cells: Map<string, Cell>;
  colors: string[];
  order?: number[];
  total: number;
  display: Display;
  onPaint: (h: string) => void;
  onUnpaint: (h: string) => void;
}) {
  const painting = useRef(false);
  useEffect(() => {
    const up = () => (painting.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);
  const box = useRef<HTMLDivElement>(null);
  const px = useCellPx(box);
  return (
    <div ref={box} style={{ maxWidth: "calc((100vh - 150px) * 1.3)" }}>
    <div
      className="grid w-max select-none overflow-hidden rounded-md bg-line"
      style={{ gridTemplateColumns: `repeat(13, ${px.w}px)`, gridAutoRows: `${px.h}px`, gap: px.gap }}
      onMouseLeave={() => (painting.current = false)}
    >
      {GRID_HANDS.map((h) => {
        const a = cells.get(h);
        const live = !!a && a.full > 0;
        const on = live && a.w > 1e-9;
        return (
          <div
            key={h}
            onMouseDown={(ev) => {
              if (!live || ev.button !== 0) return;
              painting.current = true;
              onPaint(h);
            }}
            onMouseEnter={() => live && painting.current && onPaint(h)}
            onContextMenu={(ev) => {
              ev.preventDefault();
              if (live) onUnpaint(h);
            }}
            title={on ? `${h} · ${fmt(a.w, 2)} of ${a.full} combos · ${pct(a.w / total, 1)} of the range · hero eq ${pct(a.eq, 0)}` : h}
            className={cx("relative cursor-pointer overflow-hidden", live ? "bg-surface" : "bg-inset")}
          >
            {on && (
              // Like the Pio grid: the height is the share of the hand still there, filled from the bottom; actions split it across.
              <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${Math.min(100, (a.w / a.full) * 100)}%` }}>
                {(order ?? a.segs.map((_, i) => i)).map((i) => (
                  <span key={i} className="h-full" style={{ width: `${(a.segs[i] / a.w) * 100}%`, backgroundColor: colors[i] }} />
                ))}
              </span>
            )}
            <span className={cx("absolute left-1 top-0.5 text-[11px] font-semibold leading-none", on ? "text-white" : "text-muted/50")} style={on ? HALO : undefined}>{h}</span>
            {on && (
              <span className="absolute bottom-0.5 right-1 text-[10px] font-medium leading-none tabular-nums text-white/90" style={HALO}>{display === "pct" ? fmt((a.w / total) * 100, 1) : fmt(a.w, 2)}</span>
            )}
          </div>
        );
      })}
    </div>
    </div>
  );
}

type Row = { id: string; w: number; segs: number[] };

/** Hand categories with their funnel: click = give them the colour and frequency picked; right-click = only them on the grid. */
function Categories({
  rows,
  colors,
  order,
  total,
  display,
  filter,
  onFilter,
  onFunnel,
  funnelTitle,
}: {
  rows: Row[];
  colors: string[];
  order?: number[];
  total: number;
  display: Display;
  filter: string | null;
  onFilter: (r: string | null) => void;
  onFunnel: (r: string) => void;
  funnelTitle: (r: string) => string;
}) {
  return (
    <div className="flex w-[300px] shrink-0 flex-col overflow-y-auto">
      <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted">
        <span title="Click a funnel: those hands take the colour and frequency picked. Right-click a row: only them on the grid. Tab: combos ↔ %.">Categories</span>
        <span className="tabular-nums">{fmt(total, 1)} combos</span>
      </div>
      {rows.map((r, n) => {
        const main = r.segs.indexOf(Math.max(...r.segs));
        const group = r.id[0];
        return (
          <div key={r.id}>
          {(n === 0 || rows[n - 1].id[0] !== group) && <div className={cx("px-1 pb-0.5 text-[10px] uppercase tracking-wide text-muted/70", n > 0 && "mt-2")}>{GROUP_NAMES[group]}</div>}
          <div
            onContextMenu={(ev) => {
              ev.preventDefault();
              onFilter(filter === r.id ? null : r.id);
            }}
            className={cx("group flex items-center gap-1.5 rounded px-1 py-[3px] text-[12px]", filter === r.id ? "bg-accent/15" : "hover:bg-inset")}
          >
            <button type="button" onClick={() => onFunnel(r.id)} aria-label={`Paint ${zillaLabel(r.id)}`} title={funnelTitle(r.id)} className="flex h-4 w-4 items-center justify-center rounded hover:bg-surface">
              <Funnel color={colors[main] ?? PREFLOP_COLOR} />
            </button>
            <button type="button" onClick={() => onFilter(filter === r.id ? null : r.id)} className="w-[150px] truncate text-left" title={`${zillaLabel(r.id)}${ZILLA_HINTS[r.id as ZillaCat] ? `: ${ZILLA_HINTS[r.id as ZillaCat]}` : ""} · click: only these hands on the grid`}>
              {zillaLabel(r.id)}
            </button>
            <span className="relative h-3.5 flex-1 overflow-hidden rounded-sm bg-inset">
              <span className="absolute inset-y-0 left-0 flex" style={{ width: `${Math.min(100, (r.w / total) * 100 * 2.2)}%` }}>
                {(order ?? r.segs.map((_, i) => i)).map((i) => (
                  <span key={i} className="h-full" style={{ width: `${(r.segs[i] / r.w) * 100}%`, backgroundColor: colors[i] }} />
                ))}
              </span>
            </span>
            <span className="w-11 text-right tabular-nums text-muted">{display === "pct" ? pct(r.w / total, 1) : fmt(r.w, 1)}</span>
          </div>
          </div>
        );
      })}
    </div>
  );
}

function FilterTag({ filter, onClear }: { filter: string | null; onClear: () => void }) {
  if (!filter) return null;
  return (
    <div className="mb-1.5 flex items-center gap-2 text-[11px]">
      <span className="rounded bg-accent/15 px-1.5 py-0.5 text-accent">{zillaLabel(filter)} only</span>
      <button type="button" onClick={onClear} className="text-muted hover:text-foreground">
        × show all
      </button>
    </div>
  );
}

function FreqSlider({ freq, onChange, title }: { freq: number; onChange: (x: number) => void; title: string }) {
  return (
    <label className="ml-2 flex items-center gap-2 text-muted" title={title}>
      <input type="range" min={0} max={100} step={5} value={freq} onChange={(ev) => onChange(Number(ev.target.value))} className="w-28 accent-[var(--accent)]" />
      <span className="flex items-center text-foreground">
        <input
          type="number"
          min={0}
          max={100}
          step={1}
          value={freq}
          onChange={(ev) => onChange(Math.max(0, Math.min(100, Math.round(Number(ev.target.value) || 0))))}
          onFocus={(ev) => ev.target.select()}
          className="w-12 rounded border border-line bg-inset px-1 py-0.5 text-right tabular-nums"
          aria-label="Frequency"
        />
        %
      </span>
    </label>
  );
}

/** Live combos per hand (not blocked by the board or hero's cards): a full cell. */
function liveCount(e: Engine, board: string[]): Map<string, number> {
  const dead = new Set([...board, e.spot.hero.slice(0, 2), e.spot.hero.slice(2, 4)]);
  return new Map(GRID_HANDS.map((h) => [h, handCombos(h).filter((c) => !dead.has(c.slice(0, 2)) && !dead.has(c.slice(2, 4))).length]));
}

/* ------------------------------------------------------------ range step */

/** Villain's range before any action: load a base range (tree on the left, or paste), then paint it. */
function RangeScreen({
  e,
  display,
  preview = false,
  onRange,
  onNext,
}: {
  e: Engine;
  display: Display;
  /** Hovered in the range tree: read-only, the loaded range is untouched. */
  preview?: boolean;
  onNext: () => void;
  onRange: (w: Record<string, number>, name?: string) => void;
}) {
  const [freq, setFreq] = useState(100);
  const [filter, setFilter] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [copied, setCopied] = useState(false);
  const board = e.spot.board;
  const weights = useMemo(() => rangeWeights(e.spot), [e.spot]);
  const catsOfCombo = useMemo(() => e.combos.map((c) => catsOf(c.combo, board)), [e, board]);
  const eqs = comboEquities(e.spot.hero, board, e.combos);
  const w0 = useMemo(() => Float64Array.from(e.combos, (c) => c.w), [e]);
  const total = sum(w0);
  const live = useMemo(() => liveCount(e, board), [e, board]);
  const dead = useMemo(() => new Set([...board, e.spot.hero.slice(0, 2), e.spot.hero.slice(2, 4)]), [e, board]);
  const cells = useMemo(() => {
    const m = new Map<string, Cell>();
    for (const h of GRID_HANDS) m.set(h, { w: 0, full: live.get(h) ?? 0, segs: [0], eq: 0 });
    e.combos.forEach((c, k) => {
      if (filter && !catsOfCombo[k].has(filter)) return;
      const cell = m.get(c.hand)!;
      cell.w += c.w;
      cell.segs[0] += c.w;
      cell.eq += c.w * eqs[k];
    });
    for (const cell of m.values()) cell.eq = cell.w > 0 ? cell.eq / cell.w : NaN;
    return m;
  }, [e, filter, catsOfCombo, eqs, live]);

  const rows = useMemo(() => {
    if (board.length < 3) return [];
    const m = new Map<string, number>();
    e.combos.forEach((c, k) => catsOfCombo[k].forEach((r) => m.set(r, (m.get(r) ?? 0) + c.w)));
    return ZILLA_ORDER.filter((r) => m.has(r)).map((r) => ({ id: r, w: m.get(r)!, segs: [m.get(r)!] }));
  }, [e, catsOfCombo]);

  const set = (combos: string[], x: number) => {
    const next = { ...weights };
    for (const c of combos) {
      if (x > 0) next[c] = x;
      else delete next[c];
    }
    onRange(next);
  };
  const ofHand = (h: string) => handCombos(h).filter((c) => !dead.has(c.slice(0, 2)) && !dead.has(c.slice(2, 4)) && (!filter || catsOf(c, board).has(filter)));

  return (
    <div className="flex h-full min-h-0 gap-4 p-4">
      <div className="flex min-w-0 flex-[1.35] flex-col">
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="rounded-md px-2 py-1 font-medium text-[#1a1a19] ring-2 ring-foreground/80" style={{ backgroundColor: PREFLOP_COLOR }} title="Villain's range before any action">
            Range <span className="tabular-nums opacity-70">{fmt(total, 0)}</span>
          </span>
          {preview ? (
            <span className="rounded-md border border-dashed border-muted/60 px-2 py-1 text-muted" title="Hovered range, not loaded. Click it in the tree to load it.">
              Preview · click to load
            </span>
          ) : (
            <>
          <FreqSlider freq={freq} onChange={setFreq} title="Weight of the hands you click (0: take them out)" />
          <button
            type="button"
            onClick={() => onRange(Object.fromEntries(GRID_HANDS.flatMap((h) => handCombos(h)).map((c) => [c, 1])))}
            className="ml-auto rounded px-2 py-1 text-muted hover:bg-inset hover:text-foreground"
            title="Every hand in the range"
          >
            All
          </button>
          <button type="button" onClick={() => onRange({})} className="rounded px-2 py-1 text-muted hover:bg-inset hover:text-foreground" title="Empty the range">
            Clear
          </button>
          <button type="button" onClick={onNext} className="rounded bg-accent px-2.5 py-1 font-semibold text-white hover:opacity-90" title="Range done: on to the flop and the tree">
            {!e.spot.board.length ? "Flop ›" : !e.spot.hero ? "Hand ›" : "Tree ›"}
          </button>
            </>
          )}
        </div>
        <FilterTag filter={filter} onClear={() => setFilter(null)} />
        <HandGrid cells={cells} colors={[PREFLOP_COLOR]} total={total} display={display} onPaint={(h) => set(ofHand(h), freq / 100)} onUnpaint={(h) => set(ofHand(h), 0)} />
      </div>

      <Categories
        rows={rows}
        colors={[PREFLOP_COLOR]}
        total={total}
        display={display}
        filter={filter}
        onFilter={setFilter}
        onFunnel={(r) => set(e.combos.filter((c) => catsOf(c.combo, board).has(r)).map((c) => c.combo), freq / 100)}
        funnelTitle={(r) => `${zillaLabel(r)}: weight ${freq}%`}
      />

      <div className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto">
        <div className="rounded-lg border border-line bg-surface p-3 text-[12px]">
          <div className="mb-1 flex items-center justify-between text-muted">
            <span>Villain range</span>
            <button
              type="button"
              onClick={() => copyText(weightsToPio(weights)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1200)))}
              className="rounded px-1.5 py-0.5 hover:bg-inset hover:text-foreground"
              title="Copy in Pio format"
            >
              {copied ? "Copied" : "Copy Pio"}
            </button>
          </div>
          <div className="truncate font-medium" title={e.spot.rangeName}>
            {e.spot.rangeName ?? "Custom"}
          </div>
          <div className="mt-1.5 flex justify-between tabular-nums">
            <span className="text-muted">Combos</span>
            <span>
              {fmt(total, 1)} · {pct(total / 1326, 1)}
            </span>
          </div>
          <div className="flex justify-between tabular-nums">
            <span className="flex items-center gap-1 text-muted">
              {e.spot.hero ? <Combo combo={e.spot.hero} /> : "Hero"} equity
            </span>
            <span className="font-semibold">{pct(rangeEquity(eqs, w0), 2)}</span>
          </div>
        </div>
        {!preview && (
        <div className="rounded-lg border border-line bg-surface p-3 text-[12px]">
          <div className="mb-1 text-muted">Paste a range</div>
          <textarea value={paste} onChange={(ev) => setPaste(ev.target.value)} rows={3} placeholder="Pio, Flopzilla or PokerStove" className="w-full rounded border border-line bg-inset px-2 py-1 font-mono text-[11px]" />
          <button
            type="button"
            disabled={!paste.trim()}
            onClick={() => {
              onRange(textToWeights(paste), "Pasted");
              setPaste("");
            }}
            className="mt-1 w-full rounded bg-inset py-1 text-muted hover:text-foreground disabled:opacity-40"
          >
            Load
          </button>
        </div>
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------- villain step */

function VillainScreen({
  e,
  node,
  state,
  heroStep,
  steps,
  display,
  suits,
  onSuits,
  onChange,
  onHero,
  onVillain,
  evOff,
}: {
  e: Engine;
  node: DecisionNode;
  state: State;
  heroStep: ReturnType<typeof walk>[number] | undefined;
  steps: ReturnType<typeof walk>;
  display: Display;
  suits: Set<string>;
  onSuits: (s: Set<string>) => void;
  onChange: (n: DecisionNode) => void;
  onHero: (k: number, i: number) => void;
  onVillain: (i: number) => void;
  evOff: boolean;
}) {
  const colors = colorsOf(node.actions);
  const passive = passiveOf(node.actions);
  const firstActive = node.actions.findIndex((a) => a.kind === "call" || a.kind === "bet");
  // Kept by id: adding or resizing an action moves the others.
  const [brushId, setBrushId] = useState(node.actions[Math.max(0, firstActive)]?.id);
  const setBrush = (i: number) => setBrushId(node.actions[i].id);
  const [sizing, setSizing] = useState<number | null>(null);
  const askCopy = useContext(CopyCtx);
  const found = node.actions.findIndex((a) => a.id === brushId);
  const brush = found >= 0 ? found : Math.max(0, firstActive);
  const [freq, setFreq] = useState(100);
  const [filter, setFilter] = useState<string | null>(null);

  const freqs = useMemo(() => splitFor(node, e.combos, state.board), [node, e, state.board]);
  const eqs = comboEquities(e.spot.hero, state.board, e.combos);
  const catsOfCombo = useMemo(() => e.combos.map((c) => catsOf(c.combo, state.board)), [e, state.board]);
  const total = sum(state.w);
  const out = useMemo(() => evaluate(e, node.id, state, "villain"), [e, node, state]);
  const live = useMemo(() => liveCount(e, state.board), [e, state.board]);

  const rows = useMemo(() => {
    const m = new Map<string, Row>();
    e.combos.forEach((_, k) => {
      const w = state.w[k];
      if (w <= 0) return;
      for (const r of catsOfCombo[k]) {
        const cur = m.get(r) ?? { id: r, w: 0, segs: node.actions.map(() => 0) };
        cur.w += w;
        freqs[k].forEach((x, i) => (cur.segs[i] += w * x));
        m.set(r, cur);
      }
    });
    return ZILLA_ORDER.filter((r) => m.has(r)).map((r) => m.get(r)!);
  }, [e, state, node, freqs, catsOfCombo]);

  const cells = useMemo(() => {
    const m = new Map<string, Cell>();
    for (const h of GRID_HANDS) m.set(h, { w: 0, full: live.get(h) ?? 0, segs: node.actions.map(() => 0), eq: 0 });
    e.combos.forEach((c, k) => {
      const w = filter && !catsOfCombo[k].has(filter) ? 0 : state.w[k];
      if (w <= 0) return;
      const cell = m.get(c.hand)!;
      cell.w += w;
      cell.eq += w * eqs[k];
      freqs[k].forEach((x, i) => (cell.segs[i] += w * x));
    });
    for (const cell of m.values()) cell.eq = cell.w > 0 ? cell.eq / cell.w : NaN;
    return m;
  }, [e, state, node, freqs, filter, catsOfCombo, eqs, live]);

  /**
   * A hand can take several actions: painting sets the brush's frequency only. The other
   * active actions keep theirs (scaled down if they no longer fit) and the passive one
   * (fold, else check) takes what is left. Set raise 50 %, then call 50 %: raise 50 / call 50.
   */
  const mix = (cur: number[]) => {
    const x = freq / 100;
    const f = node.actions.map((_, i) => (i === brush || i === passive ? 0 : (cur[i] ?? 0)));
    const others = f.reduce((a, b) => a + b, 0);
    const room = 1 - x;
    if (others > room + 1e-9) for (let i = 0; i < f.length; i++) f[i] *= room / others;
    f[brush] += x;
    f[passive] += Math.max(0, 1 - f.reduce((a, b) => a + b, 0));
    return f;
  };
  const assign = (test: (k: number) => boolean) => {
    const combos = { ...node.split!.combos };
    e.combos.forEach((c, k) => {
      if (state.w[k] > 0 && suits.has(suitKey(c.combo)) && test(k)) combos[c.combo] = mix(freqs[k]);
    });
    onChange({ ...node, split: { rows: node.split!.rows, combos } });
  };
  const paintHand = (h: string) => assign((k) => e.combos[k].hand === h && (!filter || catsOfCombo[k].has(filter)));
  const unpaintHand = (h: string) => {
    const combos = { ...node.split!.combos };
    for (const c of handCombos(h)) if (suits.has(suitKey(c))) delete combos[c];
    onChange({ ...node, split: { rows: node.split!.rows, combos } });
  };
  const clearAll = () => {
    const rowsAll = Object.fromEntries(ROW_ORDER.map((r) => [r, node.actions.map((_, i) => (i === passive ? 1 : 0))]));
    onChange({ ...node, split: { rows: rowsAll, combos: {} } });
  };

  const heroNode = heroStep?.node as DecisionNode | undefined;
  const heroOut = heroStep && heroNode ? evaluate(e, heroNode.id, heroStep.state, "hero") : null;
  const heroK = heroStep ? steps.indexOf(heroStep) : -1;
  const heroColors = heroNode ? colorsOf(heroNode.actions) : [];
  const base = heroStep?.state.heroAdded ?? 0;
  const eqAll = rangeEquity(eqs, state.w);

  return (
    <div className="flex h-full min-h-0 gap-4 p-4">
      <div className="flex min-w-0 flex-[1.35] flex-col">
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12px]">
          {node.actions.map((a, i) =>
            sizing === i ? (
              <span key={a.id} className="flex items-center rounded-md px-2 py-1 font-medium text-[#1a1a19] ring-2 ring-foreground/80" style={{ backgroundColor: colors[i] }}>
                <SizeInput action={a} bad={(x) => badSize(node, a, x, state)} onSave={(x) => (setSizing(null), onChange(withSize(node, i, x)))} onCancel={() => setSizing(null)} />
              </span>
            ) : (
            <button
              key={a.id}
              type="button"
              onClick={() => setBrush(i)}
              onDoubleClick={() => resizable(a) && setSizing(i)}
              onContextMenu={(ev) => askCopy(ev, `Villain ${actionLabel(a).toLowerCase()}`, () => stateWeights(e, state, node, i))}
              title={resizable(a) ? "Paint with this action · double-click: change its sizing · right-click: copy its range" : "Paint with this action · right-click: copy its range"}
              className={cx("flex items-center gap-1.5 rounded-md px-2 py-1 font-medium text-[#1a1a19]", brush === i ? "ring-2 ring-foreground/80" : "opacity-60 hover:opacity-90")}
              style={{ backgroundColor: colors[i] }}
            >
              {actionLabel(a)}
              <span className="tabular-nums opacity-70">{pct(out.parts![i].freq, 0)}</span>
            </button>
            ),
          )}
          <EditActions
            node={node}
            state={state}
            onChange={(n) => {
              const added = n.actions.find((a) => !node.actions.some((b) => b.id === a.id));
              if (added) setBrushId(added.id);
              onChange(n);
            }}
          />
          <FreqSlider freq={freq} onChange={setFreq} title="Share of the hands you click that takes this action (the rest folds)" />
          <button
            type="button"
            onClick={clearAll}
            className="ml-auto rounded px-2 py-1 text-muted hover:bg-inset hover:text-foreground"
            title={`Every hand to ${actionLabel(node.actions[passive]).toLowerCase()}`}
          >
            Clear
          </button>
        </div>
        <SuitPicker suits={suits} onChange={onSuits} />
        <FilterTag filter={filter} onClear={() => setFilter(null)} />
        {total <= 0 && <Unreached />}
        <HandGrid cells={cells} colors={colors} order={drawOrder(node.actions)} total={total} display={display} onPaint={(h) => cells.get(h)!.w > 0 && paintHand(h)} onUnpaint={unpaintHand} />
      </div>

      <Categories
        rows={rows}
        colors={colors}
        order={drawOrder(node.actions)}
        total={total}
        display={display}
        filter={filter}
        onFilter={setFilter}
        onFunnel={(r) => assign((k) => catsOfCombo[k].has(r))}
        funnelTitle={(r) => `${zillaLabel(r)}: ${freq}% ${actionLabel(node.actions[brush]).toLowerCase()}`}
      />

      <div className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto">
        {heroNode && heroOut && !evOff && (
          <div className="rounded-lg border border-line bg-surface p-3">
            <div className="flex items-baseline justify-between text-[12px] text-muted">
              <span>Hero · {STREET[heroStep!.state.board.length]}</span>
              <span>Pot {fmt(potOf(heroStep!.state))}</span>
            </div>
            {heroNode.actions.map((a, i) => {
              const v = heroOut.actions![i] + base;
              const on = (heroNode.pick ?? 0) === i;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => onHero(heroK, i)}
                  className={cx("mt-1 flex w-full items-baseline gap-2 rounded px-1.5 text-left", on ? "py-1" : "py-0.5 text-muted hover:bg-inset")}
                >
                  <span className="h-2.5 w-2.5 shrink-0 self-center rounded-sm" style={{ backgroundColor: heroColors[i] }} />
                  <span className={cx(on ? "text-[14px] font-semibold text-foreground" : "text-[12px]")}>{actionLabel(a)}</span>
                  {heroOut.best === i && <span className="text-[10px] text-accent">best</span>}
                  <span className={cx("ml-auto tabular-nums", on ? "text-[22px] font-semibold text-foreground" : "text-[12px]")}>{sgn(v)}</span>
                </button>
              );
            })}
            <div className="mt-1 text-right text-[10px] text-muted">EV bb</div>
          </div>
        )}

        <div className="rounded-lg border border-line bg-surface p-3 text-[12px]">
          <div className="mb-1.5 flex justify-between text-muted">
            <span>Villain</span>
            <span>{evOff ? "freq · hero eq" : "freq · hero eq · EV"}</span>
          </div>
          {node.actions.map((a, i) => (
            <button
              key={a.id}
              type="button"
              disabled={!goesOn(a, "villain", state)}
              onClick={() => onVillain(i)}
              onContextMenu={(ev) => askCopy(ev, `Villain ${actionLabel(a).toLowerCase()}`, () => stateWeights(e, state, node, i))}
              title={a.kind === "fold" ? "" : `Continue after villain's ${actionLabel(a).toLowerCase()}`}
              className="group flex w-full items-center gap-2 rounded px-1 py-0.5 text-left tabular-nums enabled:hover:bg-inset"
            >
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
              <span className="flex-1">
                {actionLabel(a)}
                {a.kind !== "fold" && <span className="ml-1 text-muted opacity-0 group-hover:opacity-100">›</span>}
              </span>
              <span className="w-12 text-right">{pct(out.parts![i].freq, 0)}</span>
              <span className="w-10 text-right text-muted">{a.kind === "fold" ? "" : pct(out.parts![i].eq, 0)}</span>
              {!evOff && <span className="w-12 text-right">{sgn(out.parts![i].value + base)}</span>}
            </button>
          ))}
        </div>

        <div className="rounded-lg border border-line bg-surface p-3 text-[12px]">
          <div className="mb-1 flex items-center justify-between">
            <Combo combo={e.spot.hero} />
            <span className="text-muted">vs range</span>
          </div>
          <div className="flex justify-between tabular-nums">
            <span className="text-muted">Equity</span>
            <span className="font-semibold">{pct(eqAll, 2)}</span>
          </div>
          <div className="flex justify-between tabular-nums text-muted">
            <span>Pot · behind</span>
            <span>
              {fmt(potOf(state))} · {fmt(Math.min(state.heroBehind, state.vilBehind))}
            </span>
          </div>
          <label className="mt-1.5 flex items-center justify-between gap-2" title="Hero's equity realisation for lines that stop after this node, before the river. Empty: the one before (study default in ▾ Pot).">
            <span className="text-muted">EQR here</span>
            <span className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                max={200}
                value={node.eqr ?? ""}
                placeholder={String(state.eqr)}
                onChange={(ev) => onChange({ ...node, eqr: ev.target.value === "" ? undefined : Math.max(0, Number(ev.target.value)) })}
                className="w-14 rounded border border-line bg-inset px-1.5 py-0.5 text-right tabular-nums"
              />
              %
            </span>
          </label>
          <div className="mt-1.5 text-[10px] leading-snug text-muted">
            Rake {e.spot.rake.pct}% cap {e.spot.rake.capBb}bb
          </div>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- deck */

function Deck({ e, state, current, small = false, onPick }: { e: Engine; state: State; current: string | null; small?: boolean; onPick: (c: string) => void }) {
  const live = useMemo(() => new Set(liveCards(e.spot, state.board)), [e, state.board]);
  const eqByCard = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of live) {
      const ns = nextStreet(state, c, e.combos);
      m.set(c, rangeEquity(comboEquities(e.spot.hero, ns.board, e.combos), ns.w));
    }
    return m;
  }, [e, state, live]);
  return (
    <div className="inline-grid gap-1" style={{ gridTemplateColumns: `repeat(13, ${small ? 30 : 40}px)` }}>
      {"shdc".split("").map((s) =>
        "AKQJT98765432".split("").map((r) => {
          const c = `${r}${s}`;
          const on = live.has(c);
          const eq = eqByCard.get(c) ?? NaN;
          const known = Number.isFinite(eq);
          return (
            <PickCard
              key={c}
              card={c}
              big={!small}
              off={!on}
              current={current === c}
              onClick={() => onPick(c)}
              title={on ? (known ? `Hero eq ${pct(eq, 1)}` : "No villain hand left here") : ""}
              foot={
                on && (
                  <span
                    className="mt-0.5 block rounded-sm text-[9px] font-semibold tabular-nums text-foreground/90"
                    style={known ? { backgroundColor: `hsl(${Math.round(Math.max(0, Math.min(1, eq * 2)) * 125)} 55% 40% / 0.55)` } : undefined}
                  >
                    {known ? Math.round(eq * 100) : "–"}
                  </span>
                )
              }
            />
          );
        }),
      )}
    </div>
  );
}

/* ------------------------------------------------------------ settings */

function SpotForm({ spot, onChange }: { spot: Spot; onChange: (s: Spot) => void }) {
  const field = "w-full rounded border border-line bg-inset px-2 py-1 text-[12px]";
  const label = "mb-0.5 mt-2 block text-[11px] text-muted";
  const num = (value: number, set: (x: number) => void, step = 1) => (
    <input type="number" step={step} value={value} onChange={(ev) => set(Math.max(0, Number(ev.target.value) || 0))} className={field} />
  );
  const fresh = (heroIp: boolean) => freshTree(spot.board, heroIp);
  return (
    <div className="text-[12px]">
      <div className="grid grid-cols-2 gap-x-2">
        <div>
          <span className={label}>Pot (bb)</span>
          {num(spot.potBb, (x) => onChange({ ...spot, potBb: x }))}
        </div>
        <div>
          <span className={label}>Stack behind (bb)</span>
          {num(spot.stackBb, (x) => onChange({ ...spot, stackBb: x }))}
        </div>
      </div>
      <span className={label}>Hero position</span>
      <div className="flex gap-1">
        {(["OOP", "IP"] as const).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => (p === "IP") !== spot.heroIp && onChange({ ...spot, heroIp: p === "IP", ...fresh(p === "IP") })}
            className={cx("flex-1 rounded px-2 py-1", (p === "IP") === spot.heroIp ? "bg-accent/15 font-semibold text-accent" : "bg-inset text-muted")}
          >
            {p}
          </button>
        ))}
      </div>
      <span className={label}>Rake</span>
      <div className="flex gap-1">
        {RAKE_PRESETS.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onChange({ ...spot, rake: r.rake })}
            className={cx("flex-1 rounded px-2 py-1", r.rake.pct === spot.rake.pct && r.rake.capBb === spot.rake.capBb ? "bg-accent/15 font-semibold text-accent" : "bg-inset text-muted")}
          >
            {r.label}
          </button>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-2 gap-x-2">
        <label className="flex items-center gap-1 text-[11px] text-muted">
          {num(spot.rake.pct, (x) => onChange({ ...spot, rake: { ...spot.rake, pct: Math.min(100, x) } }), 0.5)}%
        </label>
        <label className="flex items-center gap-1 text-[11px] text-muted">
          cap {num(spot.rake.capBb, (x) => onChange({ ...spot, rake: { ...spot.rake, capBb: x } }), 0.5)}bb
        </label>
      </div>
      <button type="button" onClick={() => onChange({ ...spot, ...fresh(spot.heroIp) })} className="mt-2 w-full rounded bg-inset py-1 text-muted hover:text-foreground">
        Reset the tree
      </button>
    </div>
  );
}
