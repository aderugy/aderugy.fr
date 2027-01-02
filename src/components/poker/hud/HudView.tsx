"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pt4 } from "@/lib/hud/client";
import { describeFilters, popupTabs, shortCount, showStat } from "@/lib/hud/format";
import layoutJson from "@/lib/hud/layout.json";
import { NO_FILTERS } from "@/lib/hud/types";
import type {
  HudFilters,
  HudLayout,
  PlayerHud,
  Pt4AutoNote,
  Pt4Limit,
  Pt4Note,
  Pt4Player,
  Pt4Status,
} from "@/lib/hud/types";
import { DesktopAppError } from "@/lib/solver/desktopApp";
import { LIMPERS } from "@/lib/hud/extra";
import { noteColor, noteTint } from "@/lib/hud/noteColors";
import { HudPanel } from "./HudPanel";
import { NotesBox } from "./NotesBox";

const layout = layoutJson as HudLayout;
const MAIN = layout.groups.find((g) => g.main) ?? layout.groups[0];
// PT4's popups, then ours (play against limpers, by position).
const TABS = [...popupTabs(layout), { label: "Limpers", group: LIMPERS }];
const POPUPS = TABS.map((t) => t.group);
/** Shown to the right of the main line. Nothing opens it in PT4, so it isn't a tab. */
const SIDE = layout.groups.find((g) => g.name === "Avancé");

const STORE = { pins: "poker.hud.pins", selected: "poker.hud.selected", filters: "poker.hud.filters", popup: "poker.hud.popup" };
const POLL_MS = 3000;

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode / quota: the list just won't survive a reload
  }
}

const filterKey = (f: HudFilters) => JSON.stringify(f);

/**
 * /poker/hud — PokerTracker 4 HUDs of the players at the table.
 *
 * Players are searched in the local PT4 database through aderugy-desktop and pinned
 * to a list (kept in this browser). The HUD of every pinned player is fetched
 * for the current filters and kept here, so clicking a player only re-renders;
 * the bridge is polled for new hands and the pinned HUDs refresh on their own.
 */
