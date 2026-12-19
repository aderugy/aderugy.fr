import { useEffect, useMemo, useRef, useState } from "react";
import { GRID_HANDS, handCombos } from "@/lib/solver/cards";
import { betRamp, FOLD_COLOR, PASSIVE_COLOR } from "@/lib/solver/colors";
import { api, load, SignedOutError, type SpotRow, store } from "../api";
import { Card, Combo, cx } from "./pioShared";
import {
  actionLabel,
  after,
  amountOf,
  type CardNode,
  comboEquities,
  type DecisionNode,
  engine,
  type Engine,
  evaluate,
  freshTree,
  heroDecision,
  liveCards,
  newDecision,
  newId,
  newUuid,
  nextStreet,
  RAKE_PRESETS,
  rangeEquity,
  ROW_ORDER,
  rowLabel,
  rowOf,
  sampleSpot,
  splitFor,
  spotName,
  type Spot,
  type SpotAction,
  type SpotNode,
  type State,
  sum,
  walk,
  withAction,
  withoutAction,
} from "../spot";

const KEY = "aderugy-desktop.spot.v2";
const fmt = (x: number, d = 2) => (Number.isFinite(x) ? String(Math.round(x * 10 ** d) / 10 ** d) : "–");
const sgn = (x: number) => (x > 0 ? "+" : "") + fmt(x);
const pct = (x: number, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "–");
const STREET = ["", "", "", "Flop", "Turn", "River"];
const potOf = (s: State) => s.pot + s.hero + s.vil;

/** Fold blue, check/call green, bets and raises along the bet ramp, biggest darkest. */
function colorsOf(actions: SpotAction[]): string[] {
  const ramp = betRamp();
  const aggr = actions
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => a.kind === "bet" || a.kind === "raise")
    .sort((x, y) => (y.a.kind === "raise" ? 100 : 0) + (y.a.size ?? 0) - ((x.a.kind === "raise" ? 100 : 0) + (x.a.size ?? 0)));
  const out: string[] = actions.map((a) => (a.kind === "fold" ? FOLD_COLOR : PASSIVE_COLOR));
  aggr.forEach(({ i }, k) => (out[i] = ramp[Math.min(ramp.length - 1, Math.round((k * (ramp.length - 1)) / Math.max(1, aggr.length - 1)))]));
  return out;
}

const passiveOf = (node: DecisionNode) => Math.max(0, node.actions.findIndex((a) => a.kind === "fold" || a.kind === "check"));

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

/**
 * Spot study (mockup v2, Flopzilla-like): one screen with villain's range on
 * the grid, his hand categories with funnels, and the EV of hero's line.
 * Pick an action colour and a frequency, then click hands or funnels to give
 * them that action. Hero bets by default; other branches sit in the ▾ menus.
 */
