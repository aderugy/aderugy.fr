"use client";

import dynamic from "next/dynamic";

/**
 * The replayer lives in the browser: the hand comes from aderugy-desktop on
 * this computer (PokerTracker 4), never through the server.
 */
export const ReplayerClient = dynamic(() => import("./ReplayerView").then((m) => m.ReplayerView), {
  ssr: false,
  loading: () => <p className="p-5 text-sm text-muted">Loading…</p>,
});

export const HandSearchClient = dynamic(() => import("./ReplayerView").then((m) => m.HandSearch), { ssr: false });
