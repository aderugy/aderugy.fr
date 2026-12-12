import { HandSearchClient } from "@/components/poker/replayer/ReplayerClient";

export const metadata = { title: "Replayer — Poker" };

export default function ReplayerIndex() {
  return (
    <main className="mx-auto max-w-lg px-5 py-12 text-sm">
      <h1 className="text-lg font-semibold tracking-tight">Hand replayer</h1>
      <p className="mt-1 text-muted">
        Replays a hand from your PokerTracker 4 database, through aderugy-desktop. Open one by its PT4 id (the link Claude gives) or by its hand number (Winamax or Betclic).
      </p>
      <HandSearchClient className="mt-4" />
    </main>
  );
}
