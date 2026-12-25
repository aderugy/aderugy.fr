import { useCallback, useEffect, useMemo, useState } from "react";
import { kb } from "@/components/poker/format";
import { BoardCards } from "@/components/poker/trainer/Cards";
import { RANKS, SUIT_COLORS, SUIT_SYMBOLS, SUITS } from "@/lib/solver/cards";
import { desktopApp } from "@/lib/solver/desktopApp";
import { encodeTree, exportTree } from "@/lib/trainer/savedTree";
import { api, type TreeRow } from "../api";
import { baseName, boardOf, cleanCards, expand, type Group, turnsOf } from "../pioTrainer";
import { errText } from "./pio/common";
import { cx } from "./pioShared";
import { SOURCE } from "./TrainerDrill";

/** A group on its way to the phone: the save being read (`at` of `total`, `done` 0–1 of it), or how it went. */
export type Sending = { group: string; file: string; at: number; total: number; done: number } | { group: string; text: string; failed: boolean };

/** Same save, same turns: nothing to send again. Empty when the save's date is unknown. */
const stampOf = (modified: number | undefined, turns: string[]) => (modified ? `1 ${modified} ${turns.join("")}` : "");

/** Reads the group's saves, flop and chosen turns, and sends them to the account. */
export async function sendGroup(g: Group, signal: AbortSignal, onStep: (s: Sending) => void): Promise<string> {
  // Signed out: said now, not once a save is read.
  if (!(await api.account()).signedIn) throw new Error("Sign in to aderugy.fr (Settings) to train on your phone");
  const { files, missing } = await expand(g.members, desktopApp.files);
  if (!files.length) throw new Error("No save in this group");
  const rows = await api.trees(g.id);
  const skipped: string[] = [];
  let sent = 0;
  let bytes = 0;
  for (const [i, file] of files.entries()) {
    signal.throwIfAborted();
    const step = (done: number) => onStep({ group: g.id, file, at: i + 1, total: files.length, done });
    step(0);
    try {
      const { modified, board } = await SOURCE.tree(file);
      const turns = turnsOf(g, file, board);
      const stamp = stampOf(modified, turns);
      const there = rows.find((r) => r.file === file);
      if (there && stamp && there.stamp === stamp) {
        bytes += there.bytes;
        continue;
      }
      const tree = await exportTree(SOURCE, file, { turns, signal, onProgress: step });
      const data = await encodeTree(tree);
      signal.throwIfAborted();
      const row = await api.saveTree(g.id, { name: g.name, file, board: board.join(" "), turns: tree.header.turns.join(" "), stamp, data });
      bytes += row.bytes;
      sent++;
    } catch (e) {
      if (signal.aborted) throw e;
      // Off or busy, the solver fails for every save, and so does the account.
      const code = (e as { code?: string }).code;
      if (code && !["not_found", "not_cfr", "forbidden_path", "solver_error", "too_large"].includes(code)) throw e;
      skipped.push(`${baseName(file)} (${errText(e)})`);
    }
  }
  if (skipped.length === files.length) throw new Error(`No save could be read: ${skipped[0]}`);
  // Saves taken out of the group. Not when a folder can't be read: they may be in it.
  if (!missing.length) for (const r of rows) if (!files.includes(r.file)) await api.deleteTree(g.id, r.id);
  if (rows.some((r) => r.group_name !== g.name)) await api.renameTrees(g.id, g.name);
  const same = files.length - skipped.length - sent;
  return [
    `${sent} sent${same ? `, ${same} already there` : ""}: aderugy.fr/poker/trainers`,
    kb(bytes),
    ...(skipped.length ? [`skipped ${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? "…" : ""}`] : []),
    ...(missing.length ? [`folder not found: ${missing.join(", ")}`] : []),
  ].join(" · ");
}

