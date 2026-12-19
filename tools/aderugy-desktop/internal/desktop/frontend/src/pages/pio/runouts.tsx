import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RunoutReportCompact, RunoutReportView } from "@/components/poker/RunoutReport";
import { RANKS, SUITS } from "@/lib/solver/cards";
import { isCardToken } from "@/lib/solver/pio";
import { asRunoutGroups, keepReport, keptReport, type RunoutGroup, runoutReport, type RunoutReport } from "@/lib/solver/runouts";
import { desktopApp } from "@/lib/solver/desktopApp";
import { load, store } from "../../api";
import { Card, cx, useLocal } from "../pioShared";
import { type Ctx, errText, lastCardAt, type NodeData, type Seats, STORE } from "./common";

type Runouts = { report: RunoutReport | null; busy: boolean; error: string | null; unsolved: number; load: (resolve: boolean) => void };

type RunoutState = { report: RunoutReport | null; busy: boolean; error: string | null };

/**
 * Runout reports by key, shared by every view of the page (the Turns tab, the
 * deal, the Groups window): one load, one on-the-fly solve, the same state
 * everywhere. Emptied when a save is opened.
 */
export const runoutStore = {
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
export function useRunouts(ctx: Ctx, splitId: string, after: string, enabled: boolean): Runouts {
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

export function RunoutsPanel({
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
export function GroupsWindow({ ctx, id, data }: { ctx: Ctx; id: string; data: NodeData | undefined }) {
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

export const wantReport = (id: string) => {
  reportWanted = id;
};

/**
 * A turn or river to deal: the deck, to pick the card. The report on every
 * card (Pio's aggregated report) is one click away, loaded only then.
 */
export function CardDeal({ ctx, data }: { ctx: Ctx; data: NodeData }) {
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
