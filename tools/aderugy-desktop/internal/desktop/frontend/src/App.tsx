import { useEffect, useState } from "react";
import { HudView } from "@/components/poker/hud/HudView";
import { PokerCalculator } from "@/components/poker/PokerCalculator";
import type { RakeProfile } from "@/lib/poker";
import { load, store } from "./api";
import { BridgeDot } from "./BridgeDot";
import { PioPage } from "./pages/Pio";
import { RangesPage } from "./pages/Ranges";
import { SettingsPage } from "./pages/Settings";
import rakeProfiles from "./rake-profiles.json";

type Page = "hud" | "odds" | "ranges" | "pio" | "settings";

const PAGES: { id: Page; label: string; key: string }[] = [
  { id: "hud", label: "HUD", key: "1" },
  { id: "odds", label: "Odds", key: "2" },
  { id: "ranges", label: "Ranges", key: "3" },
  { id: "pio", label: "Pio", key: "4" },
  { id: "settings", label: "Settings", key: "5" },
];

const PAGE_KEY = "aderugy-desktop.page";

/**
 * The aderugy-desktop window. Every page stays mounted (hidden when not shown), so
 * the HUD keeps its table and the calculator its numbers between tabs.
 * Ctrl+1…5 switches pages.
 */
export function App() {
  const [page, setPage] = useState<Page>(() => {
    const p = load<Page>(PAGE_KEY, "hud");
    return PAGES.some((x) => x.id === p) ? p : "hud";
  });

  const go = (p: Page) => {
    setPage(p);
    store(PAGE_KEY, p);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const p = PAGES.find((x) => x.key === e.key);
      if (!p) return;
      e.preventDefault();
      go(p.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className="flex h-11 shrink-0 items-center gap-5 border-b border-line bg-surface px-4">
        <span className="text-sm font-semibold tracking-tight">aderugy-desktop</span>
        <nav className="flex min-w-0 items-center gap-4">
          {PAGES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => go(p.id)}
              title={`Ctrl+${p.key}`}
              className={[
                "shrink-0 text-sm",
                page === p.id ? "font-semibold tracking-tight" : "text-muted hover:text-foreground",
              ].join(" ")}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <div className="ml-auto">
          <BridgeDot onClick={() => go("settings")} />
        </div>
      </header>

      <div className={page === "hud" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <HudView dense />
      </div>

      <div className={page === "odds" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
        <main className="mx-auto w-full max-w-3xl px-6 py-6">
          <PokerCalculator profiles={rakeProfiles as RakeProfile[]} />
        </main>
      </div>

      <div className={page === "ranges" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <RangesPage active={page === "ranges"} onSignIn={() => go("settings")} />
      </div>

      <div className={page === "pio" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <PioPage active={page === "pio"} />
      </div>

      <div className={page === "settings" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
        <SettingsPage active={page === "settings"} />
      </div>
    </div>
  );
}
