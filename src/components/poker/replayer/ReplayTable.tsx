import type { CSSProperties } from "react";
import { ReplayCard, ReplayCardBack } from "./ReplayCard";

export type ReplaySeat = {
  seat: number;
  name: string;
  hero: boolean;
  position: string;
  /** Chips behind. */
  stack: number;
  /** Chips in front, on this street. */
  bet: number;
  folded: boolean;
  allIn: boolean;
  /** Face up; null = face down (or gone, when folded). */
  cards: string[] | null;
  /** The last thing done on this street, in its action's colour. */
  action: { label: string; color: string } | null;
  /** Collected from the pot. */
  won: number;
  /** Share of the pot on average (0…1), once all-in with every hand known. */
  equity: number | null;
};

/** Seat i of n, clockwise from the bottom, on an ellipse of radii rx, ry (% of the table). */
function place(i: number, n: number, rx: number, ry: number) {
  const a = (2 * Math.PI * i) / n;
  const r = (v: number) => `${Math.round(v * 100) / 100}%`;
  return { x: r(50 - rx * Math.sin(a)), y: r(50 + ry * Math.cos(a)) };
}

/** Upright on a phone (--n*), wide from 36rem of table width (--w*). */
function at(i: number, n: number, k: number, turn = 0): CSSProperties {
  const narrow = place(i + turn, n, 37 * k, 42 * k);
  const wide = place(i + turn, n, 42 * k, 40 * k);
  return { "--nx": narrow.x, "--ny": narrow.y, "--wx": wide.x, "--wy": wide.y } as CSSProperties;
}
const AT = "absolute left-[var(--nx)] top-[var(--ny)] -translate-x-1/2 -translate-y-1/2 @xl:left-[var(--wx)] @xl:top-[var(--wy)]";

/**
 * The replayer's table: only the seats dealt in, the hero at the bottom, the
 * others clockwise. It fills its container (which needs a height), and all of
 * it scales with its width. Dark in both themes.
 */
