import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CardPicker } from "@/components/poker/CardPicker";
import { SUIT_CLASS } from "@/lib/hud/cards";
import { api, load, store } from "../api";
import {
  fromPt4Card,
  offset,
  orderCards,
  parseHoleCards,
  pt4Card,
  tagColor,
  wallTime,
  type FoundHand,
  type HandTag,
  type NotedHand,
} from "../handNotes";

const KEY = "aderugy-desktop.hands";
const WINDOW_KEY = "aderugy-desktop.hands.window";
const WINDOWS = [1, 6, 24];

/**
 * Hands: while playing, note a hand by its exact cards (type AhKd + Enter,
 * or click two cards); after the session, each noted hand lists the PT4
 * hands with those cards around the time it was noted, nearest first, and
 * the one picked gets PT4's own tags. Noted hands stay in this window only.
 */
export function HandsPage({ active, onReplay }: { active: boolean; onReplay: (hands: string[]) => void }) {
  const [noted, setNoted] = useState<NotedHand[]>(() => load<NotedHand[]>(KEY, []));
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [tags, setTags] = useState<HandTag[] | null>(null);
  const [tagsError, setTagsError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const save = (next: NotedHand[]) => {
    setNoted(next);
    store(KEY, next);
  };
  const update = (id: string, patch: Partial<NotedHand>) => {
    setNoted((cur) => {
      const next = cur.map((h) => (h.id === id ? { ...h, ...patch } : h));
      store(KEY, next);
      return next;
    });
  };

  useEffect(() => {
    if (active) input.current?.focus();
  }, [active]);

  useEffect(() => {
    if (!active || tags) return;
    api
      .handTags()
      .then((r) => {
        setTags(r.tags);
        setTagsError(null);
      })
      .catch((e) => setTagsError(String(e.message ?? e)));
  }, [active, tags]);

  const typed = parseHoleCards(text);
  const cards: [string, string] | null =
    typed ?? (picked.length === 2 ? orderCards(fixCase(picked[0]), fixCase(picked[1])) : null);

  const add = () => {
    if (!cards) return;
    const h: NotedHand = { id: crypto.randomUUID(), cards, at: wallTime(new Date()), note: note.trim() };
    save([h, ...noted]);
    setText("");
    setNote("");
    setPicked([]);
    input.current?.focus();
  };

  const remove = (id: string) => {
    save(noted.filter((h) => h.id !== id));
    if (selected === id) setSelected(null);
  };

  const current = noted.find((h) => h.id === selected) ?? null;
  const reviewed = noted.filter((h) => h.hand).length;

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-[22rem] shrink-0 flex-col gap-3 overflow-y-auto border-r border-line bg-surface p-3.5">
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <span className="text-[11px] uppercase tracking-wide text-muted">Note a hand</span>
          <div className="flex gap-1.5">
            <input
              ref={input}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setPicked([]);
              }}
              placeholder="AhKd"
              aria-label="Hole cards"
              spellCheck={false}
              autoComplete="off"
              className={[
                "w-24 rounded-md border bg-background px-2 py-1 font-mono text-sm outline-none",
                text && !typed ? "border-red-500/60" : "border-line focus:border-accent",
              ].join(" ")}
            />
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="a word (optional)"
              aria-label="Note"
              className="min-w-0 flex-1 rounded-md border border-line bg-background px-2 py-1 text-sm outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={!cards}
              className="rounded-md bg-accent px-3 text-xs font-semibold text-white disabled:opacity-40"
            >
              Note
            </button>
          </div>
          <p className="h-4 text-[11px] text-muted">
            {cards ? (
              <>
                Will note <Cards cards={cards} /> at the current time
              </>
            ) : (
              "Type the cards and press Enter, or click two cards"
            )}
          </p>
        </form>

        <details className="group">
          <summary className="cursor-pointer text-[11px] uppercase tracking-wide text-muted">Pick the cards</summary>
          <div className="mt-2">
            <CardPicker
              count={2}
              selected={picked}
              dead={new Set()}
              onChange={(c) => {
                setPicked(c);
                setText("");
              }}
            />
          </div>
        </details>

        <div className="flex items-baseline justify-between border-t border-line pt-3">
          <span className="text-[11px] uppercase tracking-wide text-muted">
            Noted · {noted.length}
            {reviewed > 0 && ` · ${reviewed} found`}
          </span>
          {reviewed > 0 && (
            <button
              type="button"
              onClick={() => onReplay(noted.flatMap((h) => (h.hand ? [String(h.hand)] : [])))}
              className="ml-auto mr-3 text-[11px] text-accent hover:underline"
              title="Open the hands found in PT4 as a list in the Replayer"
            >
              ▶ Replay
            </button>
          )}
          {reviewed > 0 && (
            <button
              type="button"
              onClick={() => {
                save(noted.filter((h) => !h.hand));
                if (current?.hand) setSelected(null);
              }}
              className="text-[11px] text-muted hover:text-foreground"
              title="Remove the noted hands already found in PT4 (their tags stay in PT4)"
            >
              Clear found
            </button>
          )}
        </div>
        <ul className="-mx-1.5 flex flex-col">
          {noted.map((h) => (
            <li key={h.id}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setSelected(h.id)}
                onKeyDown={(e) => e.key === "Enter" && setSelected(h.id)}
                className={[
                  "group flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm",
                  h.id === selected ? "bg-accent/10" : "hover:bg-inset",
                ].join(" ")}
              >
                <span className="w-10 text-xs tabular-nums text-muted">{h.at.slice(11, 16)}</span>
                <Cards cards={h.cards} />
                <span className="min-w-0 flex-1 truncate text-xs text-muted">{h.note}</span>
                {h.hand && <span className="text-xs text-accent" title="Found in PT4">✓</span>}
                <button
                  type="button"
                  aria-label="Remove"
                  title="Remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(h.id);
                  }}
                  className="invisible text-xs text-muted hover:text-foreground group-hover:visible"
                >
                  ✕
                </button>
              </div>
            </li>
          ))}
          {noted.length === 0 && <li className="px-1.5 text-xs text-muted">No hand noted yet.</li>}
        </ul>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
        {current ? (
          <Review
            key={current.id}
            noted={current}
            tags={tags}
            tagsError={tagsError}
            onPick={(hand) => update(current.id, { hand })}
            onNote={(n) => update(current.id, { note: n })}
            onReplay={(id) => onReplay([String(id)])}
          />
        ) : (
          <p className="pt-8 text-center text-sm text-muted">
            {noted.length
              ? "Pick a noted hand to find it in PokerTracker and tag it."
              : "Note hands while you play; find and tag them here after the session, once PokerTracker has imported them."}
          </p>
        )}
      </main>
    </div>
  );
}

