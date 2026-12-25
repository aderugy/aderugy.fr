import { PackList } from "@/components/poker/trainer/PackList";
import { TrainerList } from "@/components/poker/trainer/TrainerList";
import { listPacks, listTrainers } from "@/server/trainers";

export const metadata = { title: "Trainers — Poker" };

export default async function TrainersPage() {
  let trainers, packs;
  try {
    [trainers, packs] = await Promise.all([listTrainers(), listPacks()]);
  } catch (e) {
    return (
      <main className="mx-auto max-w-lg px-5 py-16 text-sm sm:px-6 sm:py-20">
        <h1 className="font-medium">Could not load your trainers</h1>
        <p className="mt-2 text-muted">{e instanceof Error ? e.message : String(e)}</p>
      </main>
    );
  }

  return (
    <main className="mx-auto h-full w-full max-w-3xl overflow-y-auto px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="text-lg font-semibold tracking-tight">Trainers</h1>
      <p className="mt-1 text-sm text-muted">
        A trainer plays hands through your Solver notes trees at one matchup. Pick where hands start
        with “Train from here…” on any node; each hand is played down the tree until it ends, and every
        decision is scored against the solver in RNG mode.
      </p>
      {packs.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-medium" title="Flops and turns of your PioSOLVER saves, sent by aderugy-desktop (Trainer, To phone)">
            From the desktop app
          </h2>
          <PackList packs={packs} />
        </section>
      )}
      <div className="mt-6">
        <TrainerList trainers={trainers} />
      </div>
    </main>
  );
}
