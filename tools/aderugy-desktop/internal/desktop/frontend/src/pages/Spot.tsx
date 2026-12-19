import { useEffect, useMemo, useRef, useState } from "react";
import { GRID_HANDS, handCombos } from "@/lib/solver/cards";
import { betRamp, FOLD_COLOR, PASSIVE_COLOR } from "@/lib/solver/colors";
import { load, store } from "../api";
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
  heroDecision,
  liveCards,
  newDecision,
  newId,
  nextStreet,
  RAKE_PRESETS,
  rangeEquity,
  ROW_ORDER,
  rowLabel,
  rootState,
  rowOf,
  sampleSpot,
  splitFor,
  type Spot,
  type SpotAction,
  type SpotNode,
  type State,
  sum,
  walk,
  withAction,
  withoutAction,
} from "../spot";

const KEY = "aderugy-desktop.spot";
const fmt = (x: number, d = 2) => (Number.isFinite(x) ? (Math.round(x * 10 ** d) / 10 ** d).toFixed(d).replace(/\.?0+$/, "") : "–");
const sgn = (x: number) => (x > 0 ? "+" : "") + fmt(x);
const pct = (x: number, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "–");
const STREET = ["", "", "", "Flop", "Turn", "River"];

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

const potOf = (s: State) => s.pot + s.hero + s.vil;

/**
 * Spot study (mockup): hero's hand against villain's range, as a tree of
 * branches. Hero's decisions show the EV of each action; villain's decisions
 * split his range across his actions by hand category or hand by hand.
 */
