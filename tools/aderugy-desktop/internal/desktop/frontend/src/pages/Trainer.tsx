import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StrategyGrid } from "@/components/poker/StrategyGrid";
import { BoardCards } from "@/components/poker/trainer/Cards";
import { GRADE_STYLES } from "@/components/poker/trainer/grades";
import { ActionRow, BandBar, EndBanner, fmt, HandLine, ReplayBar } from "@/components/poker/trainer/parts";
import { PokerTable } from "@/components/poker/trainer/PokerTable";
import { Segmented } from "@/components/poker/ui";
import { comboCards } from "@/lib/solver/cards";
import { desktopApp, type PioFileEntry } from "@/lib/solver/desktopApp";
import { totalPot } from "@/lib/solver/gameState";
import { pioWeights } from "@/lib/solver/pio";
import { STREET_LABELS } from "@/lib/solver/types";
import { framesAfter, type Frame } from "@/lib/trainer/replay";
import { sceneFromState } from "@/lib/trainer/scene";
import { normalize } from "@/lib/trainer/score";
import { GRADE_LABELS } from "@/lib/trainer/types";
import { load, store } from "../api";
import {
  accuracy,
  addMember,
  addToStats,
  answerTally,
  type Ask,
  avgLoss,
  baseName,
  covered,
  evLoss,
  expand,
  fileBag,
  grade,
  type Group,
  handTally,
  heroHand,
  newGroup,
  NO_STATS,
  NO_TALLY,
  parseGroups,
  parseStats,
  type PioHand,
  playOn,
  seatsOf,
  type Source,
  startHand,
  sumTally,
  type Tally,
} from "../pioTrainer";
import { cx, typing, useLocal } from "./pioShared";
import { errText, SearchIcon } from "./pio/common";

const GROUPS_KEY = "aderugy-desktop.trainer.groups";
const CURRENT_KEY = "aderugy-desktop.trainer.group";
const DIR_KEY = "aderugy-desktop.trainer.dir";
const statsKey = (id: string) => `aderugy-desktop.trainer.stats:${id}`;

const SOURCE: Source = {
  tree: desktopApp.tree,
  node: desktopApp.node,
  // Rivers a no_rivers save lacks are re-solved on the fly.
  decision: (file, id) => desktopApp.decision(file, id, true),
  handOrder: desktopApp.handOrder,
};

/** Opens the Pio page on a node of a save. */
export type OpenPio = (file: string, id: string, hand: string) => void;

