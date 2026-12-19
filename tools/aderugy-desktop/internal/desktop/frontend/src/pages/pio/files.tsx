import { useEffect, useState } from "react";
import { desktopApp, type PioFileEntry } from "@/lib/solver/desktopApp";
import { cx } from "../pioShared";
import { errText, SearchIcon } from "./common";

export function FileBrowser({
  active,
  dir,
  file,
  onDir,
  onFile,
}: {
  active: boolean;
  dir: string;
  file: string | null;
  onDir: (d: string) => void;
  onFile: (f: string) => void;
}) {
  const [entries, setEntries] = useState<PioFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    if (!active) return;
    let stop = false;
    setEntries(null);
    desktopApp
      .files(dir)
      .then((r) => !stop && (setEntries(r.entries), setError(null)))
      .catch((e) => {
        if (stop) return;
        setError(errText(e));
        setEntries([]);
        if (dir) onDir("");
      });
    return () => {
      stop = true;
    };
  }, [active, dir, onDir]);
  const parts = dir ? dir.split("/") : [];
  const q = filter.trim().toLowerCase();
  const shown = q ? entries?.filter((e) => e.name.toLowerCase().includes(q)) : entries;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2 text-xs">
        <button type="button" onClick={() => onDir("")} className="font-medium hover:text-accent">
          Solves
        </button>
        {parts.map((p, i) => (
          <span key={i} className="flex items-center gap-1">
            <span className="text-muted">/</span>
            <button type="button" onClick={() => onDir(parts.slice(0, i + 1).join("/"))} className="hover:text-accent">
              {p}
            </button>
          </span>
        ))}
      </div>
      <div className="border-b border-line px-2 py-1.5">
        <label className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-muted focus-within:border-accent">
          <SearchIcon />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search"
            title="Board, position… (Kh7, BTN)"
            className="w-full bg-transparent text-xs text-foreground outline-none"
          />
        </label>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && <li className="px-2 py-1 text-xs text-red-500">{error}</li>}
        {entries === null && <li className="px-2 py-1 text-xs text-muted">Loading…</li>}
        {shown?.map((e) => (
          <li key={e.path}>
            <button
              type="button"
              onClick={() => (e.kind === "dir" ? onDir(e.path) : onFile(e.path))}
              className={cx(
                "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm",
                e.path === file ? "bg-accent/15 font-medium" : "hover:bg-inset",
              )}
            >
              <span className="w-4 shrink-0 text-center text-xs text-muted">{e.kind === "dir" ? "▸" : "◆"}</span>
              <span className="truncate">{e.kind === "dir" ? e.name : e.name.replace(/\.cfr$/i, "")}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
