import { notFound } from "next/navigation";
import { ReplayerClient } from "@/components/poker/replayer/ReplayerClient";

export const metadata = { title: "Replayer — Poker" };

/**
 * A PokerTracker 4 hand, replayed. The id is PT4's id_hand; a Winamax hand
 * number (with dashes, or PT4's hand_no) works too.
 */
export default async function ReplayerPage({ params }: PageProps<"/poker/replayer/[handId]">) {
  const { handId } = await params;
  const ref = decodeURIComponent(handId).trim().replace(/^#/, "");
  if (!/^[0-9A-Za-z._-]{1,64}$/.test(ref)) notFound();
  // PT4's id_hand is a plain integer well under PT4's hand numbers (14+ digits).
  const handRef = /^\d{1,10}$/.test(ref) ? { id: Number(ref) } : { no: ref };
  return <ReplayerClient handRef={handRef} />;
}
