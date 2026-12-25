"use client";

import { useRouter } from "next/navigation";
import { PackSetup } from "@/components/poker/trainer/PackSetup";
import { createClient } from "@/lib/supabase/client";
import { decodeTree, type SavedTree } from "@/lib/trainer/savedTree";
import type { Pack, TreeMeta } from "@/lib/trainer/types";

const CACHE = "trainer-trees";
const PREFIX = "/trainer-trees/";

/** A tree's data: downloaded once per version, then read from this device. */
async function treeData(meta: TreeMeta): Promise<string> {
  const key = `${PREFIX}${meta.id}?v=${encodeURIComponent(meta.updated_at)}`;
  // No cache in private windows of some browsers: downloaded every time.
  const cache = await globalThis.caches?.open(CACHE).catch(() => null);
  const kept = await cache?.match(key).catch(() => undefined);
  if (kept) return kept.text();
  const { data, error } = await createClient().from("poker_trainer_trees").select("data").eq("id", meta.id).single();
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

const load = async (t: TreeMeta): Promise<SavedTree> => decodeTree(await treeData(t));

export function PackView({ pack }: { pack: Pack }) {
  const router = useRouter();
  return <PackSetup pack={pack} load={load} onEnd={() => router.push("/poker/trainers")} />;
}
