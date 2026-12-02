import { useSyncExternalStore } from "react";
import { readTheme, setTheme, subscribeTheme } from "@/lib/theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Light/dark as shown now: the chosen theme, or Windows' when none is chosen. */
function isDark(): boolean {
  const t = readTheme();
  return t === "system" ? window.matchMedia(DARK_QUERY).matches : t === "dark";
}

function subscribe(onChange: () => void) {
  const mq = window.matchMedia(DARK_QUERY);
  mq.addEventListener("change", onChange);
  const off = subscribeTheme(onChange);
  return () => {
    mq.removeEventListener("change", onChange);
    off();
  };
}

/**
 * Dark mode switch in the title bar. Same choice as the site (lib/theme:
 * localStorage "theme", data-theme on <html>); until it is flipped once, the
 * window follows Windows' theme.
 */
export function ThemeSwitch() {
  const dark = useSyncExternalStore(subscribe, isDark);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      title={dark ? "Dark mode (click: light)" : "Light mode (click: dark)"}
      onClick={() => setTheme(dark ? "light" : "dark")}
      className={[
        "relative flex h-[18px] w-8 shrink-0 items-center rounded-full border border-line transition-colors",
        dark ? "bg-accent/25" : "bg-inset",
      ].join(" ")}
    >
      <span
        className={[
          "absolute flex h-3.5 w-3.5 items-center justify-center rounded-full bg-surface text-muted shadow-sm transition-[left]",
          dark ? "left-[15px]" : "left-px",
        ].join(" ")}
      >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className="h-2.5 w-2.5" aria-hidden>
          {dark ? (
            <path d="M16 12.5A6.5 6.5 0 0 1 7.5 4a6.5 6.5 0 1 0 8.5 8.5Z" strokeLinejoin="round" />
          ) : (
            <>
              <circle cx="10" cy="10" r="3.5" />
              <path d="M10 2v2M10 16v2M2 10h2M16 10h2" strokeLinecap="round" />
            </>
          )}
        </svg>
      </span>
    </button>
  );
}
