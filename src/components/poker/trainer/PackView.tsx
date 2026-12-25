"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PackDrill } from "@/components/poker/trainer/PackDrill";
import { createClient } from "@/lib/supabase/client";
import { decodePack, type Pack } from "@/lib/trainer/pack";
import type { PackMeta } from "@/server/trainers";

const CACHE = "trainer-packs";
const PREFIX = "/trainer-packs/";

/** The pack's data: downloaded once per version, then read from this device. */
async function packData(meta: PackMeta): Promise<string> {
  const key = `${PREFIX}${meta.id}?v=${encodeURIComponent(meta.updated_at)}`;
  // No cache in private windows of some browsers: downloaded every time.
  const cache = await globalThis.caches?.open(CACHE).catch(() => null);
  const kept = await cache?.match(key).catch(() => undefined);
  if (kept) return kept.text();
  const { data, error } = await createClient().from("poker_trainer_packs").select("data").eq("id", meta.id).single();
  if (error) throw new Error(error.message);
  if (cache) {
    try {
      // The version it replaces.
      for (const r of await cache.keys()) if (new URL(r.url).pathname === PREFIX + meta.id) await cache.delete(r);
      await cache.put(key, new Response(data.data as string));
    } catch {
      /* storage full: downloaded again next time */
    }
  }
  return data.data as string;
}

export function PackView({ meta }: { meta: PackMeta }) {
  const router = useRouter();
  const [pack, setPack] = useState<Pack | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    packData(meta)
      .then(decodePack)
      .then((p) => live && setPack(p))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [meta]);

  if (!pack) return <p className="p-6 text-center text-sm text-muted">{error ?? "Loading the hands…"}</p>;
  return <PackDrill id={meta.id} version={meta.updated_at} name={meta.name} pack={pack} onEnd={() => router.push("/poker/trainers")} />;
}