export function SpotPage({ active = true }: { active?: boolean }) {
  const [spot, setSpotRaw] = useState<Spot>(() => {
    const s = load<Spot | null>(KEY, null);
    return s && s.nodes && s.root ? { ...s, id: s.id ?? newUuid() } : sampleSpot();
  });
  const [path, setPath] = useState<string[]>([]);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const dirty = useRef(false);
  /** Every edit: kept on this PC at once, saved on the account a moment later. */
  const setSpot = (s: Spot) => {
    dirty.current = true;
    setSpotRaw(s);
    store(KEY, s);
  };
  /** Another study (opened or new): shown as is, not saved until edited. */
  const replaceSpot = (s: Spot) => {
    dirty.current = false;
    setSpotRaw(s);
    store(KEY, s);
    setPath([]);
    setSave((x) => (x.kind === "local" ? x : { kind: "idle" }));
  };
  useEffect(() => {
    if (!dirty.current) return;
    setSave((x) => (x.kind === "local" ? x : { kind: "pending" }));
    const t = setTimeout(() => {
      dirty.current = false;
      setSave((x) => (x.kind === "local" ? x : { kind: "saving" }));
      api
        .saveSpot(spot.id!, spotName(spot), spot)
        .then(() => setSave({ kind: "saved" }))
        .catch((err) => setSave(err instanceof SignedOutError ? { kind: "local" } : { kind: "error", message: String(err.message ?? err) }));
    }, 800);
    return () => clearTimeout(t);
  }, [spot]);
  // Ctrl+N (as in Flopzilla): clear everything, i.e. a new study with an empty tree.
  const latest = useRef(spot);
  latest.current = spot;
  useEffect(() => {
    if (!active) return;
    const key = (ev: KeyboardEvent) => {
      if (!ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey || ev.key.toLowerCase() !== "n") return;
      ev.preventDefault();
      replaceSpot(newFrom(latest.current));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  const e = useMemo(() => engine(spot), [spot]);
  const full = useMemo(() => follow(e, path), [e, path]);
  const steps = useMemo(() => walk(e, full), [e, full]);
  const cur = steps[steps.length - 1];

  /** The node after action i of a decision, created if missing. */
  const ensure = (node: DecisionNode, i: number, state: State): { node: DecisionNode; extra: Record<string, SpotNode>; child: string | null } => {
    const a = node.actions[i];
    if (a.kind === "fold") return { node, extra: {}, child: null };
    if (a.next) return { node, extra: {}, child: a.next };
    const { state: st, closes } = after(a, node.actor, state);
    const extra: Record<string, SpotNode> = {};
    let child: SpotNode;
    if (closes) {
      if (st.board.length >= 5 || st.heroBehind <= 0 || st.vilBehind <= 0) return { node, extra, child: null };
      child = { id: newId(), type: "card", card: null, next: null };
    } else if (node.actor === "hero") child = newDecision("villain", true, st.board);
    else {
      const made = heroDecision(true, st.board);
      child = made[0];
      made.slice(1).forEach((n) => (extra[n.id] = n));
    }
    extra[child.id] = child;
    return { node: { ...node, actions: node.actions.map((x, j) => (j === i ? { ...x, next: child.id } : x)) }, extra, child: child.id };
  };

  const putNodes = (nodes: Record<string, SpotNode>) => setSpot({ ...spot, nodes: { ...spot.nodes, ...nodes } });

  /** Villain's action i at step k: go down that branch. */
  const playVillain = (k: number, i: number) => {
    const s = steps[k];
    const r = ensure(s.node as DecisionNode, i, s.state);
    if (!r.child) return;
    putNodes({ [r.node.id]: r.node, ...r.extra });
    setPath([...full.slice(0, k), r.child]);
  };

  /** Hero plays action i at step k on this line. */
  const pickHero = (k: number, i: number) => {
    const s = steps[k];
    const r = ensure({ ...(s.node as DecisionNode), pick: i }, i, s.state);
    putNodes({ [r.node.id]: r.node, ...r.extra });
    setPath(full.slice(0, k));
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
  };

  const heroStep = [...steps].reverse().find((s) => s.node.type === "decision" && s.node.actor === "hero");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <LineBar
        saves={<SavesMenu spot={spot} save={save} onOpen={replaceSpot} onRename={(name) => setSpot({ ...spot, name })} />}
        e={e}
        steps={steps}
        onGo={(k) => setPath(full.slice(0, k))}
        onVillain={playVillain}
        onHero={pickHero}
        onDeal={deal}
        onChangeNode={(n) => putNodes({ [n.id]: n })}
        onSpot={(s) => {
          setSpot(s);
          setPath([]);
        }}
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        {cur.node.type === "card" ? (
          <div className="p-4">
            <div className="mb-2 text-[13px] font-semibold">{STREET[cur.state.board.length + 1]}: pick the card</div>
            <Deck e={e} state={cur.state} current={null} onPick={(c) => deal(steps.length - 1, c)} />
          </div>
        ) : cur.node.actor === "villain" ? (
          <VillainScreen e={e} node={cur.node} state={cur.state} heroStep={heroStep} steps={steps} onChange={(n) => putNodes({ [n.id]: n })} onHero={pickHero} />
        ) : (
          <div className="p-6 text-[13px] text-muted">Hero folds: the hand ends here. Pick another action in the ▾ menu above.</div>
        )}
      </div>
    </div>
  );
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

function LineBar({
  saves,
  e,
  steps,
  onGo,
  onVillain,
  onHero,
  onDeal,
  onChangeNode,
  onSpot,
}: {
  saves: React.ReactNode;
  e: Engine;
  steps: ReturnType<typeof walk>;
  onGo: (k: number) => void;
  onVillain: (k: number, i: number) => void;
  onHero: (k: number, i: number) => void;
  onDeal: (k: number, card: string) => void;
  onChangeNode: (n: DecisionNode) => void;
  onSpot: (s: Spot) => void;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const close = () => setMenu(null);
  const last = steps.length - 1;
  return (
    <div className="relative flex h-10 shrink-0 items-center gap-1 border-b border-line bg-surface px-3 text-[12px]">
      {saves}
      <span className="mx-1 h-5 w-px bg-line" />
      <span className="relative">
        <button type="button" onClick={() => setMenu(menu === "spot" ? null : "spot")} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-inset" title="Spot settings">
          <span className="flex gap-0.5">
            {e.spot.board.map((c) => (
              <Card key={c} card={c} />
            ))}
          </span>
          <Combo combo={e.spot.hero} />
          <span className="text-muted">
            {fmt(e.spot.potBb)} · {fmt(e.spot.stackBb)}
          </span>
          <span className="text-[10px] text-muted">▾</span>
        </button>
        <Pop open={menu === "spot"} onClose={close} className="left-0 w-[300px] p-3">
          <SpotForm spot={e.spot} onChange={onSpot} />
        </Pop>
      </span>

      {steps.map((s, k) => {
        if (s.node.type === "card") {
          const node = s.node;
          return (
            <span key={s.id} className="relative flex items-center gap-1">
              <span className="text-muted/60">›</span>
              <button type="button" onClick={() => setMenu(menu === s.id ? null : s.id)} className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-inset">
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
          const out = evaluate(e, node.id, s.state, "hero");
          return (
            <span key={s.id} className="relative flex items-center gap-1">
              <span className="text-muted/60">›</span>
              <button
                type="button"
                onClick={() => setMenu(menu === s.id ? null : s.id)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-[#1a1a19]"
                style={{ backgroundColor: colors[pick] }}
                title="Hero's action on this line: ▾ for the other branches"
              >
                {actionLabel(node.actions[pick])}
                <span className="text-[10px]">▾</span>
              </button>
              <Pop open={menu === s.id} onClose={close} className="left-3 w-56">
                <HeroMenu
                  node={node}
                  values={out.actions!.map((v) => v + s.state.heroAdded)}
                  best={out.best ?? 0}
                  colors={colors}
                  facing={s.state.vil > s.state.hero}
                  onPick={(i) => (close(), onHero(k, i))}
                  onChange={onChangeNode}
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
              {node.actions.map((a, i) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={a.kind === "fold"}
                  onClick={() => onVillain(k, i)}
                  title={a.kind === "fold" ? "" : `Continue after villain's ${actionLabel(a).toLowerCase()}`}
                  className="rounded border px-1.5 py-0.5 disabled:opacity-40"
                  style={{ borderColor: colors[i], color: colors[i] }}
                >
                  {actionLabel(a)}
                  {a.kind !== "fold" && a.kind !== "check" && ` ${fmt(amountOf(a, "villain", s.state), 1)}`}
                </button>
              ))}
            </span>
          );
        }
        const i = node.actions.findIndex((a) => a.next === next.id);
        return (
          <span key={s.id} className="relative flex items-center gap-1">
            <span className="text-muted/60">›</span>
            <button type="button" onClick={() => onGo(k)} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-inset" title="Back to villain's split here">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
              {actionLabel(node.actions[i])}
            </button>
          </span>
        );
      })}
    </div>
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

function FolderIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.2l1.5 1.5H13c.69 0 1.25.56 1.25 1.25v6.5c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z" />
    </svg>
  );
}

/**
 * The study's name and where it is kept; the menu lists the saved studies
 * (open, delete), renames this one and starts a new one. Saving is automatic.
 */
function SavesMenu({ spot, save, onOpen, onRename }: { spot: Spot; save: SaveState; onOpen: (s: Spot) => void; onRename: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SpotRow[] | "signed_out" | null>(null);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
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
        onOpen({ ...data, id: r.id, name: r.name });
        setOpen(false);
      })
      .catch((x) => setErr(String(x.message ?? x)));
  const remove = (row: SpotRow) =>
    api
      .deleteSpot(row.id)
      .then(() => {
        setConfirm(null);
        if (row.id === spot.id) onOpen(newFrom(spot));
        refresh();
      })
      .catch((x) => setErr(String(x.message ?? x)));

  const status =
    save.kind === "local"
      ? { dot: "bg-amber-400", text: "On this PC only: sign in (Settings) to save on aderugy.fr" }
      : save.kind === "error"
        ? { dot: "bg-red-500", text: `Not saved: ${save.message}` }
        : save.kind === "pending" || save.kind === "saving"
          ? { dot: "bg-muted animate-pulse", text: "Saving…" }
          : { dot: "bg-emerald-500", text: save.kind === "saved" ? "Saved on aderugy.fr" : "Saved automatically" };
  const field = "w-full rounded border border-line bg-inset px-2 py-1 text-[12px]";
  return (
    <span className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="flex max-w-[220px] items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-inset" title={status.text}>
        <FolderIcon />
        <span className="truncate font-medium">{spotName(spot)}</span>
        <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", status.dot)} />
      </button>
      <Pop open={open} onClose={() => (setOpen(false), setConfirm(null))} className="left-0 w-[300px] p-2">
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
                <button type="button" onClick={() => openRow(row)} className="min-w-0 flex-1 truncate text-left" title="Open">
                  {row.name || "Untitled"}
                </button>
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
        <button type="button" onClick={() => (onOpen(newFrom(spot)), setOpen(false))} className="mt-1.5 w-full rounded bg-inset py-1 text-muted hover:text-foreground" title="Ctrl+N">
          + New study
        </button>
      </Pop>
    </span>
  );
}

/** A new study with this one's settings (board, hand, range, pot, rake…) and an empty tree. */
function newFrom(s: Spot): Spot {
  return { ...s, id: newUuid(), name: "", ...freshTree(s.board, s.heroIp) };
}

function HeroMenu({
  node,
  values,
  best,
  colors,
  facing,
  onPick,
  onChange,
}: {
  node: DecisionNode;
  values: number[];
  best: number;
  colors: string[];
  facing: boolean;
  onPick: (i: number) => void;
  onChange: (n: DecisionNode) => void;
}) {
  const [size, setSize] = useState("");
  const add = () => {
    const x = Number(size);
    if (!(x > 0)) return;
    onChange(withAction(node, { id: newId(), kind: facing ? "raise" : "bet", size: x, next: null }));
    setSize("");
  };
  return (
    <div className="text-[12px]">
      {node.actions.map((a, i) => (
        <div key={a.id} className={cx("group flex items-center gap-2 rounded px-2 py-1 hover:bg-inset", (node.pick ?? 0) === i && "bg-inset")}>
          <button type="button" onClick={() => onPick(i)} className="flex flex-1 items-center gap-2 text-left">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
            <span className={cx(i === best && "font-semibold")}>{actionLabel(a)}</span>
            <span className="ml-auto tabular-nums text-muted">{sgn(values[i])}</span>
          </button>
          {node.actions.length > 1 && (
            <button type="button" title="Remove" onClick={() => onChange(withoutAction(node, i))} className="invisible text-muted hover:text-foreground group-hover:visible">
              ×
            </button>
          )}
        </div>
      ))}
      <div className="mt-1 flex items-center gap-1 border-t border-line px-1 pt-1.5">
        <span className="text-muted">{facing ? "Raise ×" : "Bet %"}</span>
        <input
          value={size}
          onChange={(ev) => setSize(ev.target.value)}
          onKeyDown={(ev) => ev.key === "Enter" && add()}
          placeholder={facing ? "2.5" : "33"}
          className="w-14 rounded border border-line bg-inset px-1.5 py-0.5"
        />
        <button type="button" onClick={add} className="rounded bg-inset px-2 py-0.5 text-muted hover:text-foreground">
          +
        </button>
      </div>
    </div>
  );
}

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
    <div className="inline-grid gap-0.5" style={{ gridTemplateColumns: `repeat(13, ${small ? 34 : 46}px)` }}>
      {"shdc".split("").map((s) =>
        "AKQJT98765432".split("").map((r) => {
          const c = `${r}${s}`;
          const eq = eqByCard.get(c);
          const on = eq != null;
          return (
            <button
              key={c}
              type="button"
              disabled={!on}
              onClick={() => onPick(c)}
              title={on ? `Hero eq ${pct(eq, 1)}` : ""}
              className={cx("flex flex-col items-center gap-0.5 rounded py-0.5", current === c ? "ring-2 ring-accent" : "", on ? "hover:ring-1 hover:ring-accent" : "opacity-15")}
              style={on ? { backgroundColor: `hsl(${Math.round(Math.max(0, Math.min(1, eq * 2)) * 125)} 55% 40% / 0.3)` } : undefined}
            >
              <Card card={c} />
              <span className="text-[9px] tabular-nums text-muted">{on ? Math.round(eq * 100) : ""}</span>
            </button>
          );
        }),
      )}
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

function VillainScreen({
  e,
  node,
  state,
  heroStep,
  steps,
  onChange,
  onHero,
}: {
  e: Engine;
  node: DecisionNode;
  state: State;
  heroStep: ReturnType<typeof walk>[number] | undefined;
  steps: ReturnType<typeof walk>;
  onChange: (n: DecisionNode) => void;
  onHero: (k: number, i: number) => void;
}) {
  const colors = colorsOf(node.actions);
  const passive = passiveOf(node);
  const firstActive = node.actions.findIndex((a) => a.kind === "call" || a.kind === "bet");
  const [brushRaw, setBrush] = useState(firstActive >= 0 ? firstActive : 0);
  const brush = Math.min(brushRaw, node.actions.length - 1);
  const [freq, setFreq] = useState(100);
  const [filter, setFilter] = useState<string | null>(null);
  const painting = useRef(false);
  useEffect(() => {
    const up = () => (painting.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const freqs = useMemo(() => splitFor(node, e.combos, state.board), [node, e, state.board]);
  const eqs = comboEquities(e.spot.hero, state.board, e.combos);
  const rowOfCombo = useMemo(() => e.combos.map((c) => rowOf(c.combo, state.board)), [e, state.board]);
  const total = sum(state.w);
  const out = useMemo(() => evaluate(e, node.id, state, "villain"), [e, node, state]);

  const rows = useMemo(() => {
    const m = new Map<string, { w: number; f: number[] }>();
    e.combos.forEach((_, k) => {
      const w = state.w[k];
      if (w <= 0) return;
      const r = rowOfCombo[k];
      const cur = m.get(r) ?? { w: 0, f: node.actions.map(() => 0) };
      cur.w += w;
      freqs[k].forEach((x, i) => (cur.f[i] += w * x));
      m.set(r, cur);
    });
    return ROW_ORDER.filter((r) => m.has(r)).map((r) => ({ id: r, ...m.get(r)! }));
  }, [e, state, node, freqs, rowOfCombo]);

  const hands = useMemo(() => {
    const m = new Map<string, { w: number; f: number[]; full: number; eq: number }>();
    e.combos.forEach((c, k) => {
      const w = filter && rowOfCombo[k] !== filter ? 0 : state.w[k];
      const cur = m.get(c.hand) ?? { w: 0, f: node.actions.map(() => 0), full: handCombos(c.hand).length, eq: 0 };
      if (w > 0) {
        cur.w += w;
        cur.eq += w * eqs[k];
        freqs[k].forEach((x, i) => (cur.f[i] += w * x));
      }
      m.set(c.hand, cur);
    });
    return m;
  }, [e, state, node, freqs, filter, rowOfCombo, eqs]);

  const vector = () => {
    const f = node.actions.map(() => 0);
    const x = freq / 100;
    f[brush] += x;
    f[passive] += 1 - x;
    return f;
  };
  const assign = (test: (k: number) => boolean) => {
    const v = vector();
    const combos = { ...node.split!.combos };
    e.combos.forEach((c, k) => {
      if (state.w[k] > 0 && test(k)) combos[c.combo] = v;
    });
    onChange({ ...node, split: { rows: node.split!.rows, combos } });
  };
  const paintHand = (h: string) => assign((k) => e.combos[k].hand === h && (!filter || rowOfCombo[k] === filter));
  const unpaintHand = (h: string) => {
    const combos = { ...node.split!.combos };
    for (const c of handCombos(h)) delete combos[c];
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
      {/* Grid + brush */}
      <div className="flex min-w-0 flex-[1.35] flex-col">
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12px]">
          {node.actions.map((a, i) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setBrush(i)}
              title="Paint with this action"
              className={cx("flex items-center gap-1.5 rounded-md px-2 py-1 font-medium text-[#1a1a19]", brush === i ? "ring-2 ring-foreground/80" : "opacity-60 hover:opacity-90")}
              style={{ backgroundColor: colors[i] }}
            >
              {actionLabel(a)}
              <span className="tabular-nums opacity-70">{pct(out.parts![i].freq, 0)}</span>
            </button>
          ))}
          <label className="ml-2 flex items-center gap-2 text-muted" title="Share of the hands you click that takes this action (the rest folds)">
            <input type="range" min={0} max={100} step={5} value={freq} onChange={(ev) => setFreq(Number(ev.target.value))} className="w-28 accent-[var(--accent)]" />
            <span className="w-9 tabular-nums text-foreground">{freq}%</span>
          </label>
          <button
            type="button"
            onClick={clearAll}
            className="ml-auto rounded px-2 py-1 text-muted hover:bg-inset hover:text-foreground"
            title={`Every hand to ${actionLabel(node.actions[passive]).toLowerCase()}`}
          >
            Clear
          </button>
        </div>
        {filter && (
          <div className="mb-1.5 flex items-center gap-2 text-[11px]">
            <span className="rounded bg-accent/15 px-1.5 py-0.5 text-accent">{rowLabel(filter)} only</span>
            <button type="button" onClick={() => setFilter(null)} className="text-muted hover:text-foreground">
              × show all
            </button>
          </div>
        )}
        <div
          className="grid select-none gap-px overflow-hidden rounded-md bg-line"
          style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))", maxWidth: "calc((100vh - 140px) * 1.3)" }}
          onMouseLeave={() => (painting.current = false)}
        >
          {GRID_HANDS.map((h) => {
            const a = hands.get(h);
            const on = !!a && a.w > 0;
            return (
              <div
                key={h}
                onMouseDown={(ev) => {
                  if (!on || ev.button !== 0) return;
                  painting.current = true;
                  paintHand(h);
                }}
                onMouseEnter={() => on && painting.current && paintHand(h)}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  if (on) unpaintHand(h);
                }}
                title={on ? `${h} · ${fmt(a.w, 1)} combos · hero eq ${pct(a.eq / a.w, 0)}\nClick: paint · right-click: back to its category` : h}
                className={cx("relative aspect-[1.3] cursor-pointer overflow-hidden", on ? "bg-surface" : "bg-inset")}
              >
                {on && (
                  <span className="absolute inset-0 flex">
                    {a.f.map((x, i) => (
                      <span key={i} className="h-full" style={{ width: `${(x / a.w) * 100}%`, backgroundColor: colors[i], opacity: 0.35 + 0.65 * Math.min(1, a.w / a.full) }} />
                    ))}
                  </span>
                )}
                <span className={cx("absolute left-1 top-0.5 text-[11px] font-semibold leading-none", on ? "text-[#1a1a19]" : "text-muted/35")}>{h}</span>
                {on && <span className="absolute bottom-0.5 right-1 text-[10px] leading-none tabular-nums text-[#1a1a19]/70">{fmt(a.w, 2)}</span>}
              </div>
            );
          })}
        </div>
      </div>

      {/* Categories with funnels */}
      <div className="flex w-[290px] shrink-0 flex-col overflow-y-auto">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted">
          <span title="Click a funnel: those hands take the action and frequency picked. Right-click a row: show only them on the grid.">Categories</span>
          <span className="tabular-nums">{fmt(total, 1)} combos</span>
        </div>
        {rows.map((r) => {
          const main = r.f.indexOf(Math.max(...r.f));
          return (
            <div
              key={r.id}
              onContextMenu={(ev) => {
                ev.preventDefault();
                setFilter(filter === r.id ? null : r.id);
              }}
              className={cx("group flex items-center gap-1.5 rounded px-1 py-[3px] text-[12px]", filter === r.id ? "bg-accent/15" : "hover:bg-inset")}
            >
              <button
                type="button"
                onClick={() => assign((k) => rowOfCombo[k] === r.id)}
                aria-label={`Paint ${rowLabel(r.id)}`}
                title={`${rowLabel(r.id)}: ${freq}% ${actionLabel(node.actions[brush]).toLowerCase()}`}
                className="flex h-4 w-4 items-center justify-center rounded hover:bg-surface"
              >
                <Funnel color={colors[main]} />
              </button>
              <button type="button" onClick={() => setFilter(filter === r.id ? null : r.id)} className="w-[104px] truncate text-left" title="Show only these hands on the grid">
                {rowLabel(r.id)}
              </button>
              <span className="relative h-3.5 flex-1 overflow-hidden rounded-sm bg-inset">
                <span className="absolute inset-y-0 left-0 flex" style={{ width: `${Math.min(100, (r.w / total) * 100 * 2.2)}%` }}>
                  {r.f.map((x, i) => (
                    <span key={i} className="h-full" style={{ width: `${(x / r.w) * 100}%`, backgroundColor: colors[i] }} />
                  ))}
                </span>
              </span>
              <span className="w-11 text-right tabular-nums text-muted">{pct(r.w / total, 1)}</span>
            </div>
          );
        })}
      </div>

      {/* Result */}
      <div className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto">
        {heroNode && heroOut && (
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
            <span>freq · hero eq · EV</span>
          </div>
          {node.actions.map((a, i) => (
            <div key={a.id} className="flex items-center gap-2 py-0.5 tabular-nums">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
              <span className="flex-1">{actionLabel(a)}</span>
              <span className="w-12 text-right">{pct(out.parts![i].freq, 0)}</span>
              <span className="w-10 text-right text-muted">{a.kind === "fold" ? "" : pct(out.parts![i].eq, 0)}</span>
              <span className="w-12 text-right">{sgn(out.parts![i].value + base)}</span>
            </div>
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
          <div className="mt-1.5 text-[10px] leading-snug text-muted">
            Rake {e.spot.rake.pct}% cap {e.spot.rake.capBb}bb · EQR {e.spot.eqr}% when a line stops before the river
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ settings */

function SpotForm({ spot, onChange }: { spot: Spot; onChange: (s: Spot) => void }) {
  const [board, setBoard] = useState(spot.board.join(" "));
  const field = "w-full rounded border border-line bg-inset px-2 py-1 text-[12px]";
  const label = "mb-0.5 mt-2 block text-[11px] text-muted";
  const num = (k: "potBb" | "stackBb") => <input type="number" value={spot[k]} onChange={(ev) => onChange({ ...spot, [k]: Number(ev.target.value) || 0 })} className={field} />;
  const fresh = (heroIp: boolean) => freshTree(spot.board, heroIp);
  return (
    <div className="text-[12px]">
      <div className="grid grid-cols-2 gap-x-2">
        <div>
          <span className={label}>Flop</span>
          <input
            value={board}
            onChange={(ev) => setBoard(ev.target.value)}
            onBlur={() => {
              const cards = board.match(/[2-9TJQKA][shdc]/gi)?.map((c) => c[0].toUpperCase() + c[1].toLowerCase()) ?? [];
              if (cards.length === 3) onChange({ ...spot, board: cards });
            }}
            className={field}
          />
        </div>
        <div>
          <span className={label}>Hero</span>
          <input defaultValue={spot.hero} onBlur={(ev) => /^([2-9TJQKA][shdc]){2}$/.test(ev.target.value) && onChange({ ...spot, hero: ev.target.value })} className={field} />
        </div>
        <div>
          <span className={label}>Pot</span>
          {num("potBb")}
        </div>
        <div>
          <span className={label}>Stack</span>
          {num("stackBb")}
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
      <span className={label}>EQR {spot.eqr}%</span>
      <input type="range" min={40} max={130} value={spot.eqr} onChange={(ev) => onChange({ ...spot, eqr: Number(ev.target.value) })} className="w-full accent-[var(--accent)]" />
      <span className={label}>Villain range</span>
      <textarea value={spot.villainRange} onChange={(ev) => onChange({ ...spot, villainRange: ev.target.value })} rows={4} className={cx(field, "font-mono text-[11px]")} />
      <button type="button" onClick={() => onChange({ ...spot, ...fresh(spot.heroIp) })} className="mt-2 w-full rounded bg-inset py-1 text-muted hover:text-foreground">
        Reset the tree
      </button>
    </div>
  );
}
