import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "@/components/poker/ui";
import { desktopApp, type PioFileEntry } from "@/lib/solver/desktopApp";
import { encodePack, makePack } from "@/lib/trainer/pack";
import { api, load, store } from "../api";
import {
  accuracy,
  addMember,
  avgLoss,
  baseName,
  covered,
  expand,
  type Group,
  newGroup,
  NO_STATS,
  NO_TALLY,
  parseGroups,
  parseStats,
  seatsOf,
  sumTally,
  TABLES,
  type Tally,
} from "../pioTrainer";
import { cx, useLocal } from "./pioShared";
import { errText, SearchIcon } from "./pio/common";
import { type Deck, Drill, loss, type OpenPio, pct, SOURCE, statsKey } from "./TrainerDrill";
import { SpotsView, useSpots } from "./TrainerTags";

const GROUPS_KEY = "aderugy-desktop.trainer.groups";
const CURRENT_KEY = "aderugy-desktop.trainer.group";
const DIR_KEY = "aderugy-desktop.trainer.dir";

/** Hands dealt for the phone at once. */
const PACK_HANDS = 200;

/** Hands being dealt for the phone or how it went. */
type Sending = { group: string; done: number } | { group: string; text: string; failed: boolean };

/**
 * Training on PioSOLVER saves: groups of saves and folders on the left; a
 * group's saves and options, or the drill once started, on the right. Groups
 * and results stay on this computer (localStorage), like the saves.
 */
export function TrainerPage({ active, onOpenPio }: { active: boolean; onOpenPio: OpenPio }) {
  const [groups, setGroups] = useLocal<Group[]>(GROUPS_KEY, [], parseGroups);
  const [currentId, setCurrentId] = useState<string | null>(() => load(CURRENT_KEY, null));
  const [drill, setDrill] = useState<{ group: Group; deck: Deck; notice: string | null } | null>(null);
  const [tagged, setTagged] = useState(false);
  const [spots] = useSpots();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<Sending | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const group = groups.find((g) => g.id === currentId) ?? groups[0] ?? null;

  const select = (id: string) => {
    setTagged(false);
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
      else setDrill({ group: g, deck: { files }, notice: missing.length ? `Folder not found: ${missing.join(", ")}` : null });
    } catch (e) {
      setError(errText(e));
    } finally {
      setStarting(false);
    }
  };

  /** Deals hands on the group's saves and sends them to the account. */
  const send = async (g: Group) => {
    const c = new AbortController();
    stop.current = c;
    setSending({ group: g.id, done: 0 });
    try {
      // Signed out: said now, not once the hands are dealt.
      if (!(await api.account()).signedIn) throw new Error("Sign in to aderugy.fr (Settings) to send hands to your phone");
      const { files } = await expand(g.members, desktopApp.files);
      const skipped = new Set<string>();
      const pack = await makePack(SOURCE, files, {
        hero: g.hero,
        streets: g.streets === "one" ? "one" : "turn",
        count: PACK_HANDS,
        signal: c.signal,
        onHand: (done) => setSending({ group: g.id, done }),
        onSkip: (f) => skipped.add(baseName(f)),
      });
      if (!pack.hands.length) throw new Error(files.length ? `No save could be read: ${[...skipped].slice(0, 3).join(", ")}` : "No save in this group");
      const row = await api.savePack(g.id, g.name, pack.hands.length, await encodePack(pack));
      const left = skipped.size ? ` · skipped ${[...skipped].slice(0, 3).join(", ")}${skipped.size > 3 ? "…" : ""}` : "";
      setSending({ group: g.id, text: `On your phone: aderugy.fr/poker/trainers · ${pack.hands.length} hands, ${Math.round(row.bytes / 1000)} KB${left}`, failed: false });
    } catch (e) {
      setSending(c.signal.aborted ? null : { group: g.id, text: errText(e), failed: true });
    } finally {
      stop.current = null;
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
              <GroupRow group={g} current={g === group && !tagged} onClick={() => select(g.id)} />
            </li>
          ))}
        </ul>
        <div className="border-t border-line p-1.5">
          <button
            type="button"
            onClick={() => setTagged(true)}
            aria-current={tagged}
            className={cx("flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm", tagged ? "bg-accent/15 font-medium" : "hover:bg-inset")}
          >
            <span className="flex-1">Tagged spots</span>
            <span className="text-xs font-normal tabular-nums text-muted">{spots.length || ""}</span>
          </button>
        </div>
      </aside>
      <main className="min-h-0 min-w-0 flex-1">
        {tagged ? (
          <SpotsView onOpenPio={onOpenPio} onTrain={(list, hand) => setDrill({ group: { ...newGroup("Tagged spots"), id: "tagged" }, deck: { spots: list, hand }, notice: null })} />
        ) : group ? (
          <GroupView
            key={group.id}
            group={group}
            active={active}
            starting={starting}
            error={error}
            onChange={change}
            onDelete={() => remove(group)}
            onStart={() => void start(group)}
            sending={sending}
            onSend={() => void send(group)}
            onStopSend={() => stop.current?.abort()}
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
  sending,
  onSend,
  onStopSend,
}: {
  group: Group;
  active: boolean;
  starting: boolean;
  error: string | null;
  onChange: (g: Group) => void;
  onDelete: () => void;
  onStart: () => void;
  sending: Sending | null;
  onSend: () => void;
  onStopSend: () => void;
}) {
  const [stats] = useLocal(statsKey(group.id), NO_STATS, parseStats);
  const [sure, setSure] = useState(false);
  // The solver deals for the phone: one group at a time, and no drill meanwhile.
  const dealing = sending && "done" in sending ? sending : null;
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
        <Option label="Hand" title="Play to the end, stop before the river, or when the first street is over">
          <Segmented
            size="sm"
            value={group.streets}
            onChange={(streets) => onChange({ ...group, streets })}
            options={[
              { id: "all", label: "Full" },
              { id: "turn", label: "Flop + turn" },
              { id: "one", label: "1 street" },
            ]}
          />
        </Option>
        <Option label="Tables" title="Tables played at once">
          <Segmented
            size="sm"
            value={String(group.tables)}
            onChange={(n) => onChange({ ...group, tables: Number(n) })}
            options={TABLES.map((n) => ({ id: String(n), label: String(n) }))}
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
          {dealing ? (
            <button
              type="button"
              onClick={onStopSend}
              title="Stop: nothing is sent"
              className="rounded-md border border-line px-2.5 py-1.5 text-xs tabular-nums hover:border-red-500 hover:text-red-500"
            >
              Dealing {dealing.done} / {PACK_HANDS} ×
            </button>
          ) : (
            <button
              type="button"
              disabled={group.members.length === 0}
              onClick={onSend}
              title={`Deal ${PACK_HANDS} hands, flop and turn, to play on aderugy.fr without PioSOLVER. Replaces the ones this group sent before.`}
              className="rounded-md border border-line px-2.5 py-1.5 text-xs text-muted hover:border-accent hover:text-foreground disabled:opacity-40"
            >
              To phone
            </button>
          )}
          <button
            type="button"
            disabled={group.members.length === 0 || starting || !!dealing}
            onClick={onStart}
            className="rounded-md bg-accent px-5 py-1.5 text-sm font-medium text-white disabled:opacity-40"
          >
            {starting ? "Loading…" : "▶ Train"}
          </button>
        </div>
        {error && <p className="w-full text-xs text-red-500">{error}</p>}
        {sending && "text" in sending && sending.group === group.id && (
          <p className={cx("w-full text-xs", sending.failed ? "text-red-500" : "text-muted")}>{sending.text}</p>
        )}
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