/** Which turns go to the phone, for the whole group or board by board, and what is there already. */
export function PhonePanel({
  active,
  group,
  sending,
  onChange,
  onSend,
  onStop,
}: {
  active: boolean;
  group: Group;
  sending: Sending | null;
  onChange: (g: Group) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [rows, setRows] = useState<TreeRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** The board whose turns are picked; null: every board without its own. */
  const [picked, setPicked] = useState<string | null>(null);
  const reading = sending && "file" in sending ? sending : null;
  const mine = reading?.group === group.id ? reading : null;
  const { members } = group;

  useEffect(() => {
    if (!active) return;
    let stop = false;
    expand(members, desktopApp.files)
      .then((r) => !stop && (setFiles(r.files.sort((a, b) => a.localeCompare(b))), setError(r.missing.length ? `Folder not found: ${r.missing.join(", ")}` : null)))
      .catch((e) => !stop && (setFiles([]), setError(errText(e))));
    return () => {
      stop = true;
    };
  }, [active, members]);

  // Read again after each board sent.
  const at = mine?.at ?? 0;
  useEffect(() => {
    if (!active) return;
    let stop = false;
    api
      .trees(group.id)
      .then((r) => !stop && setRows(r))
      // Signed out: said when sending.
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [active, group.id, at]);

  const file = picked !== null && files?.includes(picked) ? picked : null;
  const turns = file === null ? group.turns : turnsOf(group, file);
  const board = useMemo(() => (file === null ? [] : boardOf(file)), [file]);
  const set = useCallback(
    (cards: string[]) => {
      const clean = cleanCards(cards);
      onChange(file === null ? { ...group, turns: clean } : { ...group, ownTurns: { ...group.ownTurns, [file]: clean } });
    },
    [file, group, onChange],
  );
  const reset = () => {
    const { [file!]: _, ...ownTurns } = group.ownTurns;
    onChange({ ...group, ownTurns });
  };
  const total = rows.reduce((a, r) => a + r.bytes, 0);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,34rem)]">
      <section className="flex min-h-0 flex-col border-r border-line">
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3 text-xs font-medium">
          Boards
          <span className="font-normal tabular-nums text-muted" title="On your phone now">
            {rows.length > 0 && `${rows.length} on the phone · ${kb(total)}`}
          </span>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
          <li>
            <Row current={file === null} onClick={() => setPicked(null)} label={<span className="font-medium">All boards</span>} turns={group.turns} />
          </li>
          {files === null && <li className="px-2 py-1 text-xs text-muted">Loading…</li>}
          {files?.map((f) => {
            const row = rows.find((r) => r.file === f);
            const b = boardOf(f);
            const want = turnsOf(group, f);
            const now = mine?.file === f;
            return (
              <li key={f}>
                <Row
                  current={file === f}
                  onClick={() => setPicked(f)}
                  title={f}
                  label={b.length ? <BoardCards cards={b} size="xs" /> : <span className="truncate">{baseName(f)}</span>}
                  turns={want}
                  own={!!group.ownTurns[f]}
                  state={
                    now ? (
                      <span className="text-accent">{Math.round(mine.done * 100)}%</span>
                    ) : row ? (
                      <span title={cleanCards(row.turns.split(" ")).join() === want.join() ? "On your phone" : "On your phone with other turns"}>
                        {kb(row.bytes)} {cleanCards(row.turns.split(" ")).join() === want.join() ? "✓" : "≠"}
                      </span>
                    ) : null
                  }
                />
              </li>
            );
          })}
        </ul>
        {error && <p className="border-t border-line px-3 py-2 text-xs text-red-500">{error}</p>}
      </section>
      <section className="flex min-h-0 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-xs font-medium">
          Turns
          {file !== null && (board.length ? <BoardCards cards={board} size="xs" /> : <span className="truncate font-normal text-muted">{baseName(file)}</span>)}
          <span className="font-normal tabular-nums text-muted">{turns.length || "flop only"}</span>
          <span className="ml-auto flex gap-1.5 font-normal">
            {file !== null && group.ownTurns[file] && (
              <Small onClick={reset} title="Forget this board's own turns">
                Same as all
              </Small>
            )}
            <Small onClick={() => set(turns.length ? [] : RANKS.flatMap((r) => SUITS.map((s) => r + s)).filter((c) => !board.includes(c)))}>{turns.length ? "None" : "All"}</Small>
          </span>
        </div>
        <div className="space-y-3 overflow-y-auto p-3">
          <TurnGrid value={turns} dead={board} onChange={set} />
          {mine ? (
            <button type="button" onClick={onStop} title="Stop: the boards already sent stay" className="w-full rounded-lg border border-line py-2 text-sm tabular-nums hover:border-red-500 hover:text-red-500">
              Board {mine.at} / {mine.total} · {Math.round(mine.done * 100)}% ×
            </button>
          ) : (
            <button
              type="button"
              disabled={!files?.length || !!reading}
              onClick={onSend}
              title="Reads the flop and these turns in PioSOLVER, for aderugy.fr/poker/trainers. Boards already there with the same turns are not sent again."
              className="w-full rounded-lg bg-accent py-2 text-sm font-medium text-white disabled:opacity-40"
            >
              {files?.length ? `Send ${files.length} board${files.length > 1 ? "s" : ""}` : "Send"}
            </button>
          )}
          {sending && "text" in sending && sending.group === group.id && <p className={cx("text-xs", sending.failed ? "text-red-500" : "text-muted")}>{sending.text}</p>}
        </div>
      </section>
    </div>
  );
}

