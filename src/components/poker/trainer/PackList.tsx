"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { kb } from "@/components/poker/format";
import { deletePack } from "@/server/actions/trainers";
import type { Pack } from "@/lib/trainer/types";

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Paris" });

/** Boards sent by aderugy-desktop, playable without PioSOLVER. */
export function PackList({ packs }: { packs: Pack[] }) {
  const [pending, startTransition] = useTransition();
  const [sure, setSure] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {packs.map((p) => (
          <li key={p.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            {/* No prefetch: the page is only read when it is played. */}
            <Link href={`/poker/trainers/packs/${p.id}`} prefetch={false} className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{p.name || "Boards"}</span>
              <span className="block text-xs text-muted">
                {p.trees.length} board{p.trees.length > 1 ? "s" : ""} · {kb(p.bytes)} · {day.format(new Date(p.updated_at))}
              </span>
            </Link>
            <button
              type="button"
              disabled={pending}
              onBlur={() => setSure(null)}
              onClick={() => {
                if (sure !== p.id) return setSure(p.id);
                startTransition(async () => {
                  const r = await deletePack(p.id);
                  setError(r.ok ? null : r.error);
                });
              }}
              className={`shrink-0 px-1 py-1 text-xs ${sure === p.id ? "text-red-500" : "text-muted hover:text-foreground"}`}
            >
              {sure === p.id ? "Delete?" : "Delete"}
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}
