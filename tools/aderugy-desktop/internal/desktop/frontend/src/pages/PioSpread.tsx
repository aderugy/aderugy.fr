/**
 * The Spread window: for the decision the page is on, every hand's average
 * strategy over the cards of its street (the 49 turns, the rivers) and how
 * much it moves — between cards, between combos, how often an action is
 * played at all, how mixed it is — as two grids, a scatter, a table and a
 * hand's detail card by card and combo by combo. The same for any set of
 * combos: filters (suits, made hands, draws), several hands picked, the
 * user's own groups. And how alike the cards are: a card × card matrix,
 * clusters, written to the runout groups on request. It follows the page.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { CATEGORY_COLORS, NO_SUITS, quickSections, suitFilter, type RangeCombo, type SuitFilter } from "@/lib/solver/categories";
import { GRID_HANDS, RANKS, SUIT_SYMBOLS, cardRank, cardSuit, handCombos, liveCombos, type Suit } from "@/lib/solver/cards";
import { desktopApp, DesktopAppError } from "@/lib/solver/desktopApp";
import { DRAW_CLASSES, MADE_CLASSES } from "@/lib/solver/handClass";
import { isCardToken, streetStartId, type PioNode, type PioPlayer } from "@/lib/solver/pio";
import { asRunoutGroups, type RunoutGroup } from "@/lib/solver/runouts";
import {
  BETS,
  asSpreadGroups,
  cardDistances,
  clusterCards,
  inItems,
  restrictCards,
  spreadByHand,
  spreadFromDecision,
  spreadFromRunouts,
  statsOf,
  type Obs,
  type SpreadData,
  type SpreadGroup,
  type SpreadStats,
} from "../spread";
import { load, store } from "../api";
import { Card, Combo, cx, runoutGroupsKey, useLocal } from "./pioShared";

const KEYS = {
  metric: "aderugy-desktop.pio.spread.metric",
  groups: "aderugy-desktop.pio.spread.groups",
  sort: "aderugy-desktop.pio.spread.sort",
  rows: "aderugy-desktop.pio.spread.rows",
  tab: "aderugy-desktop.pio.spread.tab",
};

const errText = (e: unknown) => (e instanceof DesktopAppError || e instanceof Error ? e.message : String(e));
const pct = (x: number) => {
  const v = x * 100;
  return v >= 99.5 || v < 0.5 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, "");
};

/* ------------------------------------------------------------------ data */

type Line = { key: string; street: "flop" | "turn" | "river"; splitId: string; after: string; card: string | null };

function lineOf(file: string, id: string, node: PioNode): Line {
  const parts = id.split(":");
  let at = -1;
  for (let i = parts.length - 1; i >= 1; i--)
    if (isCardToken(parts[i])) {
      at = i;
      break;
    }
  if (at < 0) return { key: `${file}|${id}`, street: "flop", splitId: "", after: "", card: null };
  const splitId = parts.slice(0, at).join(":");
  const after = parts.slice(at + 1).join(":");
  return { key: `${file}|${splitId}|${after}`, street: node.board.length >= 5 ? "river" : "turn", splitId, after, card: parts[at] };
}

type Loaded = { data: SpreadData | null; busy: string | null; error: string | null };

/** Spreads read this session, by line (a few MB each: not kept on disk). */
const cache = new Map<string, SpreadData>();

