"use client";

import dynamic from "next/dynamic";

/**
 * The replayer lives in the browser: the hands come from aderugy-desktop on
 * this computer (PokerTracker 4), never through the server.
 */
export const ReplayerClient = dynamic(() => import("./SiteReplayer").then((m) => m.SiteReplayer), {
  ssr: false,
  loading: () => <p className="p-5 text-sm text-muted">Loading…</p>,
});
