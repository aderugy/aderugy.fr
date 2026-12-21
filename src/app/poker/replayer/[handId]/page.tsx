import { notFound } from "next/navigation";
import { ReplayerClient } from "@/components/poker/replayer/ReplayerClient";
import { MAX_HANDS } from "@/lib/replayer/ids";

export const metadata = { title: "Replayer — Poker" };

/**
 * PokerTracker 4 hands, replayed: PT4's id_hand, or the room's hand number
 * (Winamax's with dashes, or PT4's hand_no); several, separated by commas,
 * open as a list.
 */
export default async function ReplayerPage({ params }: PageProps<"/poker/replayer/[handId]">) {
  const { handId } = await params;
  const refs = decodeURIComponent(handId)
    .split(",")
    .map((r) => r.trim().replace(/^#/, ""))
    .filter(Boolean);
  if (refs.length === 0 || refs.length > MAX_HANDS || !refs.every((r) => /^[0-9A-Za-z._-]{1,64}$/.test(r))) notFound();
  return <ReplayerClient refs={refs} />;
}