function Small({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className="rounded-md border border-line px-2 py-0.5 text-muted hover:border-accent hover:text-foreground">
      {children}
    </button>
  );
}

function Row({
  current,
  onClick,
  title,
  label,
  turns,
  own = false,
  state,
}: {
  current: boolean;
  onClick: () => void;
  title?: string;
  label: React.ReactNode;
  turns: string[];
  own?: boolean;
  state?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current}
      title={title}
      className={cx("flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm", current ? "bg-accent/15" : "hover:bg-inset")}
    >
      <span className="flex w-28 shrink-0 items-center">{label}</span>
      <span className={cx("flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted", !own && title && "opacity-60")} title={own ? "Its own turns" : undefined}>
        {turns.length === 0 ? "flop only" : turns.length <= 10 ? <BoardCards cards={turns} size="xs" /> : `${turns.length} turns`}
        {own && <span className="text-accent">●</span>}
      </span>
      <span className="shrink-0 text-xs tabular-nums text-muted">{state}</span>
    </button>
  );
}

/** The deck, a suit per row; a rank's header takes or leaves its four cards. */
function TurnGrid({ value, dead, onChange }: { value: string[]; dead: string[]; onChange: (cards: string[]) => void }) {
  const flip = (cards: string[]) => {
    const live = cards.filter((c) => !dead.includes(c));
    onChange(live.every((c) => value.includes(c)) ? value.filter((c) => !live.includes(c)) : [...value, ...live]);
  };
  return (
    <div className="grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
      {RANKS.map((r) => (
        <button key={r} type="button" onClick={() => flip(SUITS.map((s) => r + s))} title={`Every ${r}`} className="py-0.5 text-center text-xs text-muted hover:text-foreground">
          {r}
        </button>
      ))}
      {SUITS.flatMap((s) =>
        RANKS.map((r) => {
          const c = r + s;
          const on = value.includes(c);
          const off = dead.includes(c);
          return (
            <button
              key={c}
              type="button"
              disabled={off}
              aria-pressed={on}
              aria-label={c}
              title={off ? "On the board" : undefined}
              onClick={() => flip([c])}
              className={cx("rounded border bg-white py-1.5 text-center text-xs font-semibold", on ? "border-accent ring-2 ring-accent" : off ? "border-line opacity-15" : "border-line opacity-60 hover:opacity-100")}
              style={{ color: SUIT_COLORS[s] }}
            >
              {r}
              {SUIT_SYMBOLS[s]}
            </button>
          );
        }),
      )}
    </div>
  );
}
