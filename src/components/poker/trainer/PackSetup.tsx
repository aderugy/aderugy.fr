"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { kb } from "@/components/poker/format";
import { BoardCards } from "@/components/poker/trainer/Cards";
import { PackDrill } from "@/components/poker/trainer/PackDrill";
import { Segmented } from "@/components/poker/ui";
import { baseName, type HeroSide, seatsOf } from "@/lib/trainer/pioHand";
import type { SavedTree } from "@/lib/trainer/savedTree";
import type { Pack, TreeMeta } from "@/lib/trainer/types";

/** Trees kept decoded: a few MB each. */
const DECODED = 6;

type Options = { hero: HeroSide; off: string[] };

const optionsKey = (id: string) => `trainer-pack-options:${id}`;

function readOptions(id: string): Options {
  try {
    const o = JSON.parse(localStorage.getItem(optionsKey(id)) ?? "null") as Partial<Options> | null;
    return { hero: o?.hero === "OOP" || o?.hero === "IP" ? o.hero : "both", off: Array.isArray(o?.off) ? o.off : [] };
  } catch {
    return { hero: "both", off: [] };
  }
}

/** The boards of a pack and who to play, then the drill. `load` is asked for a board when it is first dealt. */
export function PackSetup({ pack, load, onEnd }: { pack: Pack; load: (t: TreeMeta) => Promise<SavedTree>; onEnd: () => void }) {
  // Read once on this device: the server has none.
  const [options, setOptions] = useState<Options | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    void Promise.resolve().then(() => setOptions(readOptions(pack.id)));
  }, [pack.id]);
  const seats = useMemo(() => {
    const all = pack.trees.map((t) => seatsOf(t.file));
    const [first] = all;
    return first?.known && all.every((s) => s.known && s.seats.OOP === first.seats.OOP && s.seats.IP === first.seats.IP) ? first.seats : null;
  }, [pack.trees]);
  const decoded = useRef(new Map<string, Promise<SavedTree>>());
  const loadRef = useRef(load);
  const [read] = useState(() => (t: TreeMeta) => {
    const known = decoded.current.get(t.id);
    const p = known ?? loadRef.current(t);
    decoded.current.delete(t.id);
    decoded.current.set(t.id, p);
    // Tried again next time.
    if (!known) p.catch(() => decoded.current.get(t.id) === p && decoded.current.delete(t.id));
    const [oldest] = decoded.current.keys();
    if (decoded.current.size > DECODED) decoded.current.delete(oldest);
    return p;
  });

  if (!options) return null;
  const change = (o: Options) => {
    setOptions(o);
    try {
      localStorage.setItem(optionsKey(pack.id), JSON.stringify(o));
    } catch {
      /* storage off: this session only */
    }
  };
  const on = pack.trees.filter((t) => !options.off.includes(t.file));
  if (playing) return <PackDrill id={pack.id} name={pack.name} trees={on} hero={options.hero} load={read} onEnd={() => setPlaying(false)} />;

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-3 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
      <div className="flex shrink-0 items-center gap-3">
        <button type="button" onClick={onEnd} aria-label="Back to the trainers" className="-ml-1 px-1 py-1 text-muted hover:text-foreground">
          ←
        </button>
        <h1 className="min-w-0 flex-1 truncate font-semibold">{pack.name}</h1>
        <Segmented
          size="sm"
          value={options.hero}
          onChange={(hero) => change({ ...options, hero })}
          options={[
            { id: "both", label: "Both" },
            { id: "OOP", label: seats?.OOP ?? "OOP" },
            { id: "IP", label: seats?.IP ?? "IP" },
          ]}
        />
      </div>
      <div className="flex shrink-0 items-center justify-between text-xs text-muted">
        <span>
          {on.length} / {pack.trees.length} boards · {kb(on.reduce((a, t) => a + t.bytes, 0))}
        </span>
        <button type="button" onClick={() => change({ ...options, off: on.length ? pack.trees.map((t) => t.file) : [] })} className="px-1 py-1 hover:text-foreground">
          {on.length ? "None" : "All"}
        </button>
      </div>
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
        {pack.trees.map((t) => {
          const played = !options.off.includes(t.file);
          return (
            <li key={t.id}>
              <button
                type="button"
                aria-pressed={played}
                onClick={() => change({ ...options, off: played ? [...options.off, t.file] : options.off.filter((f) => f !== t.file) })}
                className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left ${played ? "border-accent" : "border-line opacity-50"}`}
              >
                <span className="shrink-0">
                  {t.board ? <BoardCards cards={t.board.split(" ")} size="xs" /> : <span className="text-sm">{baseName(t.file)}</span>}
                </span>
                <span className="flex min-w-0 flex-1 flex-wrap gap-0.5" title="Turns">
                  <Turns cards={t.turns ? t.turns.split(" ") : []} />
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted">{kb(t.bytes)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" disabled={!on.length} onClick={() => setPlaying(true)} className="w-full shrink-0 rounded-lg bg-accent py-3 text-sm font-medium text-white disabled:opacity-40">
        ▶ Train
      </button>
    </div>
  );
}

/** The turns a board was sent with, or how many when they are too many to read. */
function Turns({ cards }: { cards: string[] }) {
  if (cards.length > 0 && cards.length <= 10) return <BoardCards cards={cards} size="xs" />;
  return <span className="text-xs text-muted">{cards.length ? `${cards.length} turns` : "Flop only"}</span>;
}