export function ReplayTable({
  seats,
  button,
  actor,
  board,
  pot,
  money,
  onPot,
}: {
  /** In clockwise order, the bottom seat first. */
  seats: ReplaySeat[];
  button: number | null;
  /** The seat that just acted. */
  actor: number | null;
  board: string[];
  /** Everything put in so far, the bets in front included. */
  pot: number;
  money: (x: number) => string;
  onPot: () => void;
}) {
  const n = seats.length;
  return (
    <div className="flex h-full w-full items-center justify-center [container-type:size]">
      <div className="@container relative aspect-[4/5] w-[min(100cqw,80cqh)] select-none sm:aspect-[3/2] sm:w-[min(100cqw,150cqh)]">
        <div className="absolute inset-0 text-[clamp(10px,2.9cqw,14px)] text-white @xl:text-[clamp(11px,1.9cqw,19px)]">
          <div
            className="absolute inset-x-[9%] inset-y-[11%] rounded-[999px] border-[0.45em] border-[#15181b] shadow-[0_0_0_1px_rgb(255_255_255/0.07),0_1em_2.5em_rgb(0_0_0/0.35)]"
            style={{ background: "radial-gradient(ellipse at 50% 42%, #2b5f56 0%, #1f4842 52%, #173732 100%)" }}
          >
            <div className="absolute inset-[4.5%] rounded-[999px] border border-white/[0.07]" />
          </div>

          <div className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-[0.5em]">
            <button
              type="button"
              onClick={onPot}
              title="Switch between bb and money"
              className="rounded-full bg-black/35 px-[0.9em] py-[0.2em] font-semibold tabular-nums hover:bg-black/50"
            >
              <span className="mr-[0.4em] text-[0.8em] font-normal text-white/60">Pot</span>
              {money(pot)}
            </button>
            <span className="flex gap-[0.1em] text-[2.9em]">
              {[0, 1, 2, 3, 4].map((i) =>
                board[i] ? (
                  <ReplayCard key={board[i]} card={board[i]} />
                ) : (
                  <span key={i} className="h-[1.4em] w-[1.02em] rounded-[0.14em] border border-white/[0.08] bg-black/10" />
                ),
              )}
            </span>
          </div>

          {seats.map((s, i) => (
            <div key={s.seat}>
              {s.bet > 0 && (
                <span
                  className={`${AT} z-10 flex items-center gap-[0.35em] whitespace-nowrap font-semibold tabular-nums [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]`}
                  style={at(i, n, 0.56)}
                >
                  <Chips />
                  {money(s.bet)}
                </span>
              )}
              {button === s.seat && (
                <span
                  className={`${AT} z-10 flex size-[1.5em] items-center justify-center rounded-full bg-[#f4f1e8] text-[0.8em] font-bold text-black shadow`}
                  // The bottom seat's cards stand on the felt: further aside.
                  style={at(i, n, 0.7, i === 0 ? 0.3 : 0.18)}
                  aria-label="Button"
                >
                  D
                </span>
              )}
              <div className={`${AT} z-20`} style={at(i, n, 1)}>
                <Seat s={s} active={actor === s.seat} money={money} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** "81.3%", "100%". */
const percent = (x: number) => `${Math.round(x * 1000) / 10}%`;

function Seat({ s, active, money }: { s: ReplaySeat; active: boolean; money: (x: number) => string }) {
  return (
    <div className={`relative flex ${s.equity === null ? "w-[8.6em]" : "w-[9.8em]"} flex-col items-center ${s.folded ? "opacity-45" : ""}`}>
      {/* Their lower edge goes behind the plate. */}
      <span className={`-mb-[0.07em] flex h-[1.4em] gap-[0.08em] ${s.hero ? "text-[2.7em]" : "text-[2.25em]"}`}>
        {s.cards
          ? s.cards.map((c) => <ReplayCard key={c} card={c} />)
          : !s.folded && (
              <>
                <ReplayCardBack />
                <ReplayCardBack />
              </>
            )}
      </span>
      <div
        className={[
          "relative w-full rounded-[0.6em] border bg-[#1b1f23] px-[0.6em] py-[0.32em] shadow-[0_0.2em_0.7em_rgb(0_0_0/0.45)]",
          s.won > 0 ? "border-emerald-400" : active ? "border-white/80" : "border-white/10",
        ].join(" ")}
      >
        <div className="flex items-center gap-[0.4em] leading-[1.35]">
          <span className="min-w-0 flex-1 truncate text-[0.82em] text-white/65" title={s.name}>
            {s.hero ? "You" : s.name}
          </span>
          {s.position && (
            <span className={`rounded-[0.3em] px-[0.35em] text-[0.7em] font-bold ${s.hero ? "bg-white text-black" : "bg-white/12 text-white/85"}`}>
              {s.position}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-[0.4em] font-semibold leading-[1.35] tabular-nums">
          <span className="truncate">
            {s.won > 0 ? <span className="text-emerald-400">+{money(s.won)}</span> : s.allIn && s.stack <= 0 ? "All-in" : money(s.stack)}
          </span>
          {s.equity !== null && <span title="Equity">{percent(s.equity)}</span>}
        </div>
        {s.equity !== null && (
          <div className="mb-[0.15em] mt-[0.2em] h-[0.28em] overflow-hidden rounded-full bg-white/12">
            <div className="h-full rounded-full bg-emerald-400 transition-[width] duration-300" style={{ width: `${s.equity * 100}%` }} />
          </div>
        )}
      </div>
      {/* Its height is always there, so nothing moves when someone acts. */}
      <span className="mt-[0.25em] h-[1.4em]">
        {s.action && (
          <span
            className="block rounded-[0.35em] px-[0.6em] text-[0.8em] font-bold leading-[1.75] text-black/85"
            style={{ background: s.action.color }}
          >
            {s.action.label}
          </span>
        )}
      </span>
    </div>
  );
}

function Chips() {
  return (
    <svg viewBox="0 0 20 18" className="h-[1.15em] w-[1.3em]" aria-hidden>
      {[12, 8.5, 5].map((y) => (
        <g key={y}>
          <ellipse cx="10" cy={y + 1.6} rx="8.5" ry="3.6" fill="#8d5a16" />
          <ellipse cx="10" cy={y} rx="8.5" ry="3.6" fill="#e8a93a" stroke="#8d5a16" strokeWidth="0.6" />
        </g>
      ))}
      <ellipse cx="10" cy="5" rx="4.6" ry="1.8" fill="none" stroke="#fff3d6" strokeWidth="0.8" />
    </svg>
  );
}
