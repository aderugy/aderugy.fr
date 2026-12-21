"use client";

import { useMemo } from "react";
import { ReplayerWorkspace } from "./ReplayerWorkspace";

/** The address follows the hand on screen, without a trip to the server. */
function keepInAddress(ref: string | null) {
  const path = ref ? `/poker/replayer/${encodeURIComponent(ref)}` : "/poker/replayer";
  if (window.location.pathname !== path) window.history.replaceState(null, "", path);
}

export function SiteReplayer({ refs }: { refs: string[] }) {
  // The page's own hands, once: replaceState above doesn't render the route again.
  const request = useMemo(() => (refs.length ? { refs, n: 1 } : null), [refs]);
  return <ReplayerWorkspace request={request} onCurrent={keepInAddress} openInApp />;
}