function useSpread(file: string, stack: number, id: string, node: PioNode, line: Line, attempt: number): Loaded {
  const [state, setState] = useState<{ key: string; busy: string | null; error: string | null }>({ key: "", busy: null, error: null });
  const [, bump] = useState(0);
  useEffect(() => {
    if (cache.has(line.key)) return;
    let stop = false;
    const set = (busy: string | null, error: string | null = null) => !stop && setState({ key: line.key, busy, error });
    set("Reading every combo on every card…");
    (async () => {
      const hands = await desktopApp.handOrder();
      let data: SpreadData;
      if (line.street === "flop") {
        const startId = streetStartId(id);
        const [d, start] = await Promise.all([desktopApp.decision(file, id, true), startId === id ? null : desktopApp.node(file, startId)]);
        data = spreadFromDecision(d, hands, (start?.node ?? d.node).pot, stack);
      } else {
        let r = await desktopApp.runouts(file, line.splitId, line.after || undefined, false, true);
        data = spreadFromRunouts(r, hands, stack);
        if (data.missing.length && !stop) {
          set(`Solving ${data.missing.length} ${line.street === "river" ? "rivers" : "cards"} the save doesn't hold (~${data.missing.length} s)…`);
          r = await desktopApp.runouts(file, line.splitId, line.after || undefined, true, true);
          data = spreadFromRunouts(r, hands, stack);
        }
      }
      if (stop) return;
      cache.set(line.key, data);
      set(null);
      bump((x) => x + 1);
    })().catch((e) => set(null, errText(e)));
    return () => {
      stop = true;
    };
  }, [file, stack, id, line.key, line.street, line.splitId, line.after, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = state.key === line.key;
  return { data: cache.get(line.key) ?? null, busy: mine ? state.busy : null, error: mine ? state.error : null };
}

/* -------------------------------------------------------------- metrics */

type Metric = "sd" | "sdT" | "sdC" | "used" | "mix";
const METRICS: { id: Metric; label: string; hint: string; max: number; cards?: boolean }[] = [
  { id: "sd", label: "σ", hint: "Standard deviation of the frequency, over every card and combo", max: 0.5 },
  { id: "sdT", label: "σ cards", hint: "Does the hand change its play with the card?", max: 0.5, cards: true },
  { id: "sdC", label: "σ combos", hint: "Do the combos of the hand (suits, blockers) play differently?", max: 0.5 },
  { id: "used", label: "% cards", hint: "Share of the cards where the hand plays the action over 5%", max: 1, cards: true },
  { id: "mix", label: "Mix", hint: "1 − frequency of each combo's main action, averaged (0 = pure)", max: 0.67 },
];
const asMetric = (v: unknown): Metric => (METRICS.some((m) => m.id === v) ? (v as Metric) : "sd");
const metricOf = (s: SpreadStats, m: Metric, a: number) => (m === "mix" ? s.mix : s[m][a]);

/** 0 → the cell's own background, 1 → light violet. */
function ramp(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.6 ? `rgb(124 104 238 / ${(x / 0.6) * 0.85})` : `rgb(${Math.round(124 + (x - 0.6) * 2.5 * 81)} ${Math.round(104 + (x - 0.6) * 2.5 * 91)} 248 / 0.9)`;
}

/* -------------------------------------------------------------- subject */

/** What the detail shows: nothing (the whole range, filtered), hands / combos picked, a group of the user's, a class. */
type Sel = { kind: "none" } | { kind: "items"; items: string[] } | { kind: "group"; id: string } | { kind: "class"; id: string };

type Row = { key: string; label: string; stats: SpreadStats; sel: Sel; group?: SpreadGroup };

/* ================================================================ window */

export function SpreadWindow({
  file,
  stack,
  name,
  id,
  node,
}: {
  file: string;
  /** The tree's effective stack, chips. */
  stack: number;
  name: (p: PioPlayer | undefined) => string;
  /** The page's node: a decision is studied; on anything else the last decision stays. */
  id: string;
  node: PioNode | undefined;
}) {
  const last = useRef<{ id: string; node: PioNode } | null>(null);
  if (node?.player && node.type !== "END_NODE" && node.children > 0) last.current = { id, node };
  const cur = last.current;
  if (!cur) {
    return <div className="flex h-full items-center justify-center bg-background p-6 text-sm text-muted">Open a decision in the main window.</div>;
  }
  return <Spread file={file} stack={stack} name={name} id={cur.id} node={cur.node} />;
}

function Spread({ file, stack, name, id, node }: { file: string; stack: number; name: (p: PioPlayer | undefined) => string; id: string; node: PioNode }) {
  const line = useMemo(() => lineOf(file, id, node), [file, id, node]);
  const [attempt, setAttempt] = useState(0);
  const { data: full, busy, error } = useSpread(file, stack, id, node, line, attempt);
  // Cards switched off (Filters): everything is computed on the others. Kept from node to node.
  const [off, setOff] = useState<Set<string>>(new Set());
  const data = useMemo(() => (full && off.size ? restrictCards(full, off) : full), [full, off]);
  const cardsOff = full && data ? full.cards.length - data.cards.length : 0;
  // Kept from node to node: the action (by label), the metric, the selection, the filters.
  const [actLabel, setActLabel] = useState<string | null>(null);
  const [metric, setMetricState] = useState<Metric>(() => asMetric(load(KEYS.metric, "sd")));
  const setMetric = (m: Metric) => {
    setMetricState(m);
    store(KEYS.metric, m);
  };
  const [sel, setSel] = useState<Sel>({ kind: "none" });
  const [suits, setSuits] = useState<SuitFilter>(NO_SUITS);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [classesOn, setClassesOn] = useState<"card" | "base">("card");
  const [groups, setGroups] = useLocal<SpreadGroup[]>(KEYS.groups, [], asSpreadGroups);
  const [tab, setTab] = useLocal<"detail" | "filters" | "similar">(KEYS.tab, "detail", (v) => (v === "filters" || v === "similar" ? v : "detail"));
  const [hover, setHover] = useState<string | null>(null);

  const T = data?.cards.length ?? 0;
  const hasCards = T > 1;
  // No action picked yet (or gone): Bets when there are several sizes, else the first bet, else the first.
  const actIdx = useMemo(() => {
    if (!data) return 0;
    const i = data.actions.findIndex((a) => a.label === actLabel);
    if (i >= 0) return i;
    const b = data.actions.findIndex((a) => a.label === BETS);
    if (b >= 0) return b;
    const k = data.actions.findIndex((a) => a.kind === "bet" || a.kind === "raise");
    return k >= 0 ? k : 0;
  }, [data, actLabel]);
  const met = METRICS.find((m) => m.id === metric && (!m.cards || hasCards)) ?? METRICS[0];

  /* ---- classes (made hands, draws) on each card's board, or on the board before the card */
  const classes = useMemo(() => {
    if (!data) return { sections: [] as { id: string; label: string; groups: { id: string; label: string }[] }[], member: [] as Map<string, Set<string>>[] };
    const combos = [...new Set(data.obs.map((o) => o.combo))];
    const fake: RangeCombo[] = combos.map((c) => ({ combo: c, hand: data.obs.find((o) => o.combo === c)!.hand, reach: 1, strategy: [] }));
    const boards = classesOn === "base" || !hasCards ? [data.boards[0].slice(0, hasCards ? -1 : undefined)] : data.boards;
    const sections: { id: string; label: string; groups: { id: string; label: string }[] }[] = [];
    const member = boards.map((b) => {
      const m = new Map<string, Set<string>>();
      for (const s of quickSections(fake, b, null, null)) {
        let sec = sections.find((x) => x.id === s.id);
        if (!sec) sections.push((sec = { id: s.id, label: s.label, groups: [] }));
        for (const g of s.groups) {
          if (!sec.groups.some((x) => x.id === g.id)) sec.groups.push({ id: g.id, label: g.label });
          m.set(g.id, new Set(fake.filter(g.test).map((c) => c.combo)));
        }
      }
      return m;
    });
    // The classes' own order (strongest first), whatever card brought them in.
    const rank = (gid: string) => {
      const [kind, k] = gid.split(":");
      return kind === "made" ? MADE_CLASSES.indexOf(k as (typeof MADE_CLASSES)[number]) : kind === "draw" ? DRAW_CLASSES.indexOf(k as (typeof DRAW_CLASSES)[number]) : 0;
    };
    for (const sec of sections) sec.groups.sort((x, y) => rank(x.id) - rank(y.id));
    return { sections, member };
  }, [data, classesOn, hasCards]);
  const inClass = (gid: string, o: Obs) => classes.member[classes.member.length > 1 ? o.t : 0]?.get(gid)?.has(o.combo) ?? false;

  /* ---- the filter: suits, the classes picked (OR within a section, AND across), and the
   * user's groups picked (one more section: in any of them). Everything follows it: both
   * grids, the scatter, the table, the detail. */
  const pass = useMemo(() => {
    const sf = suitFilter(suits);
    const active = classes.sections.map((s) => s.groups.filter((g) => picked.has(g.id)).map((g) => g.id)).filter((l) => l.length > 0);
    const mine = groups.filter((g) => picked.has(GROUP_FILTER + g.id)).map((g) => new Set(g.items));
    if (!sf && active.length === 0 && mine.length === 0) return null;
    return (o: Obs) =>
      (!sf || sf({ combo: o.combo, hand: o.hand, reach: 1, strategy: [] })) &&
      active.every((ids) => ids.some((g) => inClass(g, o))) &&
      (mine.length === 0 || mine.some((set) => inItems(set, o.combo, o.hand)));
  }, [suits, picked, classes, groups]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = !!pass;
  const passed = useMemo(() => (data ? (pass ? data.obs.filter(pass) : data.obs) : []), [data, pass]);
  const byHand = useMemo(() => (data ? spreadByHand(data, pass) : new Map<string, SpreadStats>()), [data, pass]);

  /* ---- the subject of the detail */
  const selItems = sel.kind === "items" ? sel.items : sel.kind === "group" ? (groups.find((g) => g.id === sel.id)?.items ?? []) : [];
  const subjectObs = useMemo(() => {
    if (!data) return [];
    if (sel.kind === "none") return passed;
    if (sel.kind === "class") return passed.filter((o) => inClass(sel.id, o));
    const set = new Set(selItems);
    return passed.filter((o) => inItems(set, o.combo, o.hand));
  }, [data, passed, sel, selItems.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const subject = useMemo(() => (data ? statsOf(data, subjectObs) : null), [data, subjectObs]);
  const subjectLabel =
    sel.kind === "none"
      ? filtered
        ? "Filtered range"
        : "Whole range"
      : sel.kind === "class"
        ? (classes.sections.flatMap((s) => s.groups).find((g) => g.id === sel.id)?.label ?? "Class")
        : sel.kind === "group"
          ? (groups.find((g) => g.id === sel.id)?.name ?? "Group")
          : sel.items.length <= 4
            ? sel.items.join(", ")
            : `${sel.items.length} hands / combos`;
  const marked = new Set(sel.kind === "items" || sel.kind === "group" ? selItems : []);

  /* ---- rows of the table / scatter: hands, or groups (classes + the user's) */
  const [rowsKind, setRowsKind] = useLocal<"hands" | "groups">(KEYS.rows, "hands", (v) => (v === "groups" ? "groups" : "hands"));
  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    if (rowsKind === "hands") return [...byHand].map(([h, s]) => ({ key: h, label: h, stats: s, sel: { kind: "items", items: [h] } as Sel }));
    const out: Row[] = [];
    for (const g of groups) {
      const set = new Set(g.items);
      const s = statsOf(data, passed.filter((o) => inItems(set, o.combo, o.hand)));
      if (s) out.push({ key: `g:${g.id}`, label: g.name, stats: s, sel: { kind: "group", id: g.id }, group: g });
    }
    for (const sec of classes.sections)
      for (const g of sec.groups) {
        const s = statsOf(data, passed.filter((o) => inClass(g.id, o)));
        if (s) out.push({ key: `c:${g.id}`, label: g.label, stats: s, sel: { kind: "class", id: g.id } });
      }
    return out;
  }, [data, rowsKind, byHand, groups, passed, classes]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- picking */
  const pickItem = (item: string, add: boolean) => {
    if (add && sel.kind === "group") {
      // A group picked: ctrl-click edits it.
      setGroups(groups.map((g) => (g.id === sel.id ? { ...g, items: g.items.includes(item) ? g.items.filter((x) => x !== item) : [...g.items, item] } : g)));
      return;
    }
    if (add) {
      const cur = sel.kind === "items" ? sel.items : [];
      const next = cur.includes(item) ? cur.filter((x) => x !== item) : [...cur, item];
      setSel(next.length ? { kind: "items", items: next } : { kind: "none" });
    } else {
      setSel(sel.kind === "items" && sel.items.length === 1 && sel.items[0] === item ? { kind: "none" } : { kind: "items", items: [item] });
    }
    setTab("detail");
  };
  const pickRow = (r: Row) => {
    setSel(JSON.stringify(sel) === JSON.stringify(r.sel) ? { kind: "none" } : r.sel);
    setTab("detail");
  };

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6 text-sm text-muted">
        {error ? (
          <span className="flex items-center gap-2 text-red-500">
            {error}
            <button type="button" onClick={() => setAttempt((x) => x + 1)} className="rounded-md border border-line px-2 py-0.5 text-muted hover:text-foreground">
              Retry
            </button>
          </span>
        ) : (
          <span className="flex items-center gap-2">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-transparent" />
            {busy ?? "Loading…"}
          </span>
        )}
      </div>
    );
  }

  const a = data.actions[actIdx];
  const real = data.actions.filter((x) => !x.virtual);
  const totalCombos = [...byHand.values()].reduce((s, h) => s + h.combos, 0);
  const actorName = name(node.player);
  const board = node.board.slice(0, line.street === "river" ? 4 : 3);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {/* ------------------------------------------------ bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-3 py-2 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="flex gap-0.5">
            {board.map((c) => (
              <Card key={c} card={c} />
            ))}
          </span>
          <b>{actorName}</b>
          <span className="text-muted">
            {hasCards ? `${T} ${line.street}s${line.after ? " · this line" : ""}` : "flop · combos only"}
          </span>
          {busy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-transparent" title={busy} />}
        </span>
        <Seg>
          {data.actions.map((x, i) => (
            <SegButton key={x.label} on={i === actIdx} onClick={() => setActLabel(x.label)} title={x.virtual ? "Every bet / raise size together" : undefined}>
              <span className="size-2.5 rounded-sm" style={{ backgroundColor: x.color, outline: x.virtual ? "1px dashed currentColor" : undefined }} />
              {x.label}
            </SegButton>
          ))}
        </Seg>
        <Seg>
          {METRICS.filter((m) => !m.cards || hasCards).map((m) => (
            <SegButton key={m.id} on={m.id === met.id} onClick={() => setMetric(m.id)} title={m.hint}>
              {m.label}
            </SegButton>
          ))}
        </Seg>
        {filtered && (
          <button
            type="button"
            onClick={() => {
              setSuits(NO_SUITS);
              setPicked(new Set());
            }}
            className="rounded-md bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
          >
            Filter ✕
          </button>
        )}
        {cardsOff > 0 && full && (
          <button
            type="button"
            onClick={() => setOff(new Set())}
            title={`Off: ${full.cards.filter((c) => off.has(c)).join(" ")} (click: every ${line.street} back)`}
            className="rounded-md bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
          >
            {data.cards.length}/{full.cards.length} {line.street}s ✕
          </button>
        )}
        <span className="ml-auto text-muted">
          {totalCombos.toFixed(0)} combos · {a.label} {subject && sel.kind === "none" ? `${pct(subject.mu[actIdx])}%` : ""}
        </span>
      </div>

      {/* ------------------------------------------------ body */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-3 overflow-y-auto p-3">
        <Box title="Average" right={<Legend actions={real} />}>
          <Grid
            byHand={byHand}
            marked={marked}
            hover={hover}
            onHover={setHover}
            onPick={pickItem}
            cell={(h, s) => (
              <>
                <span className="absolute inset-x-0 bottom-0 flex" style={{ height: `${Math.max(8, Math.min(1, s.combos / Math.max(1, liveCombos(h, new Set(node.board.slice(0, 3))))) * 100)}%` }}>
                  {real.map((x, i) => (
                    <span key={x.label} className="h-full" style={{ width: `${s.mu[i] * 100}%`, backgroundColor: x.color }} />
                  ))}
                </span>
                <Num>{pct(s.mu[actIdx])}</Num>
              </>
            )}
            title={(h, s) => tip(h, s, data, hasCards)}
          />
        </Box>
        <Box title={met.id === "mix" ? "Mix (every action)" : `${met.label} · ${a.label}`} right={<span className="text-muted" title={met.hint}>ⓘ</span>}>
          <Grid
            byHand={byHand}
            marked={marked}
            hover={hover}
            onHover={setHover}
            onPick={pickItem}
            cell={(_, s) => (
              <>
                <span className="absolute inset-0" style={{ backgroundColor: ramp(metricOf(s, met.id, actIdx) / met.max) }} />
                <Num light>{pct(metricOf(s, met.id, actIdx))}</Num>
              </>
            )}
            title={(h, s) => tip(h, s, data, hasCards)}
            light
          />
          <div className="mt-1.5 flex items-center gap-2 text-[10px] text-muted">
            0
            <span className="h-1.5 w-32 rounded-full" style={{ background: `linear-gradient(90deg, ${[0, 0.2, 0.4, 0.6, 0.8, 1].map(ramp).join(",")})` }} />
            {pct(met.max)}
            {met.id === "used" ? "%" : " pts"}
          </div>
        </Box>

        <aside className="row-span-2 flex min-h-0 flex-col rounded-lg border border-line bg-surface">
          <div className="flex h-8 shrink-0 items-end gap-1 border-b border-line px-2">
            {(
              [
                ["detail", "Detail"],
                ["filters", filtered || cardsOff > 0 ? "Filters •" : "Filters"],
                ...(hasCards ? [["similar", "Similarity"]] : []),
              ] as [typeof tab, string][]
            ).map(([k, l]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={cx("relative px-2 pb-1.5 text-xs", tab === k ? "font-semibold" : "text-muted hover:text-foreground")}
              >
                {l}
                {tab === k && <span className="absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-accent" />}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            {tab === "detail" && (
              <Detail
                data={data}
                stats={subject}
                obs={subjectObs}
                label={subjectLabel}
                sel={sel}
                actIdx={actIdx}
                hasCards={hasCards}
                street={line.street}
                onPick={pickItem}
                onClear={() => setSel({ kind: "none" })}
                onSave={(nm) => {
                  if (sel.kind !== "items") return;
                  const g = { id: crypto.randomUUID(), name: nm, items: sel.items };
                  setGroups([...groups, g]);
                  setSel({ kind: "group", id: g.id });
                }}
                onRename={(nm) => sel.kind === "group" && setGroups(groups.map((g) => (g.id === sel.id ? { ...g, name: nm } : g)))}
                onDelete={() => {
                  if (sel.kind !== "group") return;
                  setGroups(groups.filter((g) => g.id !== sel.id));
                  setSel({ kind: "none" });
                }}
              />
            )}
            {tab === "filters" && (
              <Filters
                sections={classes.sections}
                picked={picked}
                onPick={setPicked}
                suits={suits}
                onSuits={setSuits}
                classesOn={classesOn}
                onClassesOn={hasCards ? setClassesOn : null}
                street={line.street}
                groups={groups}
                onShowGroup={(g) => {
                  setSel({ kind: "group", id: g.id });
                  setTab("detail");
                }}
                cards={full && full.cards.length > 1 ? full.cards : []}
                off={off}
                onOff={setOff}
              />
            )}
            {tab === "similar" && hasCards && (
              <Similarity data={data} obs={subjectObs} label={subjectLabel} file={file} splitId={line.splitId} street={line.street} current={line.card} />
            )}
          </div>
        </aside>

        <Box title={`Often or rarely, steady or not · ${a.label}`} right={<RowsSwitch kind={rowsKind} onKind={setRowsKind} />}>
          <Scatter rows={rows} actIdx={actIdx} metric={met} color={a.color} actLabel={a.label} selKey={JSON.stringify(sel)} onPick={pickRow} />
        </Box>
        <Box title={rowsKind === "hands" ? "Every hand" : "Groups"} right={<RowsSwitch kind={rowsKind} onKind={setRowsKind} />}>
          <Table rows={rows} data={data} actIdx={actIdx} hasCards={hasCards} selKey={JSON.stringify(sel)} onPick={pickRow} />
        </Box>
      </div>
    </div>
  );
}

function tip(h: string, s: SpreadStats, data: SpreadData, hasCards: boolean): string {
  return [
    `${h} · ${s.combos.toFixed(1)} combos · mix ${pct(s.mix)}%`,
    ...data.actions.map((x, i) => `${x.label}: ${pct(s.mu[i])}%  σ ${pct(s.sd[i])}${hasCards ? `  · on ${pct(s.used[i])}% of cards` : ""}`),
  ].join("\n");
}

/* ------------------------------------------------------------- pieces */

function Seg({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex overflow-hidden rounded-md border border-line">{children}</span>;
}

function SegButton({ on, onClick, title, children }: { on: boolean; onClick: () => void; title?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cx("flex items-center gap-1 border-l border-line px-2 py-1 first:border-l-0", on ? "bg-inset font-semibold text-foreground" : "text-muted hover:text-foreground")}
    >
      {children}
    </button>
  );
}

function Box({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-2.5">
      <h2 className="mb-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-muted">
        <span className="truncate">{title}</span>
        {right}
      </h2>
      {children}
    </section>
  );
}

function Legend({ actions }: { actions: { label: string; color: string }[] }) {
  return (
    <span className="flex flex-wrap gap-x-2 text-[10px] font-normal">
      {actions.map((x) => (
        <span key={x.label} className="flex items-center gap-1">
          <span className="size-2 rounded-sm" style={{ backgroundColor: x.color }} />
          {x.label}
        </span>
      ))}
    </span>
  );
}

function RowsSwitch({ kind, onKind }: { kind: "hands" | "groups"; onKind: (k: "hands" | "groups") => void }) {
  return (
    <Seg>
      <SegButton on={kind === "hands"} onClick={() => onKind("hands")}>
        Hands
      </SegButton>
      <SegButton on={kind === "groups"} onClick={() => onKind("groups")} title="Made hands, draws and your groups, each as one hand">
        Groups
      </SegButton>
    </Seg>
  );
}

function Num({ children, light = false }: { children: React.ReactNode; light?: boolean }) {
  return (
    <span className={cx("absolute bottom-0.5 right-1 text-[10px] font-medium leading-none tabular-nums", light ? "text-foreground" : "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.7)]")}>
      {children}
    </span>
  );
}

function Grid({
  byHand,
  marked,
  hover,
  onHover,
  onPick,
  cell,
  title,
  light = false,
}: {
  /** Labels in the text colour (cells without dark bars). */
  light?: boolean;
  byHand: Map<string, SpreadStats>;
  marked: Set<string>;
  hover: string | null;
  onHover: (h: string | null) => void;
  onPick: (item: string, add: boolean) => void;
  cell: (hand: string, s: SpreadStats) => React.ReactNode;
  title: (hand: string, s: SpreadStats) => string;
}) {
  return (
    <div
      className="grid gap-px overflow-hidden rounded-md bg-line"
      style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))" }}
      onMouseLeave={() => onHover(null)}
      title="Click: this hand · Ctrl / Shift-click: add to the selection (or to the group shown)"
    >
      {GRID_HANDS.map((h) => {
        const s = byHand.get(h);
        const on = marked.has(h) || (marked.size > 0 && handCombos(h).some((c) => marked.has(c)));
        return (
          <button
            key={h}
            type="button"
            disabled={!s}
            title={s ? title(h, s) : undefined}
            onMouseEnter={() => onHover(h)}
            onClick={(e) => s && onPick(h, e.ctrlKey || e.shiftKey || e.metaKey)}
            className={cx(
              "relative aspect-[1.3] overflow-hidden bg-surface text-left disabled:cursor-default",
              on && "z-10 outline outline-2 outline-accent",
              !on && hover === h && s && "z-10 outline outline-1 outline-muted",
            )}
          >
            {s && cell(h, s)}
            <span className={cx("absolute left-1 top-0.5 text-[10px] font-semibold leading-none", !s ? "text-muted/40" : light ? "text-foreground" : "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.7)]")}>{h}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------- detail */

const SUIT_ORDER: Suit[] = ["s", "h", "d", "c"];
const byCardOrder = (a: string, b: string) =>
  RANKS.indexOf(cardRank(a) as (typeof RANKS)[number]) - RANKS.indexOf(cardRank(b) as (typeof RANKS)[number]) ||
  SUIT_ORDER.indexOf(cardSuit(a) as Suit) - SUIT_ORDER.indexOf(cardSuit(b) as Suit);

function Detail({
  data,
  stats,
  obs,
  label,
  sel,
  actIdx,
  hasCards,
  street,
  onPick,
  onClear,
  onSave,
  onRename,
  onDelete,
}: {
  data: SpreadData;
  stats: SpreadStats | null;
  obs: Obs[];
  label: string;
  sel: Sel;
  actIdx: number;
  hasCards: boolean;
  street: string;
  onPick: (item: string, add: boolean) => void;
  onClear: () => void;
  onSave: (name: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const real = data.actions.filter((x) => !x.virtual);
  const a = data.actions[actIdx];
  const hands = useMemo(() => {
    const by = spreadByHand({ ...data, obs }, null);
    return [...by].sort((x, y) => y[1].mu[actIdx] - x[1].mu[actIdx]);
  }, [data, obs, actIdx]);
  if (!stats) return <p className="text-xs text-muted">Nothing in range here{sel.kind !== "none" ? " (check the filters)" : ""}.</p>;
  const order = data.cards.map((c, t) => ({ c, t })).sort((x, y) => byCardOrder(x.c, y.c));
  const save = () => {
    if (naming?.trim()) (sel.kind === "group" ? onRename : onSave)(naming.trim());
    setNaming(null);
  };
  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <b className="truncate text-sm">{label}</b>
        <span className="text-muted">
          {stats.combos.toFixed(1)} combos · mix {pct(stats.mix)}%
        </span>
        <span className="ml-auto flex gap-1">
          {naming != null ? (
            <input
              autoFocus
              value={naming}
              placeholder="Name"
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") save();
                if (e.key === "Escape") setNaming(null);
              }}
              onBlur={save}
              className="w-28 rounded border border-line bg-background px-1.5 py-0.5"
            />
          ) : (
            <>
              {sel.kind === "items" && (
                <IconButton onClick={() => setNaming("")} title="Save these hands / combos as a group">
                  ＋ Group
                </IconButton>
              )}
              {sel.kind === "group" && (
                <>
                  <IconButton onClick={() => setNaming(label)} title="Rename (Ctrl-click hands or combos to add / remove them)">
                    ✎
                  </IconButton>
                  <IconButton onClick={onDelete} title="Delete the group">
                    🗑
                  </IconButton>
                </>
              )}
              {sel.kind !== "none" && (
                <IconButton onClick={onClear} title="Back to the whole range">
                  ✕
                </IconButton>
              )}
            </>
          )}
        </span>
      </div>

      <table className="w-full text-[11px] tabular-nums">
        <thead className="text-[10px] text-muted">
          <tr>
            <th className="text-left font-medium" />
            <th className="text-right font-medium">μ</th>
            <th className="text-right font-medium">σ</th>
            {hasCards && <th className="text-right font-medium">σ cards</th>}
            <th className="text-right font-medium">σ combos</th>
            {hasCards && <th className="text-right font-medium">% cards</th>}
          </tr>
        </thead>
        <tbody>
          {data.actions.map((x, i) => (
            <tr key={x.label} className={cx(i === actIdx && "font-semibold")}>
              <td className="flex items-center gap-1 py-0.5">
                <span className="size-2 rounded-sm" style={{ backgroundColor: x.color, outline: x.virtual ? "1px dashed currentColor" : undefined }} />
                {x.label}
              </td>
              <td className="text-right">{pct(stats.mu[i])}%</td>
              <td className="text-right">{pct(stats.sd[i])}</td>
              {hasCards && <td className="text-right">{pct(stats.sdT[i])}</td>}
              <td className="text-right">{pct(stats.sdC[i])}</td>
              {hasCards && <td className="text-right">{pct(stats.used[i])}%</td>}
            </tr>
          ))}
        </tbody>
      </table>

      {hasCards && (
        <div>
          <p className="mb-1 flex justify-between text-[11px] font-semibold text-muted">
            <span className="capitalize">By {street}</span>
            <span className="font-normal">number = {a.label}</span>
          </p>
          <div className="grid grid-cols-8 gap-0.5">
            {order.map(({ c, t }) => {
              const pc = stats.perCard[t];
              return (
                <div
                  key={c}
                  className={cx("relative h-8 overflow-hidden rounded-sm bg-inset", !pc && "opacity-30")}
                  title={pc ? `${c} · ${data.actions.map((x, i) => `${x.label} ${pct(pc.f[i])}%`).join(" · ")}` : `${c}: not in range`}
                >
                  {pc && (
                    <span className="absolute inset-0 flex flex-col-reverse">
                      {real.map((x, i) => (
                        <span key={x.label} style={{ height: `${pc.f[i] * 100}%`, backgroundColor: x.color }} />
                      ))}
                    </span>
                  )}
                  <span className="absolute left-0.5 top-0 text-[10px] font-bold text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.8)]">
                    {cardRank(c)}
                    <span style={{ color: `var(--suit-${cardSuit(c)})` }}>{SUIT_SYMBOLS[cardSuit(c) as Suit]}</span>
                  </span>
                  {pc && <span className="absolute bottom-0 right-0.5 text-[9px] text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.8)]">{pct(pc.f[actIdx])}</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hands.length > 1 && (
        <div>
          <p className="mb-1 flex justify-between text-[11px] font-semibold text-muted">
            <span>By hand</span>
            <span className="font-normal">μ {a.label} · σ</span>
          </p>
          <div className="grid grid-cols-3 gap-0.5">
            {hands.slice(0, 60).map(([h, s]) => (
              <button
                key={h}
                type="button"
                onClick={(e) => onPick(h, e.ctrlKey || e.shiftKey || e.metaKey)}
                className="flex justify-between rounded-sm bg-inset px-1.5 py-0.5 text-[11px] tabular-nums hover:outline hover:outline-1 hover:outline-accent"
              >
                <b>{h}</b>
                <span>
                  {pct(s.mu[actIdx])} <span className="text-muted">{pct(s.sd[actIdx])}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {stats.perCombo.length <= 60 && (
        <div>
          <p className="mb-1 flex justify-between text-[11px] font-semibold text-muted">
            <span>By combo{hasCards ? ` (average over the ${street}s)` : ""}</span>
            <span className="font-normal">{a.label}</span>
          </p>
          <div className="grid grid-cols-4 gap-0.5">
            {[...stats.perCombo]
              .sort((x, y) => y.f[actIdx] - x.f[actIdx])
              .map((c) => (
                <button
                  key={c.combo}
                  type="button"
                  onClick={(e) => onPick(c.combo, e.ctrlKey || e.shiftKey || e.metaKey)}
                  title={data.actions.map((x, i) => `${x.label} ${pct(c.f[i])}%`).join(" · ")}
                  className="flex justify-between rounded-sm bg-inset px-1.5 py-0.5 text-[11px] tabular-nums hover:outline hover:outline-1 hover:outline-accent"
                >
                  <Combo combo={c.combo} />
                  <span>{pct(c.f[actIdx])}</span>
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

function IconButton({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={title} className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-foreground">
      {children}
    </button>
  );
}

/* ------------------------------------------------------------- filters */

/** Ids of the user's groups in the filter's picked set (beside class ids). */
const GROUP_FILTER = "group:";

function Filters({
  sections,
  picked,
  onPick,
  suits,
  onSuits,
  classesOn,
  onClassesOn,
  street,
  groups,
  onShowGroup,
  cards,
  off,
  onOff,
}: {
  sections: { id: string; label: string; groups: { id: string; label: string }[] }[];
  picked: Set<string>;
  onPick: (s: Set<string>) => void;
  suits: SuitFilter;
  onSuits: (s: SuitFilter) => void;
  classesOn: "card" | "base";
  onClassesOn: ((v: "card" | "base") => void) | null;
  street: string;
  groups: SpreadGroup[];
  onShowGroup: (g: SpreadGroup) => void;
  /** The street's cards (none on the flop), and those switched off. */
  cards: string[];
  off: Set<string>;
  onOff: (s: Set<string>) => void;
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
  const before = street === "river" ? "Turn" : "Flop";
  return (
    <div className="space-y-3 text-xs">
      <div className="space-y-1.5">
        {suitRow("high", "High")}
        {suitRow("low", "Low")}
      </div>
      {onClassesOn && (
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted">Classes on</span>
          <Seg>
            <SegButton on={classesOn === "card"} onClick={() => onClassesOn("card")} title={`Made hand / draw on each ${street}'s board`}>
              Each {street}
            </SegButton>
            <SegButton on={classesOn === "base"} onClick={() => onClassesOn("base")} title={`Made hand / draw on the ${before.toLowerCase()}: the same combos on every card`}>
              {before}
            </SegButton>
          </Seg>
        </div>
      )}
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        {sections.map((s) => (
          <div key={s.id} className={s.id === "made" ? "row-span-2" : ""}>
            <p className="mb-1 text-[11px] font-semibold text-muted">{s.label}</p>
            {s.groups.map((g) => {
              const on = picked.has(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => toggle(g.id)}
                  className={cx("mb-0.5 block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px]", on ? "bg-accent/15 font-semibold" : "hover:bg-inset")}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {cards.length > 0 && <CardToggles cards={cards} off={off} onOff={onOff} street={street} />}
      <div>
        <p className="mb-1 text-[11px] font-semibold text-muted">My groups</p>
        {groups.length === 0 ? (
          <p className="text-[11px] text-muted">Ctrl-click hands or combos, then ＋ Group in Detail.</p>
        ) : (
          <div className="flex flex-wrap gap-1">
            {groups.map((g) => {
              const on = picked.has(GROUP_FILTER + g.id);
              return (
                <span key={g.id} className={cx("flex items-center overflow-hidden rounded-md border text-[11px]", on ? "border-accent bg-accent/15 font-semibold" : "border-line")}>
                  <button type="button" onClick={() => toggle(GROUP_FILTER + g.id)} className="px-1.5 py-0.5 hover:bg-inset" title={`Filter: ${g.items.join(", ")}`}>
                    {g.name}
                  </button>
                  <button type="button" onClick={() => onShowGroup(g)} className="border-l border-line px-1 py-0.5 text-muted hover:bg-inset hover:text-foreground" title="Detail">
                    ⓘ
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The street's cards, on or off: click a card, a rank (its row) or a suit (its
 * column). At least one card stays on.
 */
function CardToggles({ cards, off, onOff, street }: { cards: string[]; off: Set<string>; onOff: (s: Set<string>) => void; street: string }) {
  const have = new Set(cards);
  const on = cards.filter((c) => !off.has(c)).length;
  const set = (list: string[], value: boolean) => {
    const next = new Set([...off].filter((c) => have.has(c)));
    for (const c of list) {
      if (value) next.delete(c);
      else next.add(c);
    }
    if (next.size < cards.length) onOff(next);
  };
  // A row / column: all on → all off, else all on.
  const flip = (list: string[]) => set(list, list.some((c) => off.has(c)));
  const suits: Suit[] = ["s", "h", "d", "c"];
  const ranks = [...RANKS].reverse().filter((r) => suits.some((s) => have.has(r + s)));
  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <p className="text-[11px] font-semibold capitalize text-muted">
          {street}s · {on}/{cards.length}
        </p>
        <button type="button" onClick={() => set(cards, true)} className="ml-auto rounded px-1.5 text-[11px] text-muted hover:bg-inset hover:text-foreground">
          All
        </button>
        <button type="button" onClick={() => onOff(new Set(cards.filter((c) => !off.has(c))))} disabled={on === cards.length} className="rounded px-1.5 text-[11px] text-muted hover:bg-inset hover:text-foreground disabled:opacity-40" title="Switch every card">
          Invert
        </button>
      </div>
      <div className="grid w-fit grid-cols-[auto_repeat(4,auto)] gap-0.5">
        <span />
        {suits.map((s) => (
          <button key={s} type="button" onClick={() => flip(cards.filter((c) => cardSuit(c) === s))} className="rounded px-1 text-sm hover:bg-inset" style={{ color: `var(--suit-${s})` }} title={`Every ${SUIT_SYMBOLS[s]}`}>
            {SUIT_SYMBOLS[s]}
          </button>
        ))}
        {ranks.map((r) => (
          <div key={r} className="contents">
            <button type="button" onClick={() => flip(cards.filter((c) => cardRank(c) === r))} className="rounded px-1 text-left text-[11px] font-semibold text-muted hover:bg-inset hover:text-foreground" title={`Every ${r}`}>
              {r}
            </button>
            {suits.map((s) => {
              const c = r + s;
              if (!have.has(c)) return <span key={c} />;
              const isOn = !off.has(c);
              return (
                <button key={c} type="button" onClick={() => set([c], !isOn)} className={cx("rounded p-px", isOn ? "" : "opacity-25 grayscale")} title={`${c}: ${isOn ? "on (click: off)" : "off (click: on)"}`}>
                  <Card card={c} />
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- scatter */

function Scatter({
  rows,
  actIdx,
  metric,
  color,
  actLabel,
  selKey,
  onPick,
}: {
  rows: Row[];
  actIdx: number;
  metric: (typeof METRICS)[number];
  color: string;
  actLabel: string;
  selKey: string;
  onPick: (r: Row) => void;
}) {
  const W = 520;
  const H = 340;
  const L = 40;
  const R = 10;
  const T = 10;
  const B = 30;
  const iw = W - L - R;
  const ih = H - T - B;
  const x = (v: number) => L + v * iw;
  const y = (v: number) => T + ih - (Math.min(v, metric.max) / metric.max) * ih;
  const maxc = Math.max(1e-9, ...rows.map((r) => r.stats.combos));
  const val = (r: Row) => metricOf(r.stats, metric.id, actIdx);
  const top = new Set([...rows].sort((a, b) => val(b) - val(a)).slice(0, 8).map((r) => r.key));
  const sigma = metric.id === "sd" || metric.id === "sdT" || metric.id === "sdC";
  let curve = "";
  if (sigma) for (let i = 0; i <= 50; i++) curve += `${i ? "L" : "M"}${x(i / 50)},${y(Math.sqrt((i / 50) * (1 - i / 50)))}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full text-muted">
      <rect x={L} y={T} width={iw} height={ih} fill="none" stroke="var(--color-line, currentColor)" strokeOpacity={0.4} />
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <g key={v} fontSize={10} fill="currentColor">
          <line x1={x(v)} x2={x(v)} y1={T} y2={T + ih} stroke="currentColor" strokeOpacity={0.12} />
          <text x={x(v)} y={T + ih + 12} textAnchor="middle">
            {v * 100}%
          </text>
          <line x1={L} x2={L + iw} y1={y(v * metric.max)} y2={y(v * metric.max)} stroke="currentColor" strokeOpacity={0.12} />
          <text x={L - 5} y={y(v * metric.max) + 3} textAnchor="end">
            {pct(v * metric.max)}
          </text>
        </g>
      ))}
      {sigma && (
        <>
          <path d={curve} fill="none" stroke="currentColor" strokeOpacity={0.5} strokeDasharray="3 3" />
          <text x={x(0.5)} y={y(0.5) + 12} textAnchor="middle" fontSize={10} fill="currentColor">
            max (all or nothing)
          </text>
        </>
      )}
      <text x={L + iw / 2} y={H - 3} textAnchor="middle" fontSize={10} fill="currentColor">
        average {actLabel}
      </text>
      <text transform={`translate(10 ${T + ih / 2}) rotate(-90)`} textAnchor="middle" fontSize={10} fill="currentColor">
        {metric.label}
      </text>
      {[...rows]
        .sort((a, b) => b.stats.combos - a.stats.combos)
        .map((r) => {
          const on = JSON.stringify(r.sel) === selKey;
          return (
            <circle
              key={r.key}
              cx={x(r.stats.mu[actIdx])}
              cy={y(val(r))}
              r={3 + 7 * Math.sqrt(r.stats.combos / maxc)}
              fill={color}
              fillOpacity={0.7}
              stroke={on ? "var(--color-foreground, white)" : "rgb(0 0 0 / 0.5)"}
              strokeWidth={on ? 2 : 1}
              className="cursor-pointer"
              onClick={() => onPick(r)}
            >
              <title>{`${r.label} · ${pct(r.stats.mu[actIdx])}% · ${metric.label} ${pct(val(r))} · ${r.stats.combos.toFixed(1)} combos`}</title>
            </circle>
          );
        })}
      {rows
        .filter((r) => top.has(r.key))
        .map((r) => (
          <text key={r.key} x={x(r.stats.mu[actIdx]) + 8} y={y(val(r)) + 3} fontSize={10} className="fill-foreground" pointerEvents="none">
            {r.label}
          </text>
        ))}
    </svg>
  );
}

/* --------------------------------------------------------------- table */

type SortKey = string;

function Table({ rows, data, actIdx, hasCards, selKey, onPick }: { rows: Row[]; data: SpreadData; actIdx: number; hasCards: boolean; selKey: string; onPick: (r: Row) => void }) {
  const [sort, setSort] = useLocal<{ key: SortKey; desc: boolean }>(KEYS.sort, { key: "mu", desc: true }, (v) => {
    const s = v as { key?: unknown; desc?: unknown } | null;
    return s && typeof s.key === "string" ? { key: s.key, desc: !!s.desc } : { key: "mu", desc: true };
  });
  const cols: { key: SortKey; label: string; val: (r: Row) => number | string; fmt?: (v: number) => string }[] = [
    { key: "name", label: "", val: (r) => r.label },
    { key: "combos", label: "Combos", val: (r) => r.stats.combos, fmt: (v) => v.toFixed(1) },
    { key: "mu", label: `μ ${data.actions[actIdx].label}`, val: (r) => r.stats.mu[actIdx] },
    { key: "sd", label: "σ", val: (r) => r.stats.sd[actIdx] },
    ...(hasCards ? [{ key: "sdT", label: "σ cards", val: (r: Row) => r.stats.sdT[actIdx] }] : []),
    { key: "sdC", label: "σ combos", val: (r) => r.stats.sdC[actIdx] },
    ...(hasCards ? [{ key: "used", label: "% cards", val: (r: Row) => r.stats.used[actIdx] }] : []),
    { key: "mix", label: "Mix", val: (r) => r.stats.mix },
    ...data.actions.map((x, i) => ({ key: `a:${x.label}`, label: x.label, val: (r: Row) => r.stats.mu[i] })).filter((_, i) => i !== actIdx),
  ];
  const col = cols.find((c) => c.key === sort.key) ?? cols[2];
  const sorted = [...rows].sort((a, b) => {
    const va = col.val(a);
    const vb = col.val(b);
    const d = typeof va === "string" ? (col.key === "name" && GRID_HANDS.includes(va) ? GRID_HANDS.indexOf(va) - GRID_HANDS.indexOf(vb as string) : va.localeCompare(vb as string)) : va - (vb as number);
    return sort.desc ? -d : d;
  });
  return (
    <div className="max-h-[340px] overflow-auto">
      <table className="w-full text-[11px] tabular-nums">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>
            {cols.map((c) => (
              <th
                key={c.key}
                className={cx("cursor-pointer whitespace-nowrap px-1.5 py-1 font-medium hover:text-foreground", c.key === "name" ? "text-left" : "text-right")}
                onClick={() => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : c.key !== "name" })}
              >
                {c.label}
                {sort.key === c.key ? (sort.desc ? " ↓" : " ↑") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.key} onClick={() => onPick(r)} className={cx("cursor-pointer border-t border-line hover:bg-inset", JSON.stringify(r.sel) === selKey && "bg-accent/15")}>
              {cols.map((c) => {
                const v = c.val(r);
                return (
                  <td key={c.key} className={cx("px-1.5 py-0.5", c.key === "name" ? "font-semibold" : "text-right")}>
                    {typeof v === "string" ? v : c.fmt ? c.fmt(v) : pct(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------------------------------------- similarity */

/** Card × card: how alike the range (or the subject) plays on them, clusters, the closest cards to one. */
function Similarity({
  data,
  obs,
  label,
  file,
  splitId,
  street,
  current,
}: {
  data: SpreadData;
  obs: Obs[];
  label: string;
  file: string;
  splitId: string;
  street: string;
  current: string | null;
}) {
  const [k, setK] = useState(4);
  const [focus, setFocus] = useState<number | null>(null);
  const [runoutGroups, setRunoutGroups] = useLocal<RunoutGroup[]>(runoutGroupsKey(file, splitId), [], asRunoutGroups);
  const [done, setDone] = useState(false);
  const dist = useMemo(() => cardDistances(data, obs), [data, obs]);
  const { clusters, order } = useMemo(() => clusterCards(dist, k), [dist, k]);
  const T = data.cards.length;
  const clusterOf = new Map<number, number>();
  clusters.forEach((c, i) => c.forEach((t) => clusterOf.set(t, i)));
  const cur = current ? data.cards.indexOf(current) : -1;
  const f = focus ?? (cur >= 0 ? cur : null);
  const near = f == null ? [] : order.filter((t) => t !== f && Number.isFinite(dist[f][t])).sort((a, b) => dist[f][a] - dist[f][b]);
  const sim = (d: number) => (Number.isFinite(d) ? 1 - d : NaN);
  // Colours from the least alike pair (red) to the most alike (green): the cards are often all close.
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < T; i++)
    for (let j = i + 1; j < T; j++)
      if (Number.isFinite(dist[i][j])) {
        lo = Math.min(lo, 1 - dist[i][j]);
        hi = Math.max(hi, 1 - dist[i][j]);
      }
  const span = Math.max(0.02, hi - lo);
  const heat = (s: number) => {
    if (!Number.isFinite(s)) return "transparent";
    const x = Math.max(0, Math.min(1, (s - lo) / span));
    return `hsl(${Math.round(x * 125)} 62% ${46 - x * 10}%)`;
  };
  // Mean similarity within each cluster.
  const within = clusters.map((c) => {
    let s = 0;
    let n = 0;
    for (const i of c) for (const j of c) if (i < j && Number.isFinite(dist[i][j])) (s += 1 - dist[i][j]), n++;
    return n ? s / n : 1;
  });
  const apply = () => {
    const made: RunoutGroup[] = clusters.map((c, i) => ({
      id: crypto.randomUUID(),
      name: `Cluster ${i + 1}`,
      color: CATEGORY_COLORS[i % CATEGORY_COLORS.length],
      cards: c.map((t) => data.cards[t]),
      study: null,
    }));
    setRunoutGroups(made);
    setDone(true);
  };
  const cell = Math.max(5, Math.min(7, Math.floor(330 / T)));
  return (
    <div className="space-y-3 text-xs">
      <p className="text-[11px] text-muted" title="For each combo in range on both cards: half the gap between its two strategies; averaged with the combo's weight. 100% = played the same.">
        How alike <b className="text-foreground">{label}</b> plays on two {street}s, combo by combo ⓘ
      </p>
      <div className="flex gap-1">
        <div className="relative" style={{ width: cell * T, height: cell * T }}>
          {order.map((i, r) =>
            order.map((j, c) => (
              <span
                key={`${i}-${j}`}
                onClick={() => setFocus(i === f ? null : i)}
                title={`${data.cards[i]} – ${data.cards[j]}: ${Number.isFinite(dist[i][j]) ? pct(1 - dist[i][j]) + "%" : "–"}`}
                className="absolute cursor-pointer"
                style={{ left: c * cell, top: r * cell, width: cell, height: cell, backgroundColor: i === j ? "var(--color-line, #444)" : heat(sim(dist[i][j])), outline: i === f || j === f ? "1px solid rgb(255 255 255 / 0.25)" : undefined }}
              />
            )),
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 text-[10px] text-muted">
        {pct(lo)}%
        <span className="h-1.5 w-24 rounded-full" style={{ background: `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1].map((x) => heat(lo + x * span)).join(",")})` }} />
        {pct(lo + span)}% · same order as the clusters
      </div>

      <div>
        <p className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-muted">
          Clusters
          <Seg>
            {[2, 3, 4, 5, 6, 8].map((n) => (
              <SegButton key={n} on={n === k} onClick={() => setK(n)}>
                {n}
              </SegButton>
            ))}
          </Seg>
          <button
            type="button"
            onClick={apply}
            title={`Replace the runout groups of these ${street}s (Turns / Groups reports) with these clusters${runoutGroups.length ? ` — ${runoutGroups.length} groups there now` : ""}`}
            className="ml-auto rounded-md border border-line px-1.5 py-0.5 font-normal hover:border-accent hover:text-foreground"
          >
            {done ? "✓ Groups" : "→ Groups"}
          </button>
        </p>
        <div className="space-y-1">
          {clusters.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-0.5">
              <span className="mr-1 w-14 shrink-0 text-[10px] text-muted" style={{ color: CATEGORY_COLORS[i % CATEGORY_COLORS.length] }}>
                ■ {pct(within[i])}%
              </span>
              {[...c]
                .sort((a, b) => byCardOrder(data.cards[a], data.cards[b]))
                .map((t) => (
                  <button key={t} type="button" onClick={() => setFocus(t)} className={cx("rounded-sm", t === f && "outline outline-1 outline-accent")}>
                    <Card card={data.cards[t]} />
                  </button>
                ))}
            </div>
          ))}
        </div>
      </div>

      {f != null && (
        <div>
          <p className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-muted">
            Closest to <Card card={data.cards[f]} />
          </p>
          <div className="grid grid-cols-4 gap-0.5">
            {near.slice(0, 16).map((t) => (
              <button key={t} type="button" onClick={() => setFocus(t)} className="flex items-center justify-between rounded-sm bg-inset px-1 py-0.5 tabular-nums">
                <Card card={data.cards[t]} />
                <span style={{ color: CATEGORY_COLORS[(clusterOf.get(t) ?? 0) % CATEGORY_COLORS.length] }}>{pct(1 - dist[f][t])}%</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