export function SpotPage() {
  const [spot, setSpotRaw] = useState<Spot>(() => {
    const s = load<Spot | null>(KEY, null);
    return s && s.nodes && s.root ? s : sampleSpot();
  });
  const [path, setPath] = useState<string[]>([]);
  const [side, setSide] = useState<"tree" | "spot">("tree");
  const setSpot = (s: Spot) => {
    setSpotRaw(s);
    store(KEY, s);
  };
  const e = useMemo(() => engine(spot), [spot]);
  const steps = useMemo(() => walk(e, path), [e, path]);
  const cur = steps[steps.length - 1];
  // EV at a villain node is shown from hero's last decision before it.
  const heroBase = [...steps].reverse().find((s) => s.node.type === "decision" && s.node.actor === "hero")?.state.heroAdded ?? 0;
  const putNode = (n: SpotNode, extra: Record<string, SpotNode> = {}) => setSpot({ ...spot, nodes: { ...spot.nodes, [n.id]: n, ...extra } });

  /** Follows (or creates) the branch of action i at the current decision. */
  const play = (i: number) => {
    const node = cur.node as DecisionNode;
    const a = node.actions[i];
    if (a.kind === "fold") return;
    if (a.next) return setPath([...path, a.next]);
    const { state, closes } = after(a, node.actor, cur.state);
    const allIn = state.heroBehind <= 0 || state.vilBehind <= 0;
    let child: SpotNode;
    const extra: Record<string, SpotNode> = {};
    if (closes) {
      if (state.board.length >= 5 || allIn) return;
      child = { id: newId(), type: "card", card: null, next: null };
    } else if (node.actor === "hero") {
      child = newDecision("villain", true, state.board);
    } else {
      const made = heroDecision(true, state.board);
      child = made[0];
      made.slice(1).forEach((n) => (extra[n.id] = n));
    }
    const actions = node.actions.map((x, j) => (j === i ? { ...x, next: child.id } : x));
    putNode({ ...node, actions }, { ...extra, [child.id]: child });
    setPath([...path, child.id]);
  };

  const deal = (card: string) => {
    const node = cur.node as CardNode;
    const board = [...cur.state.board, card];
    let next = node.next;
    const extra: Record<string, SpotNode> = {};
    if (!next) {
      const made = spot.heroIp ? [newDecision("villain", false, board)] : heroDecision(false, board);
      made.forEach((n) => (extra[n.id] = n));
      next = made[0].id;
    }
    putNode({ ...node, card, next }, extra);
    setPath([...path, next]);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <LineBar e={e} steps={steps} onGo={(k) => setPath(path.slice(0, k))} onPlay={play} onSwitch={(k, id) => setPath([...path.slice(0, k), id])} />
      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {cur.node.type === "card" ? (
            <CardView e={e} state={cur.state} node={cur.node} onDeal={deal} />
          ) : cur.node.actor === "hero" ? (
            <HeroView e={e} node={cur.node} state={cur.state} onPlay={play} onChange={(n) => putNode(n)} />
          ) : (
            <VillainView e={e} node={cur.node} state={cur.state} base={heroBase} onPlay={play} onChange={(n) => putNode(n)} />
          )}
        </main>
        <aside className="flex w-[330px] shrink-0 flex-col border-l border-line bg-surface">
          <div className="flex gap-4 border-b border-line px-4 text-[13px]">
            {(["tree", "spot"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setSide(t)}
                className={cx("py-2.5", side === t ? "font-semibold text-foreground shadow-[inset_0_-2px_0_var(--accent)]" : "text-muted hover:text-foreground")}
              >
                {t === "tree" ? "Tree" : "Spot"}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {side === "tree" ? (
              <TreeOutline e={e} current={steps.map((s) => s.id)} onPick={setPath} />
            ) : (
              <SpotForm
                spot={spot}
                onChange={setSpot}
                onReset={() => {
                  const fresh = sampleSpot();
                  setSpot({ ...spot, root: fresh.root, nodes: fresh.nodes, heroIp: false });
                  setPath([]);
                }}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- line bar */

function LineBar({
  e,
  steps,
  onGo,
  onPlay,
  onSwitch,
}: {
  e: Engine;
  steps: ReturnType<typeof walk>;
  onGo: (k: number) => void;
  onPlay: (i: number) => void;
  onSwitch: (k: number, id: string) => void;
}) {
  const [menu, setMenu] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (menu == null) return;
    const down = (ev: MouseEvent) => ref.current && !ref.current.contains(ev.target as Node) && setMenu(null);
    window.addEventListener("mousedown", down);
    return () => window.removeEventListener("mousedown", down);
  }, [menu]);
  const last = steps.length - 1;
  return (
    <div ref={ref} className="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-surface px-3 text-[12px]">
      <button type="button" onClick={() => onGo(0)} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-inset" title="Back to the flop">
        <span className="flex gap-0.5">
          {e.spot.board.map((c) => (
            <Card key={c} card={c} />
          ))}
        </span>
        <span className="text-muted">·</span>
        <Combo combo={e.spot.hero} />
        <span className="text-muted">{fmt(e.spot.potBb)}</span>
      </button>
      {steps.map((s, k) => {
        const next = steps[k + 1];
        if (s.node.type === "card") {
          if (!s.node.card) return null;
          return (
            <span key={s.id} className="flex items-center gap-1">
              <span className="text-muted">›</span>
              <button type="button" onClick={() => onGo(k + 1)} title={STREET[s.state.board.length + 1]}>
                <Card card={s.node.card} />
              </button>
            </span>
          );
        }
        const node = s.node;
        const colors = colorsOf(node.actions);
        const who = node.actor === "hero" ? "Hero" : "Villain";
        if (!next || k === last) {
          return (
            <span key={s.id} className="flex items-center gap-1">
              <span className="text-muted">›</span>
              <span className={cx("rounded px-1.5 py-0.5 font-semibold", node.actor === "hero" ? "bg-accent/15 text-accent" : "bg-inset")}>{who}</span>
              {node.actions.map((a, i) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={a.kind === "fold"}
                  onClick={() => onPlay(i)}
                  className="rounded px-1.5 py-0.5 font-medium text-[#1a1a19] opacity-80 hover:opacity-100 disabled:opacity-40"
                  style={{ backgroundColor: colors[i] }}
                >
                  {actionLabel(a)} {a.kind !== "fold" && a.kind !== "check" ? fmt(amountOf(a, node.actor, s.state), 1) : ""}
                </button>
              ))}
            </span>
          );
        }
        const i = node.actions.findIndex((a) => a.next === next.id);
        return (
          <span key={s.id} className="relative flex items-center gap-1">
            <span className="text-muted">›</span>
            <button type="button" onClick={() => onGo(k)} className="rounded px-1 py-0.5 text-muted hover:bg-inset hover:text-foreground">
              {who}
            </button>
            <button
              type="button"
              onClick={() => setMenu(menu === k ? null : k)}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-[#1a1a19]"
              style={{ backgroundColor: colors[i] }}
            >
              {actionLabel(node.actions[i])}
              <span className="text-[10px]">▾</span>
            </button>
            {menu === k && (
              <div className="absolute left-10 top-7 z-30 min-w-40 rounded-md border border-line bg-surface p-1 shadow-lg">
                {node.actions.map((a, j) => (
                  <button
                    key={a.id}
                    type="button"
                    disabled={!a.next}
                    onClick={() => {
                      setMenu(null);
                      if (a.next) onSwitch(k, a.next);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-inset disabled:opacity-40"
                  >
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[j] }} />
                    {actionLabel(a)}
                    {!a.next && <span className="ml-auto text-[10px] text-muted">{a.kind === "fold" ? "end" : "not built"}</span>}
                  </button>
                ))}
              </div>
            )}
          </span>
        );
      })}
    </div>
  );
}

/* --------------------------------------------------------------- views */

function Header({ e, state, title, children }: { e: Engine; state: State; title: React.ReactNode; children?: React.ReactNode }) {
  const eq = rangeEquity(comboEquities(e.spot.hero, state.board, e.combos), state.w);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
      <span className="text-[14px] font-semibold text-foreground">{title}</span>
      <span className="flex gap-0.5">
        {state.board.map((c) => (
          <Card key={c} card={c} />
        ))}
      </span>
      <span>
        Pot <b className="text-foreground">{fmt(potOf(state))}</b>
      </span>
      <span>
        Behind <b className="text-foreground">{fmt(Math.min(state.heroBehind, state.vilBehind))}</b>
      </span>
      <span>
        Villain <b className="text-foreground">{fmt(sum(state.w), 1)}</b> combos
      </span>
      <span title="Hero's equity against villain's range here">
        Eq <b className="text-foreground">{pct(eq)}</b>
      </span>
      {children}
    </div>
  );
}

function HeroView({
  e,
  node,
  state,
  onPlay,
  onChange,
}: {
  e: Engine;
  node: DecisionNode;
  state: State;
  onPlay: (i: number) => void;
  onChange: (n: DecisionNode) => void;
}) {
  const out = useMemo(() => evaluate(e, node.id, state, "hero"), [e, node, state]);
  const colors = colorsOf(node.actions);
  const facing = state.vil > state.hero;
  const [adding, setAdding] = useState("");
  const pot = potOf(state);
  const rel = (v: number) => v + state.heroAdded;
  const add = () => {
    const x = Number(adding);
    if (!(x > 0)) return;
    onChange(withAction(node, { id: newId(), kind: facing ? "raise" : "bet", size: x, next: null }));
    setAdding("");
  };
  return (
    <div>
      <Header e={e} state={state} title={`Hero · ${STREET[state.board.length]}`}>
        {facing && (
          <span>
            To call <b className="text-foreground">{fmt(state.vil - state.hero)}</b>
          </span>
        )}
      </Header>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2">
        {node.actions.map((a, i) => {
          const v = rel(out.actions![i]);
          const best = out.best === i;
          return (
            <div
              key={a.id}
              role="button"
              tabIndex={0}
              onClick={() => onPlay(i)}
              className={cx("group relative cursor-pointer rounded-lg p-3 text-[#1a1a19]", best && "ring-2 ring-accent ring-offset-2 ring-offset-background")}
              style={{ backgroundColor: colors[i] }}
            >
              <div className="flex items-baseline justify-between">
                <span className="text-[13px] font-semibold">{actionLabel(a)}</span>
                <span className="text-[11px] opacity-70">{a.kind === "fold" || a.kind === "check" ? "" : `${fmt(amountOf(a, "hero", state), 1)}bb`}</span>
              </div>
              <div className="mt-2 text-[26px] font-semibold tabular-nums leading-none">{sgn(v)}</div>
              <div className="mt-1 flex justify-between text-[11px] opacity-75">
                <span>EV bb · {fmt((v / pot) * 100, 1)}% pot</span>
                {best && <span className="font-semibold">best</span>}
              </div>
              {node.actions.length > 1 && (
                <button
                  type="button"
                  title="Remove this action"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onChange(withoutAction(node, i));
                  }}
                  className="absolute right-1.5 top-1.5 hidden h-5 w-5 rounded text-[12px] hover:bg-black/10 group-hover:block"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
        <div className="flex flex-col justify-center gap-1.5 rounded-lg border border-dashed border-line p-3 text-[12px] text-muted">
          <span>{facing ? "Raise ×" : "Bet % pot"}</span>
          <div className="flex gap-1">
            <input
              value={adding}
              onChange={(ev) => setAdding(ev.target.value)}
              onKeyDown={(ev) => ev.key === "Enter" && add()}
              placeholder={facing ? "2.5" : "50"}
              className="w-16 rounded border border-line bg-inset px-1.5 py-1 text-foreground"
            />
            <button type="button" onClick={add} className="rounded bg-inset px-2 hover:text-foreground">
              + Add
            </button>
          </div>
        </div>
      </div>

      <h3 className="mb-1.5 mt-5 text-[12px] font-semibold uppercase tracking-wide text-muted">How villain answers</h3>
      <div className="overflow-hidden rounded-lg border border-line">
        <table className="w-full text-[12px] tabular-nums">
          <thead className="bg-inset text-muted">
            <tr>
              <th className="px-3 py-1.5 text-left font-medium">Hero</th>
              <th className="px-3 py-1.5 text-left font-medium">Villain</th>
              <th className="px-3 py-1.5 text-right font-medium">Freq</th>
              <th className="px-3 py-1.5 text-right font-medium">Combos</th>
              <th className="px-3 py-1.5 text-right font-medium">Hero eq</th>
              <th className="px-3 py-1.5 text-right font-medium">EV then</th>
            </tr>
          </thead>
          <tbody>
            {node.actions.map((a, i) => {
              const child = a.next ? e.spot.nodes[a.next] : null;
              if (a.kind === "fold" || !child || child.type !== "decision" || child.actor !== "villain") {
                return (
                  <tr key={a.id} className="border-t border-line">
                    <td className="px-3 py-1.5">
                      <Swatch color={colors[i]} label={actionLabel(a)} />
                    </td>
                    <td className="px-3 py-1.5 text-muted" colSpan={4}>
                      {a.kind === "fold" ? "Hand over" : child?.type === "card" ? "Street closes" : "Not built: equity × EQR on this pot"}
                    </td>
                    <td className="px-3 py-1.5 text-right">{sgn(rel(out.actions![i]))}</td>
                  </tr>
                );
              }
              const st = after(a, "hero", state).state;
              const sub = evaluate(e, child.id, st, "villain");
              const vc = colorsOf(child.actions);
              return child.actions.map((va, j) => (
                <tr key={`${a.id}${va.id}`} className={cx(j === 0 && "border-t border-line")}>
                  <td className="px-3 py-1">{j === 0 && <Swatch color={colors[i]} label={actionLabel(a)} />}</td>
                  <td className="px-3 py-1">
                    <Swatch color={vc[j]} label={actionLabel(va)} />
                  </td>
                  <td className="px-3 py-1 text-right">{pct(sub.parts![j].freq)}</td>
                  <td className="px-3 py-1 text-right">{fmt(sub.parts![j].combos, 1)}</td>
                  <td className="px-3 py-1 text-right">{va.kind === "fold" ? "–" : pct(sub.parts![j].eq)}</td>
                  <td className="px-3 py-1 text-right">{sgn(rel(sub.parts![j].value))}</td>
                </tr>
              ));
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-muted" title="EV(bet B, pot P) = fold × P + call × (EQR × eq × (P + 2B) − B) − raise × B, rake taken on pots won">
        EV in bb from here. A branch that stops: hero folds to a bet, otherwise equity × EQR ({e.spot.eqr}%) before the river. Rake{" "}
        {e.spot.rake.pct}% capped {e.spot.rake.capBb}bb.
      </p>
    </div>
  );
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

function VillainView({
  e,
  node,
  state,
  base,
  onPlay,
  onChange,
}: {
  e: Engine;
  node: DecisionNode;
  state: State;
  /** Chips hero had put in at his last decision: EVs are counted from there. */
  base: number;
  onPlay: (i: number) => void;
  onChange: (n: DecisionNode) => void;
}) {
  const out = useMemo(() => evaluate(e, node.id, state, "villain"), [e, node, state]);
  const colors = colorsOf(node.actions);
  const freqs = useMemo(() => splitFor(node, e.combos, state.board), [node, e, state.board]);
  const eqs = comboEquities(e.spot.hero, state.board, e.combos);
  const [brush, setBrush] = useState<number | "reset" | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const facing = state.hero > state.vil;

  // Rows and hands with the combos still in villain's range here.
  const rows = useMemo(() => {
    const m = new Map<string, { w: number; f: number[] }>();
    e.combos.forEach((c, k) => {
      const w = state.w[k];
      if (w <= 0) return;
      const r = rowOf(c.combo, state.board);
      const cur = m.get(r) ?? { w: 0, f: node.actions.map(() => 0) };
      cur.w += w;
      freqs[k].forEach((x, i) => (cur.f[i] += w * x));
      m.set(r, cur);
    });
    return ROW_ORDER.filter((r) => m.has(r)).map((r) => ({ id: r, ...m.get(r)! }));
  }, [e, state, node, freqs]);
  const hands = useMemo(() => {
    const m = new Map<string, { w: number; f: number[]; eq: number; full: number }>();
    e.combos.forEach((c, k) => {
      const w = state.w[k];
      const cur = m.get(c.hand) ?? { w: 0, f: node.actions.map(() => 0), eq: 0, full: handCombos(c.hand).length };
      if (w > 0) {
        cur.w += w;
        cur.eq += w * eqs[k];
        freqs[k].forEach((x, i) => (cur.f[i] += w * x));
      }
      m.set(c.hand, cur);
    });
    return m;
  }, [e, state, node, freqs, eqs]);
  const total = sum(state.w);

  const setRow = (row: string, f: number[]) => onChange({ ...node, split: { rows: { ...node.split!.rows, [row]: f }, hands: node.split!.hands } });
  const paint = (hand: string) => {
    if (brush == null) return;
    const handsSplit = { ...node.split!.hands };
    if (brush === "reset") delete handsSplit[hand];
    else handsSplit[hand] = node.actions.map((_, i) => (i === brush ? 1 : 0));
    onChange({ ...node, split: { rows: node.split!.rows, hands: handsSplit } });
  };
  const one = (i: number) => node.actions.map((_, j) => (j === i ? 1 : 0));

  return (
    <div>
      <Header e={e} state={state} title={`Villain · ${facing ? `facing ${fmt(state.hero - state.vil, 1)}bb` : "first to act"}`} />

      <div className="mb-4 grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2">
        {node.actions.map((a, i) => (
          <div
            key={a.id}
            role="button"
            tabIndex={0}
            onClick={() => onPlay(i)}
            className="group relative cursor-pointer rounded-lg p-3 text-[#1a1a19]"
            style={{ backgroundColor: colors[i] }}
            title={a.kind === "fold" ? "Hand over" : "Follow this branch"}
          >
            <div className="flex items-baseline justify-between">
              <span className="text-[13px] font-semibold">{actionLabel(a)}</span>
              <span className="text-[11px] opacity-70">{fmt(out.parts![i].combos, 1)} c</span>
            </div>
            <div className="mt-2 text-[26px] font-semibold tabular-nums leading-none">{pct(out.parts![i].freq)}</div>
            <div className="mt-1 flex justify-between text-[11px] opacity-75">
              <span>Hero eq {a.kind === "fold" ? "–" : pct(out.parts![i].eq, 0)}</span>
              <span title="Hero's EV in this branch, from his last decision">EV {sgn(out.parts![i].value + base)}</span>
            </div>
            {node.actions.length > 2 && (
              <button
                type="button"
                title="Remove this action"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onChange(withoutAction(node, i));
                }}
                className="absolute right-1.5 top-1.5 hidden h-5 w-5 rounded text-[12px] hover:bg-black/10 group-hover:block"
              >
                ×
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange(withAction(node, { id: newId(), kind: facing ? "raise" : "bet", size: facing ? 2.2 : 33, next: null }))}
          className="rounded-lg border border-dashed border-line p-3 text-[12px] text-muted hover:text-foreground"
        >
          + {facing ? "Raise size" : "Bet size"}
        </button>
      </div>

      <div className="flex gap-4">
        <div className="w-[min(560px,48%)] shrink-0">
          <div className="mb-1.5 flex items-center gap-1 text-[11px] text-muted">
            <span className="mr-1">Paint</span>
            {node.actions.map((a, i) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setBrush(brush === i ? null : i)}
                className={cx("rounded px-1.5 py-0.5 text-[#1a1a19]", brush === i ? "ring-2 ring-accent" : "opacity-70")}
                style={{ backgroundColor: colors[i] }}
              >
                {actionLabel(a)}
              </button>
            ))}
            <button type="button" onClick={() => setBrush(brush === "reset" ? null : "reset")} className={cx("rounded px-1.5 py-0.5", brush === "reset" ? "bg-accent/20 text-accent" : "bg-inset")}>
              By category
            </button>
          </div>
          <div className="grid gap-px overflow-hidden rounded-md bg-line" style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))" }}>
            {GRID_HANDS.map((h) => {
              const a = hands.get(h);
              const on = a && a.w > 0;
              const own = !!node.split?.hands[h];
              return (
                <button
                  key={h}
                  type="button"
                  onClick={() => on && paint(h)}
                  title={on ? `${h} · ${fmt(a.w, 1)} combos · hero eq ${pct(a.eq / a.w, 0)}${own ? " · painted" : ""}` : h}
                  className={cx("relative aspect-[1.3] overflow-hidden bg-surface text-left", brush != null && on && "cursor-crosshair")}
                >
                  {on && (
                    <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${Math.max(10, Math.min(1, a.w / a.full) * 100)}%` }}>
                      {a.f.map((x, i) => (
                        <span key={i} className="h-full" style={{ width: `${(x / a.w) * 100}%`, backgroundColor: colors[i] }} />
                      ))}
                    </span>
                  )}
                  <span
                    className={cx(
                      "absolute left-0.5 top-0 text-[10px] font-semibold leading-tight",
                      !on ? "text-muted/40" : a.w / a.full > 0.8 ? "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]" : "text-foreground",
                    )}
                  >
                    {h}
                  </span>
                  {own && <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <div className="overflow-hidden rounded-lg border border-line">
            {rows.map((r) => {
              const f = node.split!.rows[r.id] ?? node.actions.map(() => 1 / node.actions.length);
              return (
                <div key={r.id} className="border-b border-line last:border-b-0">
                  <div className="flex items-center gap-2 px-2.5 py-1.5 text-[12px]">
                    <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="w-32 truncate text-left hover:text-accent" title="Edit the frequencies">
                      {rowLabel(r.id)}
                    </button>
                    <span className="w-14 text-right tabular-nums text-muted">{pct(r.w / total, 0)}</span>
                    <span className="flex h-3.5 flex-1 overflow-hidden rounded-sm bg-inset">
                      {r.f.map((x, i) => (
                        <span key={i} style={{ width: `${(x / r.w) * 100}%`, backgroundColor: colors[i] }} />
                      ))}
                    </span>
                    <span className="flex gap-0.5">
                      {node.actions.map((a, i) => (
                        <button
                          key={a.id}
                          type="button"
                          title={`All ${actionLabel(a)}`}
                          onClick={() => setRow(r.id, one(i))}
                          className={cx("h-5 w-6 rounded text-[10px] font-bold text-[#1a1a19]", f[i] > 0.999 ? "" : "opacity-40 hover:opacity-90")}
                          style={{ backgroundColor: colors[i] }}
                        >
                          {a.kind === "bet" || a.kind === "raise" ? a.kind[0].toUpperCase() + (node.actions.filter((x) => x.kind === a.kind).length > 1 ? (a.size ?? "") : "") : a.kind[0].toUpperCase()}
                        </button>
                      ))}
                    </span>
                  </div>
                  {open === r.id && (
                    <div className="flex flex-wrap gap-3 bg-inset px-2.5 py-2 text-[11px]">
                      {node.actions.map((a, i) => (
                        <label key={a.id} className="flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
                          {actionLabel(a)}
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={Math.round(f[i] * 100)}
                            onChange={(ev) => {
                              const x = Math.max(0, Math.min(100, Number(ev.target.value))) / 100;
                              const g = [...f];
                              g[i] = x;
                              // The passive action takes up the rest.
                              const p = node.actions.findIndex((y, j) => j !== i && (y.kind === "fold" || y.kind === "check"));
                              const others = g.reduce((s, y, j) => (j === p ? s : s + y), 0);
                              if (p >= 0) g[p] = Math.max(0, 1 - others);
                              setRow(r.id, g);
                            }}
                            className="w-12 rounded border border-line bg-surface px-1 py-0.5 text-right"
                          />
                          %
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-muted">Each combo falls in its best made hand, or its draw when it has no pair. Painted hands override their category.</p>
        </div>
      </div>
    </div>
  );
}

function CardView({ e, state, node, onDeal }: { e: Engine; state: State; node: CardNode; onDeal: (card: string) => void }) {
  const street = STREET[state.board.length + 1];
  const cards = liveCards(e.spot, state.board);
  const eqByCard = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards) {
      const ns = nextStreet(state, c, e.combos);
      m.set(c, rangeEquity(comboEquities(e.spot.hero, ns.board, e.combos), ns.w));
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e, state]);
  const ranks = "AKQJT98765432";
  return (
    <div>
      <Header e={e} state={state} title={`${street} card`} />
      <p className="mb-2 text-[12px] text-muted">Pick the {street.toLowerCase()}: hero's equity against villain's range on each card.</p>
      <div className="inline-grid gap-1" style={{ gridTemplateColumns: "repeat(13, 52px)" }}>
        {"shdc".split("").map((s) =>
          ranks.split("").map((r) => {
            const c = `${r}${s}`;
            const eq = eqByCard.get(c);
            const live = eq != null;
            const t = live ? Math.max(0, Math.min(1, eq)) : 0;
            return (
              <button
                key={c}
                type="button"
                disabled={!live}
                onClick={() => onDeal(c)}
                className={cx("flex flex-col items-center gap-0.5 rounded-md border p-1", node.card === c ? "border-accent" : "border-line", live ? "hover:border-accent" : "opacity-20")}
                style={live ? { backgroundColor: `hsl(${Math.round(t * 125)} 55% 40% / 0.35)` } : undefined}
              >
                <Card card={c} />
                <span className="text-[10px] tabular-nums">{live ? pct(eq, 0) : ""}</span>
              </button>
            );
          }),
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- side */

function TreeOutline({ e, current, onPick }: { e: Engine; current: string[]; onPick: (path: string[]) => void }) {
  const lines: React.ReactNode[] = [];
  const visit = (id: string, path: string[], depth: number, state: State, seen: Set<string>) => {
    const node = e.spot.nodes[id];
    if (!node || seen.has(id) || depth > 30) return;
    seen.add(id);
    if (node.type === "card") {
      lines.push(
        <button
          key={id}
          type="button"
          onClick={() => onPick(path)}
          style={{ paddingLeft: depth * 12 }}
          className={cx("flex w-full items-center gap-1.5 rounded py-0.5 text-left text-[12px] hover:bg-inset", current.includes(id) && "bg-accent/10")}
        >
          {node.card ? <Card card={node.card} /> : <span className="text-muted">{STREET[state.board.length + 1]} ?</span>}
        </button>,
      );
      if (node.card && node.next) visit(node.next, [...path, node.next], depth + 1, nextStreet(state, node.card, e.combos), seen);
      return;
    }
    const out = evaluate(e, id, state, node.actor);
    const colors = colorsOf(node.actions);
    node.actions.forEach((a, i) => {
      const val = node.actor === "hero" ? `${sgn(out.actions![i] + state.heroAdded)}` : pct(out.parts![i].freq, 0);
      const onPath = a.next != null && current.includes(a.next);
      lines.push(
        <button
          key={`${id}${a.id}`}
          type="button"
          onClick={() => onPick(a.next ? [...path, a.next] : path)}
          style={{ paddingLeft: depth * 12 }}
          className={cx(
            "flex w-full items-center gap-1.5 rounded py-0.5 pr-1 text-left text-[12px] hover:bg-inset",
            onPath && "bg-accent/10",
            node.actor === "hero" && out.best === i && "font-semibold",
          )}
        >
          <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: colors[i] }} />
          <span className="text-muted">{node.actor === "hero" ? "H" : "V"}</span>
          {actionLabel(a)}
          <span className="ml-auto tabular-nums text-muted">{val}</span>
        </button>,
      );
      if (!a.next) return;
      let st = state;
      if (node.actor === "villain") {
        const f = splitFor(node, e.combos, state.board);
        st = { ...state, w: Float64Array.from(state.w, (x, k) => x * (f[k][i] ?? 0)) };
      }
      visit(a.next, [...path, a.next], depth + 1, after(a, node.actor, st).state, seen);
    });
  };
  visit(e.spot.root, [], 0, rootState(e), new Set());
  return (
    <div>
      <div className="mb-2 text-[11px] text-muted">EV of hero's actions (bb), villain's frequencies. Click to go there.</div>
      {lines}
    </div>
  );
}

function SpotForm({ spot, onChange, onReset }: { spot: Spot; onChange: (s: Spot) => void; onReset: () => void }) {
  const [board, setBoard] = useState(spot.board.join(" "));
  const field = "w-full rounded border border-line bg-inset px-2 py-1 text-[12px]";
  const label = "mb-1 mt-3 block text-[11px] uppercase tracking-wide text-muted";
  const num = (k: "potBb" | "stackBb" | "eqr") => (
    <input type="number" value={spot[k]} onChange={(ev) => onChange({ ...spot, [k]: Number(ev.target.value) || 0 })} className={field} />
  );
  return (
    <div className="text-[12px]">
      <span className={label}>Name</span>
      <input value={spot.name} onChange={(ev) => onChange({ ...spot, name: ev.target.value })} className={field} />
      <div className="grid grid-cols-2 gap-2">
        <div>
          <span className={label}>Flop</span>
          <input
            value={board}
            onChange={(ev) => setBoard(ev.target.value)}
            onBlur={() => {
              const cards = board.replace(/\s+/g, "").match(/[2-9TJQKA][shdc]/gi)?.map((c) => c[0].toUpperCase() + c[1].toLowerCase()) ?? [];
              if (cards.length === 3) onChange({ ...spot, board: cards });
            }}
            className={field}
          />
        </div>
        <div>
          <span className={label}>Hero hand</span>
          <input value={spot.hero} onChange={(ev) => /^([2-9TJQKA][shdc]){2}$/.test(ev.target.value) && onChange({ ...spot, hero: ev.target.value })} className={field} />
        </div>
        <div>
          <span className={label}>Pot bb</span>
          {num("potBb")}
        </div>
        <div>
          <span className={label}>Stack bb</span>
          {num("stackBb")}
        </div>
      </div>
      <span className={label}>Hero position</span>
      <div className="flex gap-1">
        {(["OOP", "IP"] as const).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => {
              const heroIp = p === "IP";
              if (heroIp === spot.heroIp) return;
              const root = newDecision(heroIp ? "villain" : "hero", false, spot.board);
              onChange({ ...spot, heroIp, root: root.id, nodes: { [root.id]: root } });
            }}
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
            className={cx(
              "flex-1 rounded px-2 py-1",
              r.rake.pct === spot.rake.pct && r.rake.capBb === spot.rake.capBb ? "bg-accent/15 font-semibold text-accent" : "bg-inset text-muted",
            )}
          >
            {r.label}
          </button>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <label className="flex items-center gap-1 text-muted">
          %
          <input type="number" step={0.5} value={spot.rake.pct} onChange={(ev) => onChange({ ...spot, rake: { ...spot.rake, pct: Number(ev.target.value) || 0 } })} className={field} />
        </label>
        <label className="flex items-center gap-1 text-muted">
          cap
          <input type="number" value={spot.rake.capBb} onChange={(ev) => onChange({ ...spot, rake: { ...spot.rake, capBb: Number(ev.target.value) || 0 } })} className={field} />
        </label>
      </div>
      <span className={label}>EQR {spot.eqr}%</span>
      <input type="range" min={40} max={130} value={spot.eqr} onChange={(ev) => onChange({ ...spot, eqr: Number(ev.target.value) })} className="w-full accent-[var(--accent)]" />
      <span className={label}>Villain range</span>
      <textarea value={spot.villainRange} onChange={(ev) => onChange({ ...spot, villainRange: ev.target.value })} rows={5} className={cx(field, "font-mono text-[11px]")} />
      <button type="button" onClick={onReset} className="mt-4 w-full rounded bg-inset py-1.5 text-muted hover:text-foreground">
        Reset the tree
      </button>
    </div>
  );
}