/** CardPicker gives "Ah"-style cards already; keep the rank upper, suit lower. */
function fixCase(c: string): string {
  return c[0].toUpperCase() + c[1].toLowerCase();
}

function Cards({ cards }: { cards: readonly string[] }) {
  return (
    <span className="font-mono text-sm font-bold">
      {cards.map((c) => (
        <span key={c} className={SUIT_CLASS[c[1] as keyof typeof SUIT_CLASS]}>
          {c}
        </span>
      ))}
    </span>
  );
}

function Review({
  noted,
  tags,
  tagsError,
  onPick,
  onNote,
  onReplay,
}: {
  noted: NotedHand;
  tags: HandTag[] | null;
  tagsError: string | null;
  onPick: (hand: number | undefined) => void;
  onNote: (note: string) => void;
  onReplay: (hand: number) => void;
}) {
  const [hours, setHours] = useState<number>(() => load(WINDOW_KEY, 6));
  const [hands, setHands] = useState<FoundHand[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [tagError, setTagError] = useState<string | null>(null);

  const numbers = useMemo(() => noted.cards.map((c) => pt4Card(c) ?? 0) as [number, number], [noted.cards]);

  const find = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .findHands(numbers, noted.at, hours)
      .then((r) => {
        setHands(r.hands);
        // One hand only, and none picked yet: that's the one.
        if (!noted.hand && r.hands.length === 1) onPick(r.hands[0].id);
      })
      .catch((e) => setError(String(e.message ?? e)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numbers, noted.at, hours]);

  useEffect(find, [find]);

  const toggle = async (hand: FoundHand, tag: number) => {
    const on = !hand.tags.includes(tag);
    setBusy(`${hand.id}:${tag}`);
    setTagError(null);
    try {
      const r = await api.setHandTag(hand.id, tag, on);
      setHands((cur) => cur?.map((h) => (h.id === hand.id ? { ...h, tags: r.tags } : h)) ?? cur);
      if (!noted.hand) onPick(hand.id);
    } catch (e) {
      setTagError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  };

  const tagName = (id: number) => tags?.find((t) => t.id === id);

  return (
    <div className="flex max-w-4xl flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h1 className="text-[15px] font-semibold tracking-tight">
          <Cards cards={noted.cards} />
        </h1>
        <span className="text-xs tabular-nums text-muted">noted {noted.at.replace("T", " ").slice(0, 16)}</span>
        <input
          defaultValue={noted.note}
          onBlur={(e) => e.target.value !== noted.note && onNote(e.target.value.trim())}
          placeholder="note"
          aria-label="Note"
          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-sm hover:border-line focus:border-accent focus:outline-none"
        />
        <div role="group" aria-label="Search window" className="flex gap-0.5 rounded-[7px] bg-inset p-0.5">
          {WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={w === hours}
              onClick={() => {
                setHours(w);
                store(WINDOW_KEY, w);
              }}
              className={[
                "h-6 rounded-[5px] px-2 text-xs",
                w === hours ? "bg-surface font-semibold text-foreground shadow-sm" : "text-muted hover:text-foreground",
              ].join(" ")}
            >
              ±{w} h
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={find}
          className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-xs hover:bg-inset"
        >
          {loading ? "Searching…" : "Search again"}
        </button>
      </div>

      {error && <Alert>{error}</Alert>}
      {tagsError && <Alert>Tags: {tagsError}</Alert>}
      {tagError && <Alert>{tagError}</Alert>}

      {hands && hands.length === 0 && (
        <p className="text-sm text-muted">
          No hand with these cards within ±{hours} h in PokerTracker. If the session was just played, let PT4 import
          it, then search again{hours < 24 && ", or widen the window"}.
        </p>
      )}

      {hands && hands.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {hands.map((h) => {
            const mine = noted.hand === h.id;
            const bb = h.bb > 0 ? h.won / h.bb : null;
            return (
              <li
                key={h.id}
                className={[
                  "rounded-lg border p-2.5",
                  mine ? "border-accent bg-accent/5" : "border-line bg-surface",
                ].join(" ")}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="w-16 text-xs tabular-nums text-muted" title={h.played.replace("T", " ")}>
                    {offset(noted.at, h.played)}
                  </span>
                  <span className="tabular-nums">{h.played.slice(11, 16)}</span>
                  <Cards cards={h.cards.map(fromPt4Card)} />
                  <span className="font-semibold">{h.limit}</span>
                  <span className="text-muted">{h.position}</span>
                  <span className="min-w-0 truncate text-muted" title={h.table}>
                    {h.table}
                  </span>
                  <span className="text-muted">{h.player}</span>
                  <span
                    className={[
                      "ml-auto tabular-nums font-semibold",
                      bb === null ? "" : bb > 0 ? "text-emerald-600" : bb < 0 ? "text-red-500" : "text-muted",
                    ].join(" ")}
                  >
                    {bb === null ? h.won.toFixed(2) : `${bb > 0 ? "+" : ""}${Number(bb.toFixed(1))} bb`}
                  </span>
                  <button
                    type="button"
                    onClick={() => onReplay(h.id)}
                    className="rounded-md border border-line px-2 py-0.5 text-xs hover:bg-inset"
                    title="Open in the Replayer"
                  >
                    ▶ Replay
                  </button>
                  {mine ? (
                    <button
                      type="button"
                      onClick={() => onPick(undefined)}
                      className="text-xs text-accent hover:underline"
                      title="Not this one"
                    >
                      This hand ✓
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPick(h.id)}
                      className="rounded-md border border-line px-2 py-0.5 text-xs hover:bg-inset"
                    >
                      This one
                    </button>
                  )}
                </div>
                {!mine && h.tags.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {h.tags.map((t) => (
                      <TagChip key={t} tag={tagName(t)} id={t} on />
                    ))}
                  </div>
                )}
                {mine && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {tags?.map((t) => (
                      <TagChip
                        key={t.id}
                        tag={t}
                        id={t.id}
                        on={h.tags.includes(t.id)}
                        busy={busy === `${h.id}:${t.id}`}
                        onClick={() => toggle(h, t.id)}
                      />
                    )) ?? <span className="text-xs text-muted">Loading PT4's tags…</span>}
                  </div>
                )}
                <div className="mt-1 font-mono text-[10px] text-muted">#{h.handNo}</div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function TagChip({
  tag,
  id,
  on,
  busy,
  onClick,
}: {
  tag: HandTag | undefined;
  id: number;
  on: boolean;
  busy?: boolean;
  onClick?: () => void;
}) {
  const color = tagColor(tag?.icon ?? "");
  return (
    <button
      type="button"
      disabled={!onClick || busy}
      aria-pressed={on}
      onClick={onClick}
      className={[
        "flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
        on ? "border-accent bg-accent/10 font-semibold" : "border-line text-muted hover:text-foreground",
        busy ? "opacity-50" : "",
        onClick ? "" : "cursor-default",
      ].join(" ")}
    >
      <span className="h-2 w-2 rounded-full" style={{ background: color }} />
      {tag?.name ?? `#${id}`}
    </button>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs">{children}</p>;
}
