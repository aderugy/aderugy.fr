import { notFound } from "next/navigation";
import { PackView } from "@/components/poker/trainer/PackView";
import { getPack } from "@/server/trainers";

export const metadata = { title: "Trainer — Poker" };

export default async function PackPage({ params }: PageProps<"/poker/trainers/packs/[packId]">) {
  const { packId } = await params;
  const pack = await getPack(packId);
  if (!pack) notFound();
  return (
    <main className="h-full">
      <PackView pack={pack} />
    </main>
  );
}
