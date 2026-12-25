import { useEffect, useRef, useState } from "react";
import { BoardCards } from "@/components/poker/trainer/Cards";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";
import { Segmented } from "@/components/poker/ui";
import { comboCards, comboToHand } from "@/lib/solver/cards";
import { STREET_LABELS } from "@/lib/solver/types";
import { streetLines } from "@/lib/trainer/labels";
import { GRADE_LABELS } from "@/lib/trainer/types";
import { load } from "../api";
import { baseName } from "../pioTrainer";
import { parseSpots, tagCounts, type TaggedSpot, toggleTag } from "../trainerTags";
import { cx, typing, useLocal } from "./pioShared";
import { loss, type OpenPio } from "./TrainerDrill";

const SPOTS_KEY = "aderugy-desktop.trainer.spots";

/** The tagged spots, and a way to change them from what is stored now (several tables write). */
export function useSpots(): [TaggedSpot[], (f: (cur: TaggedSpot[]) => TaggedSpot[]) => void] {
  const [spots, set] = useLocal<TaggedSpot[]>(SPOTS_KEY, [], parseSpots);
  return [
    spots,
    (f) => {
      const cur = parseSpots(load(SPOTS_KEY, []));
      const next = f(cur);
      if (next !== cur) set(next);
    },
  ];
}

const CHIP = "rounded-full border px-2 py-0.5 text-xs";

/** The tags of a decision: click one to put it on or off, type a new one (T). */
export function TagBar({ spot, active }: { spot: TaggedSpot; active: boolean }) {
  const [spots, change] = useSpots();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const mine = spots.find((s) => s.id === spot.id)?.tags ?? [];
  const toggle = (t: string) => change((cur) => toggleTag(cur, spot, t));

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== "t") return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {tagCounts(spots).map(({ tag }) => {
        const on = mine.includes(tag);
        return (
          <button
            key={tag}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(tag)}
            className={cx(CHIP, on ? "border-accent bg-accent/20 font-medium" : "border-line text-muted hover:text-foreground")}
          >
            {tag}
          </button>
        );
      })}
      <input
        ref={input}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            // Typing a tag already there keeps it.
            if (!mine.some((t) => t.toLowerCase() === text.trim().toLowerCase())) toggle(text);
          } else if (e.key !== "Escape") return;
          e.stopPropagation();
          setText("");
          e.currentTarget.blur();
        }}
        placeholder="+ Tag"
        title="Tag this spot (T, then Enter)"
        maxLength={30}
        className={cx(CHIP, "w-24 border-dashed border-line bg-transparent outline-none focus:border-accent")}
      />
    </div>
  );
}

export type HandChoice = "same" | "range";

/** Every tagged spot: filter by tag, open in Pio, or play them. */
export function SpotsView({ onOpenPio, onTrain }: { onOpenPio: OpenPio; onTrain: (spots: TaggedSpot[], hand: HandChoice) => void }) {
  const [spots, change] = useSpots();
  const [picked, setPicked] = useState<string[]>([]);
  const [hand, setHand] = useState<HandChoice>("same");
  const counts = tagCounts(spots);
  const on = picked.filter((t) => counts.some((c) => c.tag === t));
  const shown = on.length ? spots.filter((s) => on.some((t) => s.tags.includes(t))) : spots;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <h2 className="text-base font-semibold">Tagged spots</h2>
        <div className="flex min-w-0 flex-1 flex-wrap gap-1">
          {counts.map(({ tag, count }) => (
            <button
              key={tag}
              type="button"
              aria-pressed={on.includes(tag)}
              onClick={() => setPicked(on.includes(tag) ? on.filter((t) => t !== tag) : [...on, tag])}
              className={cx(CHIP, on.includes(tag) ? "border-accent bg-accent/20 font-medium" : "border-line text-muted hover:text-foreground")}
            >
              {tag} <span className="tabular-nums opacity-70">{count}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted" title="Play the hand that was tagged, or any hand of the range there">
          Hand
          <Segmented
            size="sm"
            value={hand}
            onChange={setHand}
            options={[
              { id: "same", label: "Same" },
              { id: "range", label: "Range" },
            ]}
          />
        </div>
        <button
          type="button"
          disabled={shown.length === 0}
          onClick={() => onTrain(shown, hand)}
          title="Play from these spots"
          className="rounded-md bg-accent px-5 py-1.5 text-sm font-medium text-white disabled:opacity-40"
        >
          ▶ Train {shown.length || ""}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {spots.length === 0 && <p className="p-4 text-sm text-muted">Tag a decision while you play (T): it is kept here.</p>}
        <ul>
          {shown.map((s) => (
            <li key={s.id} className="flex items-center gap-4 border-b border-line px-4 py-2 text-xs hover:bg-inset">
              <BoardCards cards={[...comboCards(s.combo)]} size="xs" />
              <span className="w-28 shrink-0">
                <BoardCards cards={s.state.board} size="xs" />
              </span>
              <span className="w-12 shrink-0 text-muted">{STREET_LABELS[s.state.street]}</span>
              <span className="min-w-0 flex-1 truncate" title={s.file}>
                {lineOf(s)}
                <span className="ml-2 text-muted">{baseName(s.file)}</span>
              </span>
              {s.grade && (
                <span className={cx("shrink-0 rounded px-1.5 py-0.5 font-semibold", GRADE_STYLES[s.grade])} title="Last answer">
                  {GRADE_LABELS[s.grade]}
                </span>
              )}
              <span className="w-14 shrink-0 text-right tabular-nums text-muted" title="bb lost by the last answer">
                {s.loss == null ? "" : `−${loss(s.loss)}`}
              </span>
              <span className="flex w-52 shrink-0 flex-wrap gap-1">
                {s.tags.map((t) => (
                  <button key={t} type="button" title="Remove this tag" onClick={() => change((cur) => toggleTag(cur, s, t))} className={cx(CHIP, "border-line hover:border-red-500 hover:text-red-500")}>
                    {t} ×
                  </button>
                ))}
              </span>
              <button
                type="button"
                onClick={() => onOpenPio(s.file, s.nodeId, comboToHand(s.combo))}
                title="Study this decision in the Pio page"
                className="shrink-0 rounded-md border border-line px-2 py-0.5 text-muted hover:border-accent hover:text-foreground"
              >
                Pio ↗
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** "BB vs BTN · BB check · BTN bet 33%": the street's actions up to the decision. */
function lineOf(s: TaggedSpot): string {
  const hero = s.state.toAct;
  const villain = s.state.players.find((p) => p !== hero);
  const now = streetLines(s.state.log, s.state.board).find((r) => r.street === s.state.street);
  const acts = (now?.actions ?? []).map((a) => `${a.seat} ${a.label.toLowerCase()}`);
  return [`${hero} vs ${villain}`, ...(acts.length ? acts : ["first to act"])].join(" · ");
}