const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x)}%`);
const loss = (x: number | null) => (x == null ? "—" : x.toFixed(2));

/**
 * Training on PioSOLVER saves: groups of saves and folders on the left; a
 * group's saves and options, or the drill once started, on the right. Groups
 * and results stay on this computer (localStorage), like the saves.
 */
export function TrainerPage({ active, onOpenPio }: { active: boolean; onOpenPio: OpenPio }) {
  const [groups, setGroups] = useLocal<Group[]>(GROUPS_KEY, [], parseGroups);
  const [currentId, setCurrentId] = useState<string | null>(() => load(CURRENT_KEY, null));
  const [drill, setDrill] = useState<{ group: Group; files: string[]; notice: string | null } | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const group = groups.find((g) => g.id === currentId) ?? groups[0] ?? null;

  const select = (id: string) => {
    setCurrentId(id);
    store(CURRENT_KEY, id);
    setError(null);
  };
  const add = () => {
    let n = groups.length + 1;
    while (groups.some((g) => g.name === `Group ${n}`)) n++;
    const g = newGroup(`Group ${n}`);
    setGroups([...groups, g]);
    select(g.id);
  };
  const change = (g: Group) => setGroups(groups.map((x) => (x.id === g.id ? g : x)));
  const remove = (g: Group) => {
    setGroups(groups.filter((x) => x.id !== g.id));
    try {
      localStorage.removeItem(statsKey(g.id));
    } catch {
      /* storage off: nothing kept either */
    }
  };

  const start = async (g: Group) => {
    setStarting(true);
    setError(null);
    try {
      const { files, missing } = await expand(g.members, desktopApp.files);
      if (files.length === 0) setError(missing.length ? `Folder not found: ${missing.join(", ")}` : "No save in this group");
      else setDrill({ group: g, files, notice: missing.length ? `Folder not found: ${missing.join(", ")}` : null });
    } catch (e) {
      setError(errText(e));
    } finally {
      setStarting(false);
    }
  };

  if (drill) return <Drill active={active} {...drill} onEnd={() => setDrill(null)} onOpenPio={onOpenPio} />;

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-60 shrink-0 flex-col border-r border-line">
        <div className="flex items-center justify-between border-b border-line px-3 py-2 text-xs">
          <span className="font-medium">Groups</span>
          <button type="button" onClick={add} title="New group of saves" className="rounded-md border border-line px-2 py-0.5 hover:border-accent hover:text-accent">
            + New
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {groups.map((g) => (
            <li key={g.id}>
              <GroupRow group={g} current={g === group} onClick={() => select(g.id)} />
            </li>
          ))}
        </ul>
      </aside>
      <main className="min-h-0 min-w-0 flex-1">
        {group ? (
          <GroupView
            key={group.id}
            group={group}
            active={active}
            starting={starting}
            error={error}
            onChange={change}
            onDelete={() => remove(group)}
            onStart={() => void start(group)}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted">
            Put saves in a group, then play them.
            <button type="button" onClick={add} className="rounded-md bg-accent px-4 py-2 font-medium text-white">
              New group
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

function GroupRow({ group, current, onClick }: { group: Group; current: boolean; onClick: () => void }) {
  const [stats] = useLocal(statsKey(group.id), NO_STATS, parseStats);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current}
      className={cx("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm", current ? "bg-accent/15 font-medium" : "hover:bg-inset")}
    >
      <span className="min-w-0 flex-1 truncate">{group.name}</span>
      <span className="text-xs font-normal tabular-nums text-muted" title="Correct answers">
        {stats.total.decisions ? pct(accuracy(stats.total)) : ""}
      </span>
    </button>
  );
}

/* ---------------------------------------------------------- group editor */

function GroupView({
  group,
  active,
  starting,
  error,
  onChange,
  onDelete,
  onStart,
}: {
  group: Group;
  active: boolean;
  starting: boolean;
  error: string | null;
  onChange: (g: Group) => void;
  onDelete: () => void;
  onStart: () => void;
}) {
  const [stats] = useLocal(statsKey(group.id), NO_STATS, parseStats);
  const [sure, setSure] = useState(false);
  // The players' seats when every save of the group names the same two.
  const seats = useMemo(() => {
    const all = group.members.map((m) => seatsOf(m.path));
    const [first] = all;
    return first?.known && all.every((s) => s.known && s.seats.OOP === first.seats.OOP && s.seats.IP === first.seats.IP) ? first.seats : null;
  }, [group.members]);
  // A folder's results: every save played below it.
  const tallyOf = (path: string, dir: boolean): Tally =>
    dir
      ? Object.entries(stats.files).reduce((a, [f, t]) => (f.startsWith(`${path}/`) ? sumTally(a, t) : a), NO_TALLY)
      : (stats.files[path] ?? NO_TALLY);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <input
          value={group.name}
          onChange={(e) => onChange({ ...group, name: e.target.value })}
          aria-label="Group name"
          className="w-56 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-base font-semibold outline-none hover:border-line focus:border-accent"
        />
        <Option label="Hero">
          <Segmented
            size="sm"
            value={group.hero}
            onChange={(hero) => onChange({ ...group, hero })}
            options={[
              { id: "both", label: "Both" },
              { id: "OOP", label: seats?.OOP ?? "OOP" },
              { id: "IP", label: seats?.IP ?? "IP" },
            ]}
          />
        </Option>
        <Option label="Hand" title="Play to the end, or stop when the first street is over">
          <Segmented
            size="sm"
            value={group.oneStreet ? "street" : "full"}
            onChange={(v) => onChange({ ...group, oneStreet: v === "street" })}
            options={[
              { id: "full", label: "Full" },
              { id: "street", label: "1 street" },
            ]}
          />
        </Option>
        <Option label="Result" title="Show the solution after each decision, or once the hand is over">
          <Segmented
            size="sm"
            value={group.feedback}
            onChange={(feedback) => onChange({ ...group, feedback })}
            options={[
              { id: "each", label: "Each" },
              { id: "hand_end", label: "End" },
            ]}
          />
        </Option>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => (sure ? onDelete() : setSure(true))}
            onBlur={() => setSure(false)}
            title="Delete the group and its results (the saves stay)"
            className={cx("rounded-md border px-2.5 py-1.5 text-xs", sure ? "border-red-500 text-red-500" : "border-line text-muted hover:text-foreground")}
          >
            {sure ? "Delete?" : "Delete"}
          </button>
          <button
            type="button"
            disabled={group.members.length === 0 || starting}
            onClick={onStart}
            className="rounded-md bg-accent px-5 py-1.5 text-sm font-medium text-white disabled:opacity-40"
          >
            {starting ? "Loading…" : "▶ Train"}
          </button>
        </div>
        {error && <p className="w-full text-xs text-red-500">{error}</p>}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_17rem]">
        <section className="flex min-h-0 flex-col border-r border-line">
          <Head>In the group</Head>
          <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {group.members.length === 0 && <li className="px-2 py-1 text-xs text-muted">Add saves or whole folders with +</li>}
            {group.members.map((m) => {
              const t = tallyOf(m.path, m.kind === "dir");
              const parent = m.path.split("/").slice(0, -1).join(" / ");
              return (
                <li key={m.path} className="group flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-inset">
                  <Kind kind={m.kind} />
                  <span className="min-w-0 flex-1 truncate" title={m.path}>
                    {baseName(m.path)}
                    {parent && <span className="ml-2 text-xs text-muted">{parent}</span>}
                  </span>
                  {t.decisions > 0 && (
                    <span className="shrink-0 text-xs tabular-nums text-muted" title={`${t.correct} / ${t.decisions} correct · ${loss(avgLoss(t))} bb lost per decision`}>
                      {pct(accuracy(t))}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${baseName(m.path)}`}
                    title="Remove"
                    onClick={() => onChange({ ...group, members: group.members.filter((x) => x !== m) })}
                    className="shrink-0 px-1 text-muted hover:text-red-500"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        <SavePicker active={active} group={group} onChange={onChange} />
        <section className="flex min-h-0 flex-col">
          <Head>Results</Head>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            <TallyLines t={stats.total} />
            {stats.sessions.length > 0 && (
              <table className="w-full text-xs tabular-nums">
                <thead className="text-muted">
                  <tr>
                    <th className="py-1 text-left font-normal">Session</th>
                    <th className="text-right font-normal">Hands</th>
                    <th className="text-right font-normal">Correct</th>
                    <th className="text-right font-normal" title="bb lost per decision">
                      EV lost
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {stats.sessions.map((s) => (
                    <tr key={s.id} className="border-t border-line">
                      <td className="py-1">{new Date(s.at).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
                      <td className="text-right">{s.tally.hands}</td>
                      <td className="text-right">{pct(accuracy(s.tally))}</td>
                      <td className="text-right">{loss(avgLoss(s.tally))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function Option({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted" title={title}>
      {label}
      {children}
    </div>
  );
}

const Head = ({ children }: { children: React.ReactNode }) => (
  <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-3 text-xs font-medium">{children}</div>
);

const Kind = ({ kind }: { kind: "dir" | "cfr" }) => <span className="w-4 shrink-0 text-center text-xs text-muted">{kind === "dir" ? "▸" : "◆"}</span>;

function TallyLines({ t }: { t: Tally }) {
  const rows: [string, string][] = [
    ["Hands", String(t.hands)],
    ["Perfect", t.hands ? pct((100 * t.perfect) / t.hands) : "—"],
    ["Correct", pct(accuracy(t))],
    ["Blunders", String(t.blunders)],
    ["bb lost / decision", loss(avgLoss(t))],
  ];
  return (
    <dl className="space-y-1 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between">
          <dt className="text-muted">{k}</dt>
          <dd className="font-semibold tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The solves folder, with a + on every save and folder. */
function SavePicker({ active, group, onChange }: { active: boolean; group: Group; onChange: (g: Group) => void }) {
  const [dir, setDirState] = useState<string>(() => load(DIR_KEY, ""));
  const [entries, setEntries] = useState<PioFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const setDir = useCallback((d: string) => {
    setDirState(d);
    store(DIR_KEY, d);
    setFilter("");
  }, []);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    desktopApp
      .files(dir)
      .then((r) => !stop && (setEntries(r.entries), setError(null)))
      .catch((e) => {
        if (stop) return;
        setEntries([]);
        setError(errText(e));
        if (dir) setDir("");
      });
    return () => {
      stop = true;
    };
  }, [active, dir, setDir]);
  const parts = dir ? dir.split("/") : [];
  const q = filter.trim().toLowerCase();
  const shown = q ? entries?.filter((e) => e.name.toLowerCase().includes(q)) : entries;
  const toggle = (e: { path: string; kind: "dir" | "cfr" }) => {
    const members = covered(group.members, e.path) === "own" ? group.members.filter((m) => m.path !== e.path) : addMember(group.members, { kind: e.kind, path: e.path });
    onChange({ ...group, members });
  };
  const button = (e: { path: string; kind: "dir" | "cfr" }, name: string) => {
    const state = covered(group.members, e.path);
    return (
      <button
        type="button"
        disabled={state === "folder"}
        onClick={() => toggle(e)}
        aria-label={`${state ? "Remove" : "Add"} ${name}`}
        title={state === "folder" ? "In the group with its folder" : state ? "Remove" : e.kind === "dir" ? "Add every save of this folder, new ones included" : "Add"}
        className={cx(
          "flex size-5 shrink-0 items-center justify-center rounded border text-xs",
          state ? "border-accent bg-accent text-white disabled:opacity-50" : "border-line text-muted hover:border-accent hover:text-accent",
        )}
      >
        {state ? "✓" : "+"}
      </button>
    );
  };
  return (
    <section className="flex min-h-0 flex-col border-r border-line">
      <Head>
        <button type="button" onClick={() => setDir("")} className="hover:text-accent">
          Solves
        </button>
        {parts.map((p, i) => (
          <span key={i} className="flex min-w-0 items-center gap-1 font-normal">
            <span className="text-muted">/</span>
            <button type="button" onClick={() => setDir(parts.slice(0, i + 1).join("/"))} className="truncate hover:text-accent">
              {p}
            </button>
          </span>
        ))}
        {dir && <span className="ml-auto">{button({ path: dir, kind: "dir" }, "this folder")}</span>}
      </Head>
      <div className="border-b border-line px-2 py-1.5">
        <label className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-muted focus-within:border-accent">
          <SearchIcon />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search" className="w-full bg-transparent text-xs text-foreground outline-none" />
        </label>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && <li className="px-2 py-1 text-xs text-red-500">{error}</li>}
        {entries === null && <li className="px-2 py-1 text-xs text-muted">Loading…</li>}
        {shown?.map((e) => (
          <li key={e.path} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-inset">
            <button type="button" onClick={() => (e.kind === "dir" ? setDir(e.path) : toggle(e))} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <Kind kind={e.kind} />
              <span className="truncate">{baseName(e.name)}</span>
            </button>
            {button(e, baseName(e.name))}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ----------------------------------------------------------------- drill */

/**
 * `loading`: the solver is being read. `replay`: the table plays out what
 * happened. `deciding`: hero must act. `feedback`: the answer's result.
 * `over`: the hand is finished.
 */
type View = "loading" | "replay" | "deciding" | "feedback" | "over";

type Replay = { frames: Frame[]; i: number; then: () => void };

/** Saves tried in a row before giving up on dealing a hand. */
const TRIES = 5;

function Drill({
  active,
  group,
  files,
  notice,
  onEnd,
  onOpenPio,
}: {
  active: boolean;
  group: Group;
  files: string[];
  notice: string | null;
  onEnd: () => void;
  onOpenPio: OpenPio;
}) {
  const [stats, setStats] = useLocal(statsKey(group.id), NO_STATS, parseStats);
  const statsRef = useRef(stats);
  const [session] = useState(() => ({ id: crypto.randomUUID(), at: new Date().toISOString() }));
  const [hand, setHand] = useState<PioHand | null>(null);
  const [view, setView] = useState<View>("loading");
  const [replay, setReplay] = useState<Replay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string | null>(notice);
  /** The decision looked at in the panel (null: the last one). */
  const [picked, setPicked] = useState<number | null>(null);
  const opts = useMemo(() => ({ oneStreet: group.oneStreet }), [group.oneStreet]);

  const alive = useRef(true);
  const bag = useRef<(() => string | null) | null>(null);
  /** The next hand, dealt while this one is being reviewed. */
  const upcoming = useRef<Promise<PioHand> | null>(null);
  /** The rest of the hand after the last answer. */
  const rest = useRef<Promise<PioHand> | null>(null);
  /** What to do again after an error. */
  const again = useRef<() => void>(() => {});
  const replayRef = useRef<Replay | null>(null);

  const record = useCallback(
    (file: string, t: Tally) => {
      statsRef.current = addToStats(statsRef.current, session, file, t);
      setStats(statsRef.current);
    },
    [session, setStats],
  );

  const dealOne = useCallback(async (): Promise<PioHand> => {
    bag.current ??= fileBag(files);
    let why: unknown = null;
    for (let i = 0; i < Math.min(TRIES, files.length); i++) {
      const file = bag.current();
      if (!file) break;
      try {
        return await startHand(SOURCE, file, group.hero, opts);
      } catch (e) {
        why = e;
        // A solver that is off or busy fails for every save: say it at once.
        const code = (e as { code?: string }).code;
        if (code && !["not_found", "not_cfr", "forbidden_path", "solver_error"].includes(code)) throw e;
        if (alive.current) setSkipped(`${baseName(file)}: ${errText(e)}`);
      }
    }
    throw why ?? new Error("No save to play");
  }, [files, group.hero, opts]);

  const prepare = useCallback(() => {
    if (upcoming.current) return;
    upcoming.current = dealOne();
    // Handled when it is dealt.
    upcoming.current.catch(() => {});
  }, [dealOne]);

  const play = useCallback((frames: Frame[], then: () => void) => {
    const r = frames.length ? { frames, i: 0, then } : null;
    replayRef.current = r;
    setReplay(r);
    if (r) setView("replay");
    else then();
  }, []);

  const finishReplay = useCallback(() => {
    const r = replayRef.current;
    if (!r) return;
    replayRef.current = null;
    setReplay(null);
    r.then();
  }, []);

  useEffect(() => {
    if (!replay) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(
      () => {
        if (replayRef.current !== replay) return;
        if (replay.i + 1 < replay.frames.length) {
          const next = { ...replay, i: replay.i + 1 };
          replayRef.current = next;
          setReplay(next);
        } else finishReplay();
      },
      replay.frames[replay.i].ms * (reduce ? 0.5 : 1),
    );
    return () => window.clearTimeout(t);
  }, [replay, finishReplay]);

  /** Shows a hand that moved: what happened since `from`, then hero's turn or the end. */
  const show = useCallback(
    (h: PioHand, from: number) => {
      setHand(h);
      if (h.end) {
        record(h.table.file, handTally(h));
        prepare();
      }
      play(framesAfter(h, from), () => setView(h.end ? "over" : "deciding"));
    },
    [play, prepare, record],
  );

  const deal = useCallback(() => {
    setError(null);
    setPicked(null);
    setView("loading");
    prepare();
    const p = upcoming.current!;
    void p
      .then((h) => {
        if (!alive.current || upcoming.current !== p) return;
        upcoming.current = null;
        show(h, -1);
      })
      .catch((e) => {
        if (!alive.current || upcoming.current !== p) return;
        upcoming.current = null;
        again.current = deal;
        setError(errText(e));
      });
  }, [prepare, show]);

  const goOn = useCallback(
    (h: PioHand) => {
      setError(null);
      setPicked(null);
      setView("loading");
      const p = (rest.current ??= playOn(SOURCE, h, opts));
      void p
        .then((next) => {
          if (!alive.current || rest.current !== p) return;
          rest.current = null;
          show(next, next.decisions.length - 1);
        })
        .catch((e) => {
          if (!alive.current || rest.current !== p) return;
          rest.current = null;
          again.current = () => goOn(h);
          setError(errText(e));
        });
    },
    [opts, show],
  );

  const begun = useRef(false);
  useEffect(() => {
    alive.current = true;
    if (!begun.current) {
      begun.current = true;
      deal();
    }
    return () => {
      alive.current = false;
    };
  }, [deal]);

  const choose = useCallback(
    (i: number) => {
      if (view !== "deciding" || !hand?.pending || !hand.pending.actions[i]) return;
      const h = grade(hand, i);
      record(h.table.file, answerTally(h.decisions[h.decisions.length - 1]));
      setHand(h);
      // Read the rest while the result is on screen.
      rest.current = playOn(SOURCE, h, opts);
      rest.current.catch(() => {});
      if (group.feedback === "each") setView("feedback");
      else goOn(h);
    },
    [view, hand, group.feedback, goOn, opts, record],
  );

  const proceed = useCallback(() => {
    if (error) again.current();
    else if (view === "replay") finishReplay();
    else if (view === "feedback" && hand) goOn(hand);
    else if (view === "over") deal();
  }, [error, view, hand, finishReplay, goOn, deal]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && view === "deciding") {
        e.preventDefault();
        choose(n - 1);
      } else if (e.key === " " || e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault();
        if (!e.repeat) proceed();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, view, choose, proceed]);

  const frame = replay ? replay.frames[replay.i] : null;
  const last = hand?.decisions[hand.decisions.length - 1];
  const asked = view === "deciding" ? hand?.pending : view === "feedback" ? last : null;
  const scene = useMemo(
    () =>
      hand &&
      sceneFromState({
        state: frame ? frame.state : asked ? asked.state : hand.state,
        heroSeat: hand.heroSeat,
        villainSeat: hand.villainSeat,
        stackBb: hand.table.stack / 10,
        heroActions: !frame && asked ? asked.actions : [],
      }),
    [hand, frame, asked],
  );

  const mine = stats.sessions.find((s) => s.id === session.id)?.tally ?? NO_TALLY;
  const over = view === "over";
  // The solution shows after the answer, or once the hand is over: never before.
  const solved = !!hand && (group.feedback === "each" ? hand.decisions.length > 0 : over);
  const index = hand ? Math.min(picked ?? hand.decisions.length - 1, hand.decisions.length - 1) : -1;
  const shown = solved ? hand?.decisions[index] : undefined;
  const terminal = frame ? frame.state.terminal : over ? hand?.state.terminal : null;
  const ended = !!hand?.end && (over || !!frame?.end);
  const villain = ended && (hand.end!.reason === "showdown" || hand.end!.reason === "allin") ? hand.villainCombo : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-5 border-b border-line px-4 text-xs">
        <span className="font-semibold">{group.name}</span>
        <Figure label="Hands" value={String(mine.hands)} />
        <Figure label="Correct" value={pct(accuracy(mine))} title={`${mine.correct} / ${mine.decisions}`} />
        <Figure label="Blunders" value={String(mine.blunders)} />
        <Figure label="EV lost" value={loss(avgLoss(mine))} title="bb per decision, against the best action of each combo" />
        {skipped && (
          <button type="button" onClick={() => setSkipped(null)} title="Dismiss" className="min-w-0 truncate text-amber-600">
            {skipped}
          </button>
        )}
        <button type="button" onClick={onEnd} className="ml-auto shrink-0 rounded-md border border-line px-3 py-1 hover:border-red-500 hover:text-red-500">
          End
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col justify-center gap-3 overflow-y-auto p-4">
          {hand && scene && (
            <>
              <div className="mx-auto flex w-full max-w-3xl items-center justify-between text-xs text-muted">
                <span className="truncate" title={hand.table.file}>
                  {baseName(hand.table.file)}
                </span>
                <span className="shrink-0">
                  {hand.heroSeat} vs {hand.villainSeat}
                </span>
              </div>
              <div onClick={frame ? finishReplay : undefined}>
                <PokerTable
                  scene={scene}
                  combo={hand.combo}
                  villainCombo={villain}
                  handKey={hand.id}
                  bubble={frame?.bubble ?? null}
                  sweep={frame?.sweep ?? false}
                  dealt={frame?.dealt ?? []}
                  toAct={frame ? (frame.end ? null : frame.state.toAct) : view === "deciding" ? hand.heroSeat : null}
                  winner={ended && terminal?.kind === "fold" ? terminal.winner : null}
                />
              </div>
            </>
          )}
          <div className="mx-auto mt-2 min-h-[3.75rem] w-full max-w-3xl">
            {error ? (
              <div className="flex items-center gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">{error}</span>
                <button type="button" onClick={proceed} className="rounded-md border border-line px-2 py-0.5 text-xs hover:bg-inset">
                  Retry
                </button>
              </div>
            ) : frame && replay ? (
              <ReplayBar frame={frame} index={replay.i} count={replay.frames.length} onSkip={finishReplay} />
            ) : asked && scene ? (
              <ActionRow decision={asked} scene={scene} answered={view === "feedback"} onChoose={choose} />
            ) : over && hand ? (
              <EndBanner hand={hand} />
            ) : (
              <p className="py-4 text-center text-xs text-muted">{hand ? "Solver…" : "Loading the save…"}</p>
            )}
          </div>
        </main>

        <aside className="flex w-[25rem] shrink-0 flex-col border-l border-line">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {hand && <HandLine hand={frame ? { ...hand, state: frame.state } : hand} />}
            {hand && solved && hand.decisions.length > 1 && (
              <div className="flex flex-wrap gap-1">
                {hand.decisions.map((d, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setPicked(i)}
                    aria-pressed={i === index}
                    title={d.scored ? GRADE_LABELS[d.scored.grade] : ""}
                    className={cx("rounded-md border px-2 py-0.5 text-xs", i === index ? "border-accent font-semibold" : "border-line text-muted hover:text-foreground")}
                  >
                    <span className={cx("mr-1.5 inline-block size-2 rounded-full", d.scored && GRADE_STYLES[d.scored.grade])} />
                    {STREET_LABELS[d.state.street]}
                  </button>
                ))}
              </div>
            )}
            {hand && shown && <Solution hand={hand} d={shown} onOpenPio={onOpenPio} />}
          </div>
          {(view === "feedback" || over) && !error && (
            <div className="border-t border-line p-3">
              <button type="button" onClick={proceed} title="Space" className="w-full rounded-lg bg-accent py-2 text-sm font-medium text-white">
                {over ? "Next hand" : "Continue"}
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Figure({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className="shrink-0" title={title}>
      <span className="text-muted">{label}</span> <b className="tabular-nums">{value}</b>
    </span>
  );
}

/** What the solver does with hero's combo at a decision answered, and with the whole range. */
function Solution({ hand, d, onOpenPio }: { hand: PioHand; d: Ask; onOpenPio: OpenPio }) {
  const [hover, setHover] = useState<number | null>(null);
  const weights = useMemo(() => {
    const w = pioWeights(d.data, hand.table.handOrder, d.state.board);
    // Deep in the tree every hand is only partly there: the most present one fills its cell.
    const top = Math.max(0, ...Object.values(w.hands).map((v) => v.reduce((x, y) => x + y, 0)));
    const k = top > 0 ? 100 / top : 1;
    const scale = (r: Record<string, number[]>) => Object.fromEntries(Object.entries(r).map(([h, v]) => [h, v.map((x) => x * k)]));
    return { hands: scale(w.hands), combos: scale(w.combos) };
  }, [d, hand.table.handOrder]);
  const scored = d.scored;
  if (!scored) return null;
  const freqs = normalize(d.vector) ?? [];
  const lost = evLoss(d);
  const cls = heroHand(hand);
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2 text-sm">
        <span className={cx("rounded px-1.5 py-0.5 text-xs font-semibold", GRADE_STYLES[scored.grade])}>{GRADE_LABELS[scored.grade]}</span>
        {hand.combo && <BoardCards cards={[...comboCards(hand.combo)]} size="xs" />}
        {lost != null && (
          <span className="tabular-nums text-muted" title={`Against the best action · pot ${fmt(totalPot(d.state))} bb`}>
            {lost < 0.005 ? "no EV lost" : `−${lost.toFixed(2)} bb`}
          </span>
        )}
        <button
          type="button"
          onClick={() => onOpenPio(hand.table.file, d.nodeId, cls)}
          title="Study this decision in the Pio page"
          className="ml-auto rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-foreground"
        >
          Pio ↗
        </button>
      </div>
      <BandBar vector={d.vector} colors={d.actions.map((a) => a.color)} labels={d.actions.map((a) => a.label)} rng={d.rng} />
      <table className="w-full text-xs tabular-nums">
        <thead className="text-muted">
          <tr>
            <th />
            <th className="text-right font-normal">Freq</th>
            <th className="text-right font-normal">EV (bb)</th>
          </tr>
        </thead>
        <tbody onPointerLeave={() => setHover(null)}>
          {d.actions.map((a, i) => (
            <tr key={a.id} onPointerEnter={() => setHover(i)} className={i === scored.expectedIndex ? "font-semibold" : ""}>
              <td className="py-0.5">
                <span className="mr-1.5 inline-block size-2.5 rounded-sm align-middle" style={{ backgroundColor: a.color }} />
                {a.label}
                {i === d.chosenIndex && <span className={cx("ml-1.5 font-normal", i === scored.expectedIndex ? "text-emerald-600" : "text-red-500")}>you</span>}
              </td>
              <td className="text-right">{fmt(Math.round((freqs[i] ?? 0) * 10) / 10)}%</td>
              <td className="text-right">{loss(d.evs[i])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="[&_.aspect-square]:text-[10px]">
        <StrategyGrid actions={d.actions} weights={weights} dead={new Set(d.state.board)} hovered={cls} isolate={hover} />
      </div>
    </div>
  );
}
