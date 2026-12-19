import { useCallback, useEffect, useRef, useState } from "react";
import { RANKS, type Suit, SUIT_COLORS, SUITS } from "@/lib/solver/cards";
import { fmtBb } from "@/lib/solver/gameState";
import { type PioAction, pioActions, type PioNode, streetStartId, toStrategyActions } from "@/lib/solver/pio";
import { Card, cx } from "../pioShared";
import { bb, type Ctx, LockIcon, lockNote, type NodeData, type Step } from "./common";
import { wantReport } from "./runouts";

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

export function TreeBar({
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
                    wantReport(c.data.node.id);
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
