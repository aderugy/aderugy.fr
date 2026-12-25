import { useCallback, useEffect, useState } from "react";
import { HudView } from "@/components/poker/hud/HudView";
import { PokerCalculator } from "@/components/poker/PokerCalculator";
import { ReplayerWorkspace, type ReplayRequest } from "@/components/poker/replayer/ReplayerWorkspace";
import type { RakeProfile } from "@/lib/poker";
import { api, load, store } from "./api";
import { ConverterPage } from "./pages/Converter";
import { HandsPage } from "./pages/Hands";
import { PioPage, type PioTarget } from "./pages/Pio";
import { RangesPage } from "./pages/Ranges";
import { SettingsPage } from "./pages/Settings";
import { SpotPage } from "./pages/Spot";
import { TrainerPage } from "./pages/Trainer";
import rakeProfiles from "./rake-profiles.json";
import { BRANCHES, TitleBar, type Branch, type Page } from "./TitleBar";
import { onReplayLink } from "./windowControls";

const PAGE_KEY = "aderugy-desktop.page";
const LAST_KEY = "aderugy-desktop.lastPages";

const branchOf = (p: Page): Branch | null => BRANCHES.find((b) => b.pages.some((x) => x.id === p))?.id ?? null;
const ALL: Page[] = [...BRANCHES.flatMap((b) => b.pages.map((p) => p.id)), "settings"];
const DEFAULT_LAST: Record<Branch, Page> = { play: "hud", study: "pio" };

/**
 * The aderugy-desktop window: two branches, Play (HUD, Ranges, Odds, Hands)
 * and Study (Pio, Trainer, Spot, Replayer, Converter), and Settings from the gear, reachable from both.
 * Every page stays mounted (hidden when not shown), so the HUD keeps its table
 * and the calculator its numbers between pages. Ctrl+digit opens a page, Ctrl+7
 * Settings; switching branch goes back to the page last open there.
 */
export function App() {
  const [page, setPage] = useState<Page>(() => {
    const p = load<Page>(PAGE_KEY, "hud");
    return ALL.includes(p) ? p : "hud";
  });
  const [last, setLast] = useState<Record<Branch, Page>>(() => ({ ...DEFAULT_LAST, ...load(LAST_KEY, DEFAULT_LAST) }));
  // Settings belongs to no branch: the bar keeps showing the one it came from.
  const [branch, setBranch] = useState<Branch>(() => branchOf(page) ?? "play");

  const [replay, setReplay] = useState<ReplayRequest | null>(null);

  const go = useCallback((p: Page) => {
    setPage(p);
    store(PAGE_KEY, p);
    const b = branchOf(p);
    if (b) {
      setBranch(b);
      setLast((cur) => {
        const next = { ...cur, [b]: p };
        store(LAST_KEY, next);
        return next;
      });
    }
  }, []);

  /** Opens hands in the Replayer page: from the Hands page or a link. */
  const openReplay = useCallback(
    (refs: string[]) => {
      if (refs.length === 0) return;
      setReplay((cur) => ({ refs, n: (cur?.n ?? 0) + 1 }));
      go("replayer");
    },
    [go],
  );

  /** Opens a decision of the Trainer in the Pio page. */
  const [pioTarget, setPioTarget] = useState<PioTarget | null>(null);
  const openPio = useCallback(
    (file: string, id: string, hand: string) => {
      setPioTarget((cur) => ({ file, id, hand, n: (cur?.n ?? 0) + 1 }));
      go("pio");
    },
    [go],
  );

  // A link to a hand (http://127.0.0.1:7878/replay/<id>) leaves it with the
  // bridge: taken when told, and once now for one clicked before the page was up.
  useEffect(() => {
    const take = () => void api.takeReplay().then((r) => openReplay(r.refs)).catch(() => {});
    take();
    return onReplayLink(take);
  }, [openReplay]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const p = e.key === "7" ? "settings" : BRANCHES.flatMap((b) => b.pages).find((x) => x.key === e.key)?.id;
      if (!p) return;
      e.preventDefault();
      go(p);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <TitleBar branch={branch} page={page} onBranch={(b) => go(last[b])} onPage={go} />

      <div className={page === "hud" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <HudView dense desktop />
      </div>

      <div className={page === "ranges" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <RangesPage active={page === "ranges"} onSignIn={() => go("settings")} />
      </div>

      <div className={page === "odds" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
        <main className="mx-auto w-full max-w-6xl px-5 py-3">
          <PokerCalculator profiles={rakeProfiles as RakeProfile[]} layout="split" />
        </main>
      </div>

      <div className={page === "hands" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <HandsPage active={page === "hands"} onReplay={openReplay} />
      </div>

      <div className={page === "spot" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <SpotPage active={page === "spot"} />
      </div>

      <div className={page === "pio" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <PioPage active={page === "pio"} request={pioTarget} />
      </div>

      <div className={page === "trainer" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <TrainerPage active={page === "trainer"} onOpenPio={openPio} />
      </div>

      <div className={page === "replayer" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <ReplayerWorkspace active={page === "replayer"} request={replay} />
      </div>

      <div className={page === "convert" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <ConverterPage />
      </div>

      <div className={page === "settings" ? "min-h-0 flex-1 overflow-hidden" : "hidden"}>
        <SettingsPage active={page === "settings"} />
      </div>
    </div>
  );
}
