import { useEffect, useState } from "react";
import { api, type BridgeStatus } from "./api";

export const STATE_LABELS: Record<string, string> = {
  idle: "Ready — the solver starts on the next request",
  ready: "Ready",
  busy: "Working…",
  starting: "Starting…",
  error: "Error",
  pio_missing: "PioSOLVER not found",
};

export const STATE_COLORS: Record<string, string> = {
  idle: "#16a34a",
  ready: "#16a34a",
  busy: "#d97706",
  starting: "#d97706",
  error: "#dc2626",
  pio_missing: "#9ca3af",
};

/** Solver and PT4 state in the header, like the tray icon. */
export function BridgeDot({ onClick }: { onClick: () => void }) {
  const [st, setSt] = useState<BridgeStatus | null>(null);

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
  }, []);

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
