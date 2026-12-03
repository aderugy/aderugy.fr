import { useMemo, useState } from "react";
import { handCombos } from "@/lib/solver/cards";
import { load, store } from "../api";
import { parseAnyRange, rangeGrid, toFlopzilla, toPio } from "../rangeFormat";
import { Grid } from "./Ranges";

const KEY = "aderugy-desktop.converter";

type Side = "pio" | "flopzilla";
type Input = { side: Side; text: string };

const pct = (x: number) => `${Number((x * 100).toFixed(2))}%`;

/**
 * Range text between PioSOLVER and Flopzilla: two boxes, type or paste in
 * either, the other one follows. Underneath, the range on the grid, to check
 * what was read.
 */
export function ConverterPage() {
  const [input, setInput] = useState<Input>(() => load(KEY, { side: "pio", text: "" }));
  const [hover, setHover] = useState<string | null>(null);

  const edit = (side: Side, text: string) => {
    const next = { side, text };
    setInput(next);
    store(KEY, next);
  };

  const parsed = useMemo(() => parseAnyRange(input.text), [input.text]);
  const grid = useMemo(() => rangeGrid(parsed.entries), [parsed]);
  const actions = useMemo(() => [{ name: "range", color: "var(--accent)", hands: grid.hands }], [grid]);

  const text = (side: Side) =>
    side === input.side ? input.text : side === "pio" ? toPio(parsed.entries) : toFlopzilla(parsed.entries);

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-[26rem] shrink-0 flex-col gap-4 overflow-y-auto border-r border-line bg-surface p-3.5">
        <Box
          label="Pio"
          hint="AA,AKs:0.8"
          value={text("pio")}
          source={input.side === "pio"}
          onChange={(t) => edit("pio", t)}
        />
        <Box
          label="Flopzilla"
          hint="AA,[80%]AKs[/80%]"
          value={text("flopzilla")}
          source={input.side === "flopzilla"}
          onChange={(t) => edit("flopzilla", t)}
        />
        {parsed.invalid.length > 0 && (
          <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs">
            Not read, left out: <span className="font-mono">{parsed.invalid.join(" ")}</span>
          </p>
        )}
        <p className="mt-auto text-[11px] text-muted">
          Hands, ranges (99-66, KTs+) and combos (AhKh) are written the same in both; only the weights change. Pio
          gets plain hands: 99-66 becomes 99,88,77,66.
        </p>
      </aside>

      <main className="flex min-w-0 flex-1 gap-5 overflow-hidden px-5 py-4">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h1 className="text-[15px] font-semibold tracking-tight">Range</h1>
            <span className="text-xs tabular-nums text-muted">
              {Number(grid.combos.toFixed(2))} combos · {pct(grid.combos / 1326)}
            </span>
          </div>
          <Grid actions={actions} hover={hover} onHover={setHover} />
        </div>
        <div className="flex w-56 shrink-0 flex-col gap-3 pt-8">
          {hover && (
            <section className="rounded-lg border border-line bg-surface p-3">
              <div className="mb-1 flex items-baseline justify-between">
                <span className="text-lg font-semibold">{hover}</span>
                <span className="text-[11px] text-muted">{handCombos(hover).length} combos</span>
              </div>
              <div className="flex justify-between text-[13px]">
                <span>In range</span>
                <span className="font-semibold tabular-nums">{pct(grid.hands.get(hover) ?? 0)}</span>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function Box({
  label,
  hint,
  value,
  source,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  /** The box being typed in; the other one is its conversion. */
  source: boolean;
  onChange: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      <span className="flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide text-muted">
          {label}
          {!source && value && <span className="ml-1.5 normal-case tracking-normal text-accent">converted</span>}
        </span>
        <button
          type="button"
          onClick={copy}
          disabled={!value}
          className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-xs text-foreground hover:bg-inset disabled:opacity-40"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={hint}
        aria-label={`${label} range`}
        spellCheck={false}
        rows={9}
        className="resize-y rounded-md border border-line bg-background p-2 font-mono text-xs leading-relaxed break-all outline-none focus:border-accent"
      />
    </div>
  );
}
