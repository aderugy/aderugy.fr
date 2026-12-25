import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { BridgeDot, GameModeSwitch, useBridgeStatus } from "./BridgeDot";
import logo from "./logo.svg";
import { ThemeSwitch } from "./ThemeSwitch";
import { hideWindow, inDesktopWindow, isMaximised, minimise, toggleMaximise } from "./windowControls";

export type Branch = "play" | "study";
export type Page = "hud" | "ranges" | "odds" | "hands" | "pio" | "spot" | "replayer" | "trainer" | "convert" | "settings";

export const BRANCHES: { id: Branch; label: string; pages: { id: Page; label: string; key: string }[] }[] = [
  {
    id: "play",
    label: "Play",
    pages: [
      { id: "hud", label: "HUD", key: "1" },
      { id: "ranges", label: "Ranges", key: "2" },
      { id: "odds", label: "Odds", key: "3" },
      { id: "hands", label: "Hands", key: "4" },
    ],
  },
  {
    id: "study",
    label: "Study",
    pages: [
      { id: "pio", label: "Pio", key: "5" },
      { id: "trainer", label: "Trainer", key: "0" },
      { id: "spot", label: "Spot", key: "8" },
      { id: "replayer", label: "Replayer", key: "9" },
      { id: "convert", label: "Converter", key: "6" },
    ],
  },
];

/** Wails moves the window from what is `drag`, and leaves `no-drag` to the page. */
const DRAG = { "--wails-draggable": "drag" } as CSSProperties;
const NO_DRAG = { "--wails-draggable": "no-drag" } as CSSProperties;

/**
 * The only bar of the window, 40 px: logo, Play / Study, the branch's pages
 * (the active one underlined: it is the page's title), the game mode switch, solver and PT4 state,
 * the dark mode switch, settings, then the window's buttons. Its empty space moves the window;
 * double-clicking it maximises.
 */
export function TitleBar({
  branch,
  page,
  onBranch,
  onPage,
}: {
  branch: Branch;
  page: Page;
  onBranch: (b: Branch) => void;
  onPage: (p: Page) => void;
}) {
  const pages = BRANCHES.find((b) => b.id === branch)?.pages ?? [];
  const { status, refresh } = useBridgeStatus();
  return (
    <header style={DRAG} className="flex h-10 shrink-0 select-none items-stretch border-b border-line bg-surface">
      <div className="flex items-center gap-2.5 pl-3 pr-2.5">
        <img src={logo} alt="" width={22} height={22} className="h-[22px] w-[22px]" draggable={false} />
        <div role="group" aria-label="Mode" style={NO_DRAG} className="flex gap-0.5 rounded-[7px] bg-inset p-0.5">
          {BRANCHES.map((b) => (
            <button
              key={b.id}
              type="button"
              aria-pressed={b.id === branch}
              onClick={() => onBranch(b.id)}
              className={[
                "h-6 rounded-[5px] px-3 text-xs",
                b.id === branch ? "bg-surface font-semibold text-foreground shadow-sm" : "text-muted hover:text-foreground",
              ].join(" ")}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      <nav aria-label="Pages" style={NO_DRAG} className="flex items-stretch">
        {pages.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onPage(p.id)}
            title={`Ctrl+${p.key}`}
            aria-current={p.id === page ? "page" : undefined}
            className={[
              "flex items-center px-3 text-[13px]",
              p.id === page
                ? "font-semibold text-foreground shadow-[inset_0_-2px_0_var(--accent)]"
                : "text-muted hover:text-foreground",
            ].join(" ")}
          >
            {p.label}
          </button>
        ))}
      </nav>

      <div className="flex-1" />

      <div style={NO_DRAG} className="flex items-center gap-3 px-3">
        <GameModeSwitch status={status} onChanged={refresh} />
        <BridgeDot status={status} onClick={() => onPage("settings")} />
        <ThemeSwitch />
      </div>
      <div style={NO_DRAG} className="flex items-center border-l border-line px-1.5">
        <button
          type="button"
          onClick={() => onPage("settings")}
          title="Settings (Ctrl+7)"
          aria-label="Settings"
          aria-current={page === "settings" ? "page" : undefined}
          className={[
            "flex h-7 w-8 items-center justify-center rounded-md",
            page === "settings" ? "bg-accent/10 text-accent" : "text-muted hover:bg-inset hover:text-foreground",
          ].join(" ")}
        >
          <GearIcon />
        </button>
      </div>
      <WindowButtons />
    </header>
  );
}

function WindowButtons() {
  const [shown] = useState(inDesktopWindow);
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    if (!shown) return;
    const check = () => void isMaximised().then(setMaxed);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [shown]);
  if (!shown) return null;
  return (
    <div style={NO_DRAG} className="flex items-stretch">
      <WinButton label="Minimise" onClick={minimise}>
        <path d="M0 5h10" />
      </WinButton>
      <WinButton label={maxed ? "Restore" : "Maximise"} onClick={toggleMaximise}>
        {maxed ? (
          <>
            <rect x="0.5" y="2.5" width="7" height="7" />
            <path d="M2.5 2.5V0.5h7v7h-2" />
          </>
        ) : (
          <rect x="0.5" y="0.5" width="9" height="9" />
        )}
      </WinButton>
      <WinButton label="Close (stays in the tray)" onClick={hideWindow} close>
        <path d="M0 0l10 10M10 0L0 10" />
      </WinButton>
    </div>
  );
}

function WinButton({
  label,
  onClick,
  close,
  children,
}: {
  label: string;
  onClick: () => void;
  close?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={[
        "flex w-[46px] items-center justify-center text-foreground",
        close ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-inset",
      ].join(" ")}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden>
        {children}
      </svg>
    </button>
  );
}

function GearIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}