export function HudView({ dense = false, desktop = false }: {
  /**
   * aderugy-desktop's window: a narrower player list without the stats recap, with
   * bigger names, so more players fit; tighter padding around the HUD.
   */
  dense?: boolean;
  /**
   * aderugy-desktop's layout (the site's /poker/hud doesn't use it): the player
   * list on a white rail with each player's hands and VPIP/PFR, a bar above
   * the HUD with the player and the filters, the notes in a card. The HUD
   * itself (main line, Avancé, popups) is the same.
   */
  desktop?: boolean;
} = {}) {
  // Rendered in the browser only (HudClient, ssr: false): the stored state is
  // read in the initial render.
  const [pins, setPins] = useState<Pt4Player[]>(() => load(STORE.pins, []));
  const [selected, setSelected] = useState<number | null>(() => load(STORE.selected, null));
  const [filters, setFilters] = useState<HudFilters>(() => ({ ...NO_FILTERS, ...load(STORE.filters, NO_FILTERS) }));
  const [popup, setPopup] = useState<string>(() => {
    const p = load<string>(STORE.popup, "");
    return POPUPS.some((g) => g.name === p) ? p : (POPUPS[0]?.name ?? "");
  });
  const [huds, setHuds] = useState<Record<number, { hud: PlayerHud; key: string }>>({});
  const [status, setStatus] = useState<Pt4Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limits, setLimits] = useState<Pt4Limit[]>([]);
  const [notes, setNotes] = useState<Record<number, Pt4Note>>({});
  const [autos, setAutos] = useState<Record<number, Pt4AutoNote[]>>({});
  const [loading, setLoading] = useState(false);
  const maxHand = useRef(0);
  const notesVersion = useRef<string | null>(null);

  useEffect(() => save(STORE.pins, pins), [pins]);
  useEffect(() => save(STORE.selected, selected), [selected]);
  useEffect(() => save(STORE.filters, filters), [filters]);
  useEffect(() => save(STORE.popup, popup), [popup]);

  const ids = useMemo(() => pins.map((p) => p.id), [pins]);
  // Shown alphabetically (case and accents ignored); 1–9 follow this order.
  const sortedPins = useMemo(
    () => [...pins].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })),
    [pins],
  );
  const key = filterKey(filters);

  // Fetch the HUDs of `which` (default: every pinned player) for the filters.
  const inflight = useRef<AbortController | null>(null);
  const fetchHuds = useCallback(
    async (which: number[], f: HudFilters, quiet = false) => {
      if (!which.length) return;
      const ctl = new AbortController();
      if (!quiet) {
        inflight.current?.abort();
        inflight.current = ctl;
        setLoading(true);
      }
      try {
        const r = await pt4.huds(which, f, ctl.signal);
        maxHand.current = Math.max(maxHand.current, r.maxHand);
        const k = filterKey(f);
        setHuds((prev) => {
          const next = { ...prev };
          for (const h of r.players) next[h.id] = { hud: h, key: k };
          return next;
        });
        // Names and hand counts may have changed since the pin.
        setPins((prev) => {
          let changed = false;
          const next = prev.map((p) => {
            const h = r.players.find((x) => x.id === p.id);
            if (h && !h.error && (h.name !== p.name || h.total !== p.hands)) {
              changed = true;
              return { ...p, name: h.name, site: h.site, hands: h.total };
            }
            return p;
          });
          return changed ? next : prev;
        });
        setError(null);
      } catch (e) {
        if (ctl.signal.aborted) return;
        setError(e instanceof DesktopAppError ? e.message : String(e));
      } finally {
        if (!quiet && inflight.current === ctl) setLoading(false);
      }
    },
    [],
  );

  // PT4 notes of the pinned players (cheap: one indexed query).
  const fetchNotes = useCallback(async (which: number[]) => {
    if (!which.length) return;
    try {
      const n = await pt4.notes(which);
      setNotes((prev) => {
        const next = { ...prev };
        for (const id of which) {
          const v = n[String(id)];
          if (v) next[id] = v;
          else delete next[id];
        }
        return next;
      });
    } catch {
      // the HUD fetch reports bridge errors
    }
  }, []);

  // PT4's auto-notes change only when hands are imported.
  const fetchAutos = useCallback(async (which: number[]) => {
    if (!which.length) return;
    try {
      const a = await pt4.autoNotes(which);
      setAutos((prev) => {
        const next = { ...prev };
        for (const id of which) next[id] = a[String(id)] ?? [];
        return next;
      });
    } catch {
      // the HUD fetch reports bridge errors
    }
  }, []);

  // Pins or filters changed: refresh every pinned HUD (debounced for typing).
  const idsKey = ids.join(",");
  const idsRef = useRef(ids);
  const filtersRef = useRef(filters);
  useEffect(() => {
    idsRef.current = ids;
    filtersRef.current = filters;
    const t = setTimeout(() => {
      void fetchHuds(ids, filters);
      void fetchNotes(ids);
      void fetchAutos(ids);
    }, 150);
    return () => clearTimeout(t);
    // ids / filters are compared by value (idsKey, key), not identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, key, fetchHuds, fetchNotes, fetchAutos]);

  // Poll the bridge: connection state, and new hands → refresh quietly.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const s = await pt4.status();
        if (stop) return;
        setStatus(s);
        // New hands, or the bridge just came back: refresh the table quietly.
        if (s.connected && s.maxHand > maxHand.current) {
          maxHand.current = s.maxHand;
          void fetchHuds(idsRef.current, filtersRef.current, true);
          void fetchAutos(idsRef.current);
        }
        // A note was written in PT4 (or another window): follow it.
        if (s.connected && s.notesVersion !== undefined) {
          if (notesVersion.current !== null && s.notesVersion !== notesVersion.current) void fetchNotes(idsRef.current);
          notesVersion.current = s.notesVersion;
        }
      } catch (e) {
        if (!stop) {
          setStatus(null);
          setError(e instanceof DesktopAppError ? e.message : String(e));
        }
      }
      if (!stop) timer = setTimeout(tick, document.hidden ? POLL_MS * 4 : POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [fetchHuds, fetchNotes, fetchAutos]);

  // Stakes, once connected.
  const connected = !!status?.connected;
  useEffect(() => {
    if (!connected) return;
    pt4
      .limits()
      .then(setLimits)
      .catch(() => {});
  }, [connected]);

  // PT4 changed hands without adding new ones (deleted, re-imported,
  // recalculated): the bridge forgets its cache, then everything is fetched again.
  const reload = useCallback(async () => {
    await pt4.reload();
    maxHand.current = 0;
    await Promise.all([
      fetchHuds(idsRef.current, filtersRef.current),
      fetchNotes(idsRef.current),
      fetchAutos(idsRef.current),
      pt4.limits().then(setLimits, () => {}),
    ]);
  }, [fetchHuds, fetchNotes, fetchAutos]);

  const pin = (p: Pt4Player) => {
    setPins((prev) => (prev.some((x) => x.id === p.id) ? prev : [...prev, p]));
    setSelected(p.id);
  };
  const unpin = (id: number) => {
    setPins((prev) => prev.filter((p) => p.id !== id));
    setSelected((s) => (s === id ? null : s));
  };

  // 1–9: select the nth pinned player. "/" focuses the search.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (/^[1-9]$/.test(e.key)) {
        const p = sortedPins[Number(e.key) - 1];
        if (p) setSelected(p.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sortedPins]);

  const current = selected !== null ? huds[selected] : undefined;
  const currentPin = pins.find((p) => p.id === selected);
  // The selected player's PT4 colour, repeated around the HUD.
  const label = currentPin && noteColor(notes[currentPin.id]?.color ?? 0);
  const limitNames = useMemo(() => new Map(limits.map((l) => [l.id, l.name])), [limits]);
  const popupGroup = POPUPS.find((g) => g.name === popup) ?? POPUPS[0];

  return (
    <div className="flex h-full flex-col lg:flex-row">
      {/* Players */}
      <aside
        className={[
          "flex shrink-0 flex-col border-b border-line lg:border-b-0 lg:border-r",
          desktop ? "bg-surface lg:w-58" : dense ? "lg:w-52" : "lg:w-72",
        ].join(" ")}
      >
        <div className={desktop ? "p-2.5" : dense ? "p-2" : "p-3"}>
          <PlayerSearch inputRef={searchRef} disabled={!connected} pinned={ids} onPick={pin} />
        </div>
        {desktop && pins.length > 0 && (
          <div className="hidden justify-between px-3.5 pb-1.5 pt-1 text-[11px] uppercase tracking-wide text-muted lg:flex">
            <span>At the table</span>
            <span className="tabular-nums">{pins.length}</span>
          </div>
        )}
        <ul
          className={[
            "flex overflow-x-auto lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-y-auto",
            dense ? "gap-0.5 px-2 pb-2" : "gap-1 px-3 pb-3",
          ].join(" ")}
        >
          {pins.length === 0 && (
            <li className="text-xs text-muted">Nobody yet.</li>
          )}
          {sortedPins.map((p, i) => (
            <PinnedPlayer
              key={p.id}
              index={i}
              player={p}
              dense={dense && !desktop}
              desktop={desktop}
              hud={huds[p.id]?.hud}
              note={notes[p.id]}
              active={p.id === selected}
              onSelect={() => setSelected(p.id)}
              onRemove={() => unpin(p.id)}
            />
          ))}
        </ul>
        {pins.length > 1 && (
          <button
            type="button"
            onClick={() => {
              setPins([]);
              setSelected(null);
            }}
            className={
              desktop
                ? "hidden border-t border-line px-3.5 py-2 text-left text-xs text-muted hover:text-foreground lg:block"
                : "hidden px-3 pb-3 text-left text-xs text-muted hover:text-foreground lg:block"
            }
          >
            Clear the table
          </button>
        )}
      </aside>

      {/* HUD */}
      <main
        className={[
          "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden",
          desktop ? "" : dense ? "p-3" : "p-3 sm:p-5",
        ].join(" ")}
      >
        {/* Filters live in a menu: the HUD keeps the space while playing. In
            the desktop window, in the bar above the HUD. */}
        {!desktop && (
          <div className={dense ? "absolute right-3 top-3 z-40" : "absolute right-3 top-3 z-40 sm:right-5 sm:top-4"}>
            <FiltersMenu filters={filters} limits={limits} onChange={setFilters} onReload={reload} />
          </div>
        )}
        {desktop && (
          <div
            className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-4"
            style={label && { backgroundColor: noteTint(label.hex, 32), borderBottomColor: label.hex, boxShadow: `inset 0 4px ${label.hex}` }}
          >
            {currentPin ? (
              <>
                <h1 className="truncate text-[15px] font-semibold tracking-tight">{currentPin.name}</h1>
                <span className={`shrink-0 text-xs ${label ? "" : "text-muted"}`}>{currentPin.site}</span>
                {current && (
                  <span className={`truncate text-xs tabular-nums ${label ? "" : "text-muted"}`}>
                    {current.hud.hands.toLocaleString()} hands
                    {current.hud.hands !== current.hud.total && ` of ${current.hud.total.toLocaleString()}`} ·{" "}
                    {describeFilters(filters, limitNames)}
                  </span>
                )}
                {(loading || (current && current.key !== key)) && (
                  <span className={`shrink-0 text-xs ${label ? "" : "text-accent"}`}>updating…</span>
                )}
              </>
            ) : (
              <span className="text-sm text-muted">HUD</span>
            )}
            <div className="relative z-40 ml-auto">
              <FiltersMenu filters={filters} limits={limits} onChange={setFilters} onReload={reload} labelled />
            </div>
          </div>
        )}
        <div className={desktop ? "flex min-h-0 flex-1 flex-col px-4 pb-4 pt-3" : "contents"}>
        <BridgeState status={status} error={error} />

        {currentPin ? (
          <section className="flex flex-col lg:min-h-0 lg:flex-1">
            <div
              className={
                desktop
                  ? "hidden"
                  : `flex flex-wrap items-baseline gap-x-3 gap-y-1 pr-12 ${label ? "rounded-md border-l-4 py-1 pl-2.5" : ""}`
              }
              style={label && { backgroundColor: noteTint(label.hex, 32), borderColor: label.hex }}
            >
              <h1 className={dense ? "text-base font-semibold tracking-tight" : "text-lg font-semibold tracking-tight"}>
                {currentPin.name}
              </h1>
              <span className={`text-xs ${label ? "" : "text-muted"}`}>{currentPin.site}</span>
              {current && (
                <span className={`text-xs ${label ? "" : "text-muted"}`}>
                  {current.hud.hands.toLocaleString()} hands
                  {current.hud.hands !== current.hud.total && ` of ${current.hud.total.toLocaleString()}`} ·{" "}
                  {describeFilters(filters, limitNames)}
                </span>
              )}
              {(loading || (current && current.key !== key)) && <span className={`text-xs ${label ? "" : "text-accent"}`}>updating…</span>}
            </div>
            {/* Two columns filling the page: the HUD (⅔, scrolls on its own) and the
                notes (⅓, full height). */}
            <div
              className={[
                "grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]",
                desktop ? "" : "mt-3",
              ].join(" ")}
            >
              <div className="min-w-0 lg:min-h-0 lg:overflow-y-auto">
                {current?.hud.error ? (
                  <p className="text-sm text-red-600">{current.hud.error}</p>
                ) : !current ? (
                  <p className="text-sm text-muted">Loading his hands…</p>
                ) : (
                  <div className={current.key !== key ? "opacity-60 transition-opacity" : undefined}>
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="min-w-0">
                        <HudPanel group={MAIN} hud={current.hud} compact onPopup={setPopup} />
                      </div>
                      {SIDE && (
                        <div className="min-w-0">
                          <HudPanel group={SIDE} hud={current.hud} compact onPopup={setPopup} />
                        </div>
                      )}
                    </div>
                    <div className="mt-4 flex gap-1 overflow-x-auto pb-1 [scrollbar-width:thin]">
                      {TABS.map(({ label, group: g }) => (
                        <button
                          key={g.name}
                          type="button"
                          onClick={() => setPopup(g.name)}
                          className={[
                            "shrink-0 rounded-md px-2.5 py-1 text-xs",
                            g.name === popupGroup?.name
                              ? "bg-accent font-medium text-white"
                              : "text-muted hover:text-foreground",
                          ].join(" ")}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {popupGroup && (
                      <div className="mt-2">
                        <HudPanel group={popupGroup} hud={current.hud} onPopup={setPopup} />
                      </div>
                    )}
                  </div>
                )}
              </div>
              {/* One box per pinned player, inactive ones hidden: a note being
                  typed survives switching players. */}
              <aside className="min-w-0 lg:min-h-0">
                {pins.map((p) => (
                  <div key={p.id} hidden={p.id !== selected} className="lg:h-full">
                    <NotesBox
                      surface={desktop}
                      player={p.id}
                      note={notes[p.id]}
                      autos={autos[p.id]}
                      onSaved={(n) => setNotes((prev) => ({ ...prev, [p.id]: n }))}
                    />
                  </div>
                ))}
              </aside>
            </div>
          </section>
        ) : (
          <p className="mt-6 text-sm text-muted">
            {pins.length ? "No player selected." : "No player at the table yet."}
          </p>
        )}
        </div>
      </main>
    </div>
  );
}

/* ------------------------------------------------------------------ parts */

function PinnedPlayer({
  index,
  player,
  dense,
  desktop = false,
  hud,
  note,
  active,
  onSelect,
  onRemove,
}: {
  index: number;
  player: Pt4Player;
  /** Name only, bigger: no stats recap. */
  dense: boolean;
  /** aderugy-desktop: name, then hands; VPIP/PFR on the right. */
  desktop?: boolean;
  hud: PlayerHud | undefined;
  note: Pt4Note | undefined;
  active: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const quick = (["VPIP", "PFR", "3Bet Preflop"] as const).map(
    (stat) => showStat({ t: "stat", stat, pos: 0 }, hud?.stats).text,
  );
  // The PT4 colour fills the row and the number's chip; the selected row is
  // stronger and outlined.
  const label = note && noteColor(note.color);
  const rowStyle = label && {
    backgroundColor: noteTint(label.hex, active ? 48 : 24),
    boxShadow: `inset 4px 0 ${label.hex}${active ? `, inset 0 0 0 2px ${label.hex}` : ""}`,
  };
  const sub = label ? "text-foreground/80" : "text-muted";
  const chip = label && (
    <span
      title={label.name}
      style={{ backgroundColor: label.hex, color: label.ink }}
      className="flex size-4.5 shrink-0 items-center justify-center self-center rounded text-[11px] font-bold leading-none"
    >
      {index < 9 ? index + 1 : ""}
    </span>
  );
  if (desktop) {
    return (
      <li
        className={[
          "group flex min-w-44 shrink-0 items-center rounded-md lg:min-w-0",
          label ? "hover:brightness-110" : active ? "bg-accent/10" : "hover:bg-inset",
        ].join(" ")}
        style={rowStyle}
      >
        <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 text-left">
          {chip ?? <span className="w-4.5 shrink-0 text-center text-[10px] text-muted">{index < 9 ? index + 1 : ""}</span>}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className={["truncate text-[13px]", active ? "font-semibold" : ""].join(" ")}>{player.name}</span>
              {note?.text && (
                <span title={note.text} className={`text-[11px] ${sub}`}>
                  ✎
                </span>
              )}
            </span>
            <span className={`block text-[11px] tabular-nums ${sub}`}>
              {hud?.error ? "error" : hud ? `${shortCount(hud.total)} hands` : "…"}
            </span>
          </span>
          <span
            className={["shrink-0 font-mono text-xs tabular-nums group-hover:hidden", label ? sub : active ? "text-accent" : "text-muted"].join(" ")}
            title="VPIP / PFR"
          >
            {hud && !hud.error ? `${quick[0]}/${quick[1]}` : ""}
          </span>
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${player.name}`}
          className="shrink-0 rounded px-2 text-muted hover:text-foreground lg:opacity-0 lg:group-hover:opacity-100 lg:focus:opacity-100"
        >
          ×
        </button>
      </li>
    );
  }
  return (
    <li
      className={[
        "group flex min-w-44 shrink-0 items-center gap-2 rounded-lg border lg:min-w-0",
        dense ? "px-2 py-1" : "px-2.5 py-1.5",
        label ? "border-transparent hover:brightness-110" : active ? "border-accent bg-accent/10" : "border-transparent hover:bg-surface",
      ].join(" ")}
      style={rowStyle}
    >
      <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
        <span className="flex items-baseline gap-1.5">
          {chip ?? (index < 9 && <span className="text-[10px] text-muted">{index + 1}</span>)}
          <span className={["truncate font-medium", dense ? "text-base leading-snug" : "text-sm"].join(" ")}>
            {player.name}
          </span>
          {note?.text && (
            <span title={note.text} className={`text-[11px] ${sub}`}>
              ✎
            </span>
          )}
        </span>
        {!dense && (
          <span className={`block font-mono text-[11px] tabular-nums ${sub}`}>
            {hud?.error ? "error" : hud ? `${quick.join(" / ")} · ${shortCount(hud.total)}` : "…"}
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${player.name}`}
        className="shrink-0 rounded px-1 text-muted hover:text-foreground lg:opacity-0 lg:group-hover:opacity-100 lg:focus:opacity-100"
      >
        ×
      </button>
    </li>
  );
}

function PlayerSearch({
  inputRef,
  disabled,
  pinned,
  onPick,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  disabled: boolean;
  pinned: number[];
  onPick: (p: Pt4Player) => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Pt4Player[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const query = q.trim();
    if (!query) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setBusy(true);
      pt4
        .search(query, ctl.signal)
        .then((r) => {
          setResults(r);
          setActive(0);
        })
        .catch(() => {})
        .finally(() => !ctl.signal.aborted && setBusy(false));
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  const pick = (p: Pt4Player | undefined) => {
    if (!p) return;
    onPick(p);
    setQ("");
    setResults([]);
  };
  const shown = q.trim() ? results : [];

  return (
    <div className="relative">
      <input
        ref={inputRef}
        value={q}
        disabled={disabled}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, shown.length - 1));
          else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
          else if (e.key === "Enter") pick(shown[active]);
          else if (e.key === "Escape") setQ("");
          else return;
          e.preventDefault();
        }}
        placeholder={disabled ? "PT4 not connected" : "Add a player…  ( / )"}
        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-accent disabled:opacity-60"
        autoComplete="off"
        spellCheck={false}
      />
      {busy && <span className="absolute right-3 top-2.5 text-xs text-muted">…</span>}
      {q.trim() && !busy && shown.length === 0 && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 rounded-lg border border-line bg-surface p-3 text-xs text-muted shadow-lg">
          No cash player matches.
        </div>
      )}
      {shown.length > 0 && (
        <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-lg">
          {shown.map((p, i) => (
            <li key={p.id}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(p)}
                className={[
                  "flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-sm",
                  i === active ? "bg-accent/10" : "",
                ].join(" ")}
              >
                <span className="truncate">{p.name}</span>
                <span className="text-[11px] text-muted">{p.site}</span>
                <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted">
                  {pinned.includes(p.id) ? "✓ " : ""}
                  {shortCount(p.hands)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A gear at the top right opening the filters; a dot when some are active. */
function FiltersMenu({
  filters,
  limits,
  onChange,
  onReload,
  labelled = false,
}: {
  filters: HudFilters;
  limits: Pt4Limit[];
  onChange: (f: HudFilters) => void;
  onReload: () => Promise<void>;
  /** "Filters" written beside the icon (aderugy-desktop's bar). */
  labelled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reloading, setReloading] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const reload = async () => {
    setReloading("busy");
    try {
      await onReload();
      setReloading("done");
    } catch {
      setReloading("failed");
    }
  };
  const ref = useRef<HTMLDivElement>(null);
  const active = filters.limits.length > 0 || filters.lastHands > 0 || filters.days > 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          setReloading("idle");
        }}
        aria-expanded={open}
        aria-label="HUD filters"
        title="Filters: stakes, last hands, last days"
        className={[
          "relative flex items-center justify-center rounded-md border text-muted hover:text-foreground",
          labelled ? "h-7 gap-1.5 px-2.5 text-xs text-foreground" : "h-8 w-8",
          open ? "border-accent text-foreground" : "border-line bg-surface",
        ].join(" ")}
      >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-4 w-4" aria-hidden>
          <path d="M3 5h9M15 5h2M3 10h3M9 10h8M3 15h7M13 15h4" strokeLinecap="round" />
          <circle cx="13.5" cy="5" r="1.6" />
          <circle cx="7.5" cy="10" r="1.6" />
          <circle cx="11.5" cy="15" r="1.6" />
        </svg>
        {labelled && "Filters"}
        {active && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent" />}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-[36rem] max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface p-3 shadow-xl">
          <Filters filters={filters} limits={limits} onChange={onChange} />
          <div className="mt-3 flex items-center gap-3 border-t border-line pt-3 text-xs">
            <button
              type="button"
              onClick={reload}
              disabled={reloading === "busy"}
              className="rounded-md border border-line px-2.5 py-1 font-medium hover:border-accent disabled:opacity-60"
            >
              {reloading === "busy" ? "Reloading…" : "Reload from PT4"}
            </button>
            <span className="text-muted">
              {reloading === "done"
                ? "Done: every HUD was read again from PT4."
                : reloading === "failed"
                  ? "Failed: is aderugy-desktop running?"
                  : "After deleting, re-importing or recalculating hands in PT4. New hands come in on their own."}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function Filters({
  filters,
  limits,
  onChange,
}: {
  filters: HudFilters;
  limits: Pt4Limit[];
  onChange: (f: HudFilters) => void;
}) {
  const toggle = (id: number) =>
    onChange({
      ...filters,
      limits: filters.limits.includes(id) ? filters.limits.filter((x) => x !== id) : [...filters.limits, id],
    });
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => onChange({ ...filters, limits: [] })}
          className={[
            "rounded-md px-2 py-1",
            filters.limits.length === 0 ? "bg-accent font-medium text-white" : "text-muted hover:text-foreground",
          ].join(" ")}
        >
          All stakes
        </button>
        {limits.map((l) => (
          <button
            key={l.id}
            type="button"
            title={`${l.hands.toLocaleString()} hands`}
            onClick={() => toggle(l.id)}
            className={[
              "rounded-md px-2 py-1",
              filters.limits.includes(l.id) ? "bg-accent font-medium text-white" : "text-muted hover:text-foreground",
            ].join(" ")}
          >
            {l.name}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-1.5 text-muted">
        Last
        <input
          type="number"
          min={0}
          step={100}
          inputMode="numeric"
          value={filters.lastHands || ""}
          placeholder="all"
          onChange={(e) => onChange({ ...filters, lastHands: num(e.target.value) })}
          className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-foreground tabular-nums outline-none focus:border-accent"
        />
        hands
      </label>
      <label className="flex items-center gap-1.5 text-muted">
        Last
        <input
          type="number"
          min={0}
          inputMode="numeric"
          value={filters.days || ""}
          placeholder="all"
          onChange={(e) => onChange({ ...filters, days: num(e.target.value) })}
          className="w-16 rounded-md border border-line bg-surface px-2 py-1 text-foreground tabular-nums outline-none focus:border-accent"
        />
        days
      </label>
      {(filters.limits.length > 0 || filters.lastHands > 0 || filters.days > 0) && (
        <button type="button" onClick={() => onChange(NO_FILTERS)} className="text-muted hover:text-foreground">
          Reset
        </button>
      )}
    </div>
  );
}

function BridgeState({ status, error }: { status: Pt4Status | null; error: string | null }) {
  if (status?.connected) return null;
  let msg: string;
  if (!status) msg = error ?? "Connecting to aderugy-desktop…";
  else if (!status.configured)
    msg = "aderugy-desktop has no PokerTracker 4 database set. Open its status page (http://127.0.0.1:7878) → Settings.";
  else msg = `aderugy-desktop can't reach the PT4 database: ${status.error ?? "unknown error"}`;
  return <p className="mb-4 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-muted">{msg}</p>;
}
