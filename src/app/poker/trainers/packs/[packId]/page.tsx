import { notFound } from "next/navigation";
import { PackView } from "@/components/poker/trainer/PackView";
import { getPack } from "@/server/trainers";

export const metadata = { title: "Trainer — Poker" };

export default async function PackPage({ params }: PageProps<"/poker/trainers/packs/[packId]">) {
  const { packId } = await params;
  const meta = await getPack(packId);
  if (!meta) notFound();
  return (
    <main className="h-full">
      <PackView meta={meta} />
    </main>
  );
}
