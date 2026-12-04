import { useCallback, useEffect, useState } from "react";
import { api, type BridgeStatus } from "./api";

export const STATE_LABELS: Record<string, string> = {
  idle: "Ready — the solver starts on the next request",
  ready: "Ready",
  busy: "Working…",
  starting: "Starting…",
  error: "Error",
  pio_missing: "PioSOLVER not found",
  game_mode: "Game mode — PioSOLVER is off",
};

export const STATE_COLORS: Record<string, string> = {
  idle: "#16a34a",
  ready: "#16a34a",
  busy: "#d97706",
  starting: "#d97706",
  error: "#dc2626",
  pio_missing: "#9ca3af",
  game_mode: "#0ea5e9",
};

/**
 * The bridge's state, polled every 4 s (20 s while the window is hidden).
 * `refresh` asks again now, after a change made from the window.
 */
export function useBridgeStatus(): { status: BridgeStatus | null; refresh: () => void } {
  const [st, setSt] = useState<BridgeStatus | null>(null);
  const [kick, setKick] = useState(0);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const s = await api.status();
        if (!stop) setSt(s);
      } catch {
        if (!stop) setSt(null);
      }
      if (!stop) timer = setTimeout(tick, document.hidden ? 20000 : 4000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [kick]);

  const refresh = useCallback(() => setKick((k) => k + 1), []);
  return { status: st, refresh };
}

/** Solver and PT4 state in the header, like the tray icon. */
export function BridgeDot({ status: st, onClick }: { status: BridgeStatus | null; onClick: () => void }) {
  const state = st?.status.state ?? "error";
  const pt4 = st?.pt4;
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-3 text-xs text-muted hover:text-foreground">
      <span className="flex items-center gap-1.5" title={st?.status.message || STATE_LABELS[state]}>
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: STATE_COLORS[state] ?? "#9ca3af" }} />
        Pio
      </span>
      <span
        className="flex items-center gap-1.5"
        title={pt4 ? (pt4.connected ? `Connected · last hand #${pt4.maxHand}` : pt4.error || "Not connected") : ""}
      >
        <span
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: pt4?.connected ? "#16a34a" : pt4?.configured ? "#dc2626" : "#9ca3af" }}
        />
        PT4
      </span>
    </button>
  );
}

/**
 * Game mode switch: on, PioSOLVER is stopped and every solver request (the
 * site, this window, Claude) is refused until it is switched off. Saved, so
 * it survives a restart.
 */
export function GameModeSwitch({ status, onChanged }: { status: BridgeStatus | null; onChanged: () => void }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const on = pending ?? status?.gameMode ?? false;

  // The poll has caught up with the click.
  useEffect(() => {
    if (pending !== null && status?.gameMode === pending) setPending(null);
  }, [status, pending]);

  const toggle = async () => {
    const next = !on;
    setPending(next);
    setError("");
    try {
      await api.setGameMode(next);
    } catch (e) {
      setPending(null);
      setError(e instanceof Error ? e.message : String(e));
    }
    onChanged();
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Game mode"
      disabled={!status}
      onClick={toggle}
      title={
        error ||
        (on
          ? "Game mode: PioSOLVER is off and refuses every request. Click to go back to normal mode."
          : "Normal mode: PioSOLVER starts on demand. Click for game mode (solver off while you play).")
      }
      className={[
        "flex h-6 items-center gap-2 rounded-full border pl-1 pr-2.5 text-xs disabled:opacity-50",
        on ? "border-[#0ea5e9] bg-[#0ea5e9]/15 font-semibold text-foreground" : "border-line text-muted hover:text-foreground",
      ].join(" ")}
    >
      <span
        aria-hidden
        className={[
          "relative h-4 w-7 rounded-full transition-colors",
          on ? "bg-[#0ea5e9]" : "bg-inset",
        ].join(" ")}
      >
        <span
          className={[
            "absolute top-0.5 h-3 w-3 rounded-full bg-white shadow-sm transition-[left]",
            on ? "left-[14px]" : "left-0.5",
          ].join(" ")}
        />
      </span>
      {on ? "Game mode" : "Normal"}
      {error && <span className="h-1.5 w-1.5 rounded-full bg-[#dc2626]" />}
    </button>
  );
}
