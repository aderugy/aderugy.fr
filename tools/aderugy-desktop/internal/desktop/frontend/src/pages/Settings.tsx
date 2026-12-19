import { useEffect, useState, type ReactNode } from "react";
import { api, type AppConfig, type BridgeStatus, type Config } from "../api";
import { STATE_COLORS, STATE_LABELS } from "../BridgeDot";
import {
  ACTION_PALETTES,
  DEFAULT_ACTION_PALETTE,
  MAX_CUSTOM_PALETTES,
  MAX_PALETTE_LABEL,
  newCustomPaletteId,
  paletteColors,
  type ActionPaletteId,
  type CustomPalette,
} from "@/lib/solver/colors";
import { currentPalettes, PALETTES_CHANGED, savePalettes, type PaletteState } from "../palette";

const UPDATE_LABELS: Record<string, string> = {
  dev: "Local build",
  off: "Updates off",
  idle: "Not checked yet",
  checking: "Checking…",
  up_to_date: "Up to date",
  downloading: "Downloading…",
  waiting: "Installs when idle",
  installing: "Installing…",
  error: "Update error",
};

const GREEN = "#16a34a";
const RED = "#dc2626";
const GREY = "#9ca3af";

/**
 * One column of short sections: a header line with the live state and its
 * actions, then one row per setting (label, control, ⓘ for the details).
 * Edits to the bridge config wait in a save bar (Ctrl+S); toggles that act
 * at once (colours, start with Windows, sign-in) apply immediately.
 */
export function SettingsPage({ active }: { active: boolean }) {
  const [info, setInfo] = useState<AppConfig | null>(null);
  const [form, setForm] = useState<Config | null>(null);
  const [origins, setOrigins] = useState("");
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [account, setAccount] = useState<{ signedIn: boolean; email?: string } | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const reset = (c: AppConfig) => {
    setInfo(c);
    setForm(c.config);
    setOrigins(c.config.allowedOrigins.join("\n"));
  };

  useEffect(() => {
    api.config().then(reset, (e) => setFlash({ ok: false, text: String(e.message ?? e) }));
    api.autostart().then((r) => setAutostart(r.on), () => setAutostart(null));
    api.account().then(setAccount, () => setAccount(null));
  }, []);

  // While a sign-in is under way in the browser, watch for it to land.
  useEffect(() => {
    if (!signingIn) return;
    const t = setInterval(async () => {
      try {
        const a = await api.account();
        if (a.signedIn) {
          setAccount(a);
          setSigningIn(false);
        }
      } catch {
        // keep waiting
      }
    }, 1500);
    const stop = setTimeout(() => setSigningIn(false), 5 * 60 * 1000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [signingIn]);

  // Flash messages that went well fade by themselves.
  useEffect(() => {
    if (!flash?.ok) return;
    const t = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(t);
  }, [flash]);

  const signIn = async () => {
    try {
      const r = await api.login();
      setSigningIn(true);
      if (!r.opened) setFlash({ ok: true, text: "Open this address in your browser to sign in: " + r.url });
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message });
    }
  };

  const signOut = async () => {
    try {
      setAccount(await api.logout());
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message });
    }
  };

  // The live part polls only while the page is shown.
  useEffect(() => {
    if (!active) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const s = await api.status();
        if (!stop) setStatus(s);
      } catch {
        if (!stop) setStatus(null);
      }
      if (!stop) timer = setTimeout(tick, 2000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [active]);

  const set = <K extends keyof Config>(k: K, v: Config[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const dirty =
    !!form &&
    !!info &&
    (JSON.stringify({ ...form, allowedOrigins: [] }) !== JSON.stringify({ ...info.config, allowedOrigins: [] }) ||
      origins.trim() !== info.config.allowedOrigins.join("\n").trim());

  const save = async () => {
    if (!form || saving) return;
    setSaving(true);
    try {
      const r = await api.saveConfig({ ...form, allowedOrigins: origins.split("\n") });
      setFlash({ ok: true, text: r.message });
      reset(await api.config());
    } catch (e) {
      setFlash({ ok: false, text: "Not saved: " + (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  // Ctrl+S saves while the page is shown.
  useEffect(() => {
    if (!active || !dirty) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const action = async (f: () => Promise<{ message: string }>) => {
    try {
      setFlash({ ok: true, text: (await f()).message });
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message });
    }
  };

  const toggleAutostart = async () => {
    if (autostart === null) return;
    try {
      setAutostart((await api.setAutostart(!autostart)).on);
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message });
    }
  };

  const s = status?.status;
  const p = status?.pt4;
  const u = status?.update;

  const pio = !status
    ? { color: RED, text: "No answer" }
    : { color: STATE_COLORS[s!.state] ?? GREY, text: shortState(s!.state) };
  const pioTitle = status ? [STATE_LABELS[s!.state] ?? s!.state, s?.message].filter(Boolean).join(" — ") : "";
  const pt4 = !p
    ? { color: GREY, text: "—" }
    : !p.configured
      ? { color: GREY, text: "Off" }
      : p.connected
        ? { color: GREEN, text: "Connected" }
        : { color: RED, text: "Not connected" };
  const checked = u?.checked && !u.checked.startsWith("0001") ? new Date(u.checked) : null;
  const update = u?.state
    ? [UPDATE_LABELS[u.state] ?? u.state, u.latest && u.state !== "up_to_date" ? "v" + u.latest : ""].filter(Boolean).join(" ")
    : "—";

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[44rem] space-y-3">
          {flash && (
            <div
              className={[
                "flex items-start justify-between gap-3 rounded-lg border px-3 py-1.5 text-sm",
                flash.ok ? "border-line bg-surface" : "border-red-500/40 bg-red-500/10",
              ].join(" ")}
            >
              <span className="break-words">{flash.text}</span>
              <button type="button" className="text-muted hover:text-foreground" onClick={() => setFlash(null)}>
                ×
              </button>
            </div>
          )}

          <Section
            icon={<IconUser />}
            title="Account"
            state={
              account?.signedIn
                ? { color: GREEN, text: account.email ?? "Signed in" }
                : { color: GREY, text: signingIn ? "Finish in your browser…" : "Signed out" }
            }
            actions={
              account?.signedIn ? (
                <Btn onClick={signOut} title="Sign out of aderugy.fr">
                  Sign out
                </Btn>
              ) : (
                <Btn primary onClick={signIn} title="Opens Google sign-in in your browser. Your ranges and colours come from your account.">
                  {signingIn ? "Reopen" : "Sign in"}
                </Btn>
              )
            }
          >
            <Row
              top
              label="Colours"
              hint={
                account?.signedIn
                  ? "Action colours, saved on your account. Changing the ones in use reloads the window."
                  : "Action colours, this computer only (sign in to keep them on your account). Changing the ones in use reloads the window."
              }
            >
              <Palettes signedIn={!!account?.signedIn} onError={(t) => setFlash({ ok: false, text: "Colours not saved: " + t })} />
            </Row>
          </Section>

          <Section
            icon={<IconSolver />}
            title="PioSOLVER"
            state={pio}
            stateTitle={pioTitle}
            meta={[s?.pioVersion, s?.file?.split("/").pop(), s?.board?.join("")].filter(Boolean).join(" · ")}
            metaTitle={s?.file}
            actions={
              <IconBtn title="Restart the solver" onClick={() => action(api.restartSolver)}>
                <IconRestart />
              </IconBtn>
            }
          >
            {form && (
              <>
                <Row label="Exe" hint="PioSOLVER executable">
                  <Input mono value={form.pioPath} onChange={(v) => set("pioPath", v)} />
                </Row>
                <Row label="Saves" hint="Solves folder: only .cfr files under it can be opened">
                  <Input mono value={form.solvesDir} onChange={(v) => set("solvesDir", v)} />
                  <IconBtn title="Open the folder" onClick={() => api.openSolves()}>
                    <IconFolder />
                  </IconBtn>
                </Row>
                <Row label="Auto-stop" hint="Stops the solver after this many idle minutes (0 = never)">
                  <Input
                    mono
                    className="w-16 text-right"
                    value={String(form.idleMinutes)}
                    onChange={(v) => set("idleMinutes", Number(v) || 0)}
                  />
                  <span className="text-xs text-muted">min</span>
                </Row>
              </>
            )}
          </Section>

          <Section
            icon={<IconDb />}
            title="PT4"
            state={pt4}
            stateTitle={p?.error}
            meta={p?.connected ? `${p.database} · #${p.maxHand}` : p?.error}
            metaTitle={p?.connected ? `Database ${p.database}, last hand #${p.maxHand}` : p?.error}
          >
            {form && (
              <Row
                label="Database"
                hint="Read-only role: postgres://aderugy_ro:PASSWORD@localhost:5432/PT4%20DB. A space in the name is %20, special characters in the password too (@ → %40). Empty = off."
              >
                <Secret value={form.pt4} onChange={(v) => set("pt4", v)} />
              </Row>
            )}
          </Section>

          <Section
            icon={<IconApp />}
            title="App"
            state={{ color: u?.state === "error" ? RED : u?.state === "up_to_date" ? GREEN : GREY, text: update }}
            stateTitle={u?.message}
            meta={versionLabel(info?.version ?? status?.version)}
            metaTitle={checked ? "Last check: " + checked.toLocaleString() : undefined}
            actions={
              <IconBtn title="Check for updates now (installs right away)" onClick={() => action(api.checkUpdate)}>
                <IconDownload />
              </IconBtn>
            }
          >
            {form && (
              <Row label="Auto-update" hint="Installs once the app has been unused for 5 minutes; it restarts by itself and keeps your settings">
                <Switch on={form.autoUpdate} onChange={(v) => set("autoUpdate", v)} />
              </Row>
            )}
            <Row label="Autostart" hint="Start with Windows, in the tray">
              <Switch on={autostart ?? false} disabled={autostart === null} onChange={toggleAutostart} />
            </Row>
            <Row label="Data" hint="Settings, cache and logs">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={info?.configPath}>
                {info?.dataDir || info?.configPath}
              </span>
              <IconBtn title="Open the data folder" onClick={() => api.openData()}>
                <IconFolder />
              </IconBtn>
            </Row>
          </Section>

          <Section
            icon={<IconPlug />}
            title="Bridge"
            state={info?.listenPort ? { color: GREEN, text: `127.0.0.1:${info.listenPort}` } : { color: RED, text: "Not listening" }}
          >
            {form && (
              <>
                <Row label="Port">
                  <Input mono className="w-20 text-right" value={String(form.port)} onChange={(v) => set("port", Number(v) || 0)} />
                </Row>
                <Row
                  label="Sites"
                  top
                  hint="Sites allowed to use the bridge, one per line. The first time, Chrome asks whether the site may access apps on this computer: allow it."
                >
                  <textarea
                    rows={Math.max(2, origins.split("\n").length)}
                    spellCheck={false}
                    className="w-full resize-none rounded-md border border-line bg-background px-2 py-1 font-mono text-xs leading-5 outline-none focus:border-accent"
                    value={origins}
                    onChange={(e) => setOrigins(e.target.value)}
                  />
                </Row>
              </>
            )}
          </Section>

          <Activity status={status} />
        </div>
      </div>

      {dirty && (
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-6 py-2">
          <span className="text-xs text-muted">Unsaved</span>
          <div className="ml-auto flex items-center gap-2">
            <Btn onClick={() => info && reset(info)}>Discard</Btn>
            <Btn primary onClick={save} disabled={saving} title="Ctrl+S">
              {saving ? "Saving…" : "Save"}
            </Btn>
          </div>
        </div>
      )}
    </div>
  );
}

function shortState(state: string) {
  switch (state) {
    case "idle":
    case "ready":
      return "Ready";
    case "busy":
      return "Working";
    case "starting":
      return "Starting";
    case "pio_missing":
      return "Not found";
    case "game_mode":
      return "Game mode";
    case "error":
      return "Error";
    default:
      return state;
  }
}

function versionLabel(v: string | undefined) {
  if (!v) return "";
  return /^\d/.test(v) ? "v" + v : v + " build";
}

/* ------------------------------------------------------------ layout */

function Section({
  icon,
  title,
  state,
  stateTitle,
  meta,
  metaTitle,
  actions,
  children,
}: {
  icon: ReactNode;
  title: string;
  state?: { color: string; text: string };
  stateTitle?: string;
  meta?: string;
  metaTitle?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-surface">
      <header className="flex h-10 items-center gap-2 px-3">
        <span className="text-muted">{icon}</span>
        <h2 className="shrink-0 text-[13px] font-semibold">{title}</h2>
        {state && (
          <span className="flex min-w-0 shrink items-center gap-1.5 text-xs" title={stateTitle || undefined}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: state.color }} />
            <span className="truncate">{state.text}</span>
          </span>
        )}
        {meta && (
          <span className="min-w-0 truncate text-xs text-muted" title={metaTitle || meta}>
            · {meta}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">{actions}</span>
      </header>
      {children && <div className="space-y-1.5 border-t border-line px-3 py-2.5">{children}</div>}
    </section>
  );
}

function Row({ label, hint, top, children }: { label: string; hint?: string; top?: boolean; children: ReactNode }) {
  return (
    <div className={["flex gap-2", top ? "items-start" : "items-center"].join(" ")}>
      <span
        className={["flex w-24 shrink-0 items-center gap-1 text-xs text-muted", top ? "pt-1" : ""].join(" ")}
        title={hint}
      >
        {label}
        {hint && <span className="cursor-help text-[10px] opacity-60">ⓘ</span>}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------- controls */

function Input({
  value,
  onChange,
  type = "text",
  mono,
  className = "min-w-0 flex-1",
}: {
  value: string;
  onChange: (v: string) => void;
  type?: string;
  mono?: boolean;
  className?: string;
}) {
  return (
    <input
      type={type}
      autoComplete="off"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      title={type === "password" ? undefined : value}
      className={[
        "h-7 rounded-md border border-line bg-background px-2 outline-none focus:border-accent",
        mono ? "font-mono text-xs" : "text-sm",
        className,
      ].join(" ")}
    />
  );
}

function Secret({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <Input mono type={shown ? "text" : "password"} value={value} onChange={onChange} />
      <IconBtn title={shown ? "Hide" : "Show"} onClick={() => setShown((x) => !x)}>
        {shown ? <IconEyeOff /> : <IconEye />}
      </IconBtn>
    </>
  );
}

function Switch({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={[
        "relative h-[18px] w-8 shrink-0 rounded-full border transition-colors disabled:opacity-40",
        on ? "border-accent bg-accent" : "border-line bg-inset",
      ].join(" ")}
    >
      <span
        className={[
          "absolute top-px h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-[left]",
          on ? "left-[15px]" : "left-px",
        ].join(" ")}
      />
    </button>
  );
}

function Btn({
  onClick,
  children,
  primary,
  disabled,
  title,
}: {
  onClick: () => void;
  children: ReactNode;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={[
        "h-7 shrink-0 rounded-md px-3 text-xs font-medium disabled:opacity-40",
        primary ? "bg-accent text-white hover:opacity-90" : "border border-line hover:bg-inset",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

function IconBtn({ onClick, title, children }: { onClick: () => void; title: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-inset hover:text-foreground"
    >
      {children}
    </button>
  );
}

type Draft = { id: string | null; label: string; colors: string[] };

const SLOT_LABELS = ["Biggest bet", "Big bet", "Small bet", "Smallest bet", "Check / call", "Fold"];
const SLOT_SHORT = ["Bet 1", "2", "3", "4", "Call", "Fold"];
const HEX = /^#[0-9a-f]{6}$/;

const allColors = (id: string, custom: CustomPalette[]) => {
  const c = paletteColors(id, custom) ?? paletteColors(DEFAULT_ACTION_PALETTE)!;
  return [...c.ramp, c.passive, c.fold];
};

/**
 * Action colours: one swatch strip per palette (largest sizing on the left,
 * then check/call and fold), the built-in ones then the user's own, which
 * can be made, edited and deleted here.
 */
function Palettes({ signedIn, onError }: { signedIn: boolean; onError: (text: string) => void }) {
  const [state, setState] = useState(currentPalettes);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    const on = () => setState(currentPalettes());
    window.addEventListener(PALETTES_CHANGED, on);
    return () => window.removeEventListener(PALETTES_CHANGED, on);
  }, []);

  const save = async (next: PaletteState) => {
    if (busy) return false;
    setBusy(true);
    const err = await savePalettes(next, signedIn);
    setBusy(false);
    if (err) {
      onError(err);
      return false;
    }
    setState(currentPalettes());
    return true;
  };

  const pick = (id: string) => {
    if (id !== state.palette) void save({ ...state, palette: id });
  };

  const commit = async () => {
    if (!draft) return;
    const p: CustomPalette = {
      id: draft.id ?? newCustomPaletteId(),
      label: draft.label.trim(),
      ramp: draft.colors.slice(0, 4) as CustomPalette["ramp"],
      passive: draft.colors[4],
      fold: draft.colors[5],
    };
    const custom = draft.id ? state.custom.map((c) => (c.id === p.id ? p : c)) : [...state.custom, p];
    // A new palette is put in use; an edited one stays as it was.
    if (await save({ custom, palette: draft.id ? state.palette : p.id })) setDraft(null);
  };

  const remove = async () => {
    if (!draft?.id) return;
    const custom = state.custom.filter((c) => c.id !== draft.id);
    const palette = state.palette === draft.id ? DEFAULT_ACTION_PALETTE : state.palette;
    if (await save({ custom, palette })) setDraft(null);
  };

  const chips: { id: string; label: string; custom?: CustomPalette }[] = [
    ...(Object.keys(ACTION_PALETTES) as ActionPaletteId[]).map((id) => ({ id, label: ACTION_PALETTES[id].label })),
    ...state.custom.map((c) => ({ id: c.id, label: c.label, custom: c })),
  ];
  const full = state.custom.length >= MAX_CUSTOM_PALETTES;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div role="radiogroup" className="flex flex-wrap gap-1.5">
        {chips.map(({ id, label, custom }) => {
          const on = id === state.palette;
          const editing = draft?.id === id;
          return (
            <div
              key={id}
              className={[
                "flex h-7 items-center rounded-md border text-xs",
                on ? "border-accent ring-1 ring-accent" : "border-line",
                editing ? "bg-inset" : "",
              ].join(" ")}
            >
              <button
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => pick(id)}
                title={on ? label + " (in use)" : "Use " + label}
                className={["flex h-full items-center gap-2 rounded-md px-2", on ? "" : "hover:bg-inset"].join(" ")}
              >
                <Swatches colors={allColors(id, state.custom)} />
                <span className="max-w-[10rem] truncate">{label}</span>
              </button>
              {custom && (
                <button
                  type="button"
                  title={"Edit " + label}
                  aria-label={"Edit " + label}
                  onClick={() => setDraft(editing ? null : { id, label, colors: allColors(id, state.custom) })}
                  className="flex h-full items-center rounded-r-md pl-0.5 pr-1.5 text-muted hover:text-foreground"
                >
                  <IconPencil />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          disabled={full}
          onClick={() =>
            setDraft(draft && !draft.id ? null : { id: null, label: "", colors: allColors(state.palette, state.custom) })
          }
          title={full ? `At most ${MAX_CUSTOM_PALETTES} palettes of your own` : "New palette, starting from the one in use"}
          className={[
            "flex h-7 items-center gap-1 rounded-md border border-dashed px-2 text-xs text-muted hover:bg-inset hover:text-foreground disabled:opacity-40",
            draft && !draft.id ? "border-accent bg-inset" : "border-line",
          ].join(" ")}
        >
          <IconPlus /> New
        </button>
        {busy && <span className="self-center text-xs text-muted">…</span>}
      </div>
      {draft && (
        <PaletteEditor
          draft={draft}
          onChange={setDraft}
          onSave={commit}
          onCancel={() => setDraft(null)}
          onDelete={draft.id ? remove : undefined}
          busy={busy}
          inUse={draft.id === state.palette}
        />
      )}
    </div>
  );
}

function Swatches({ colors, className = "h-3 w-16" }: { colors: string[]; className?: string }) {
  return (
    <span className={["flex shrink-0 overflow-hidden rounded-[3px]", className].join(" ")}>
      {colors.map((c, i) => (
        <span key={i} className="flex-1" style={{ backgroundColor: c }} />
      ))}
    </span>
  );
}

/** Name, six colours (picker + hex), a preview, and save / delete. */
function PaletteEditor({
  draft,
  onChange,
  onSave,
  onCancel,
  onDelete,
  busy,
  inUse,
}: {
  draft: Draft;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  busy: boolean;
  inUse: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const setColor = (i: number, v: string) =>
    onChange({ ...draft, colors: draft.colors.map((c, k) => (k === i ? v : c)) });
  const label = draft.label.trim();
  const valid = label.length > 0 && label.length <= MAX_PALETTE_LABEL && draft.colors.every((c) => HEX.test(c));
  const colorOk = (c: string) => (HEX.test(c) ? c : "#000000");
  const reloads = inUse || !draft.id;

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-line bg-inset/60 p-2.5"
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
        if (e.key === "Enter" && valid && !busy && (e.target as HTMLElement).tagName === "INPUT") onSave();
      }}
    >
      <div className="flex items-center gap-2">
        <input
          autoFocus
          value={draft.label}
          maxLength={MAX_PALETTE_LABEL}
          placeholder="Palette name"
          onChange={(e) => onChange({ ...draft, label: e.target.value })}
          className="h-7 min-w-0 flex-1 rounded-md border border-line bg-background px-2 text-sm outline-none focus:border-accent"
        />
        <Preview colors={draft.colors.map(colorOk)} />
      </div>
      <div className="grid grid-cols-6 gap-1.5">
        {draft.colors.map((c, i) => (
          <label key={i} className="flex min-w-0 flex-col gap-1" title={SLOT_LABELS[i]}>
            <span className="text-[10px] text-muted">{SLOT_SHORT[i]}</span>
            <span className="relative block h-7 overflow-hidden rounded-md border border-line" style={{ backgroundColor: colorOk(c) }}>
              <input
                type="color"
                value={colorOk(c)}
                onChange={(e) => setColor(i, e.target.value.toLowerCase())}
                aria-label={SLOT_LABELS[i]}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </span>
            <input
              value={c}
              spellCheck={false}
              maxLength={7}
              onChange={(e) => {
                const v = e.target.value.trim().toLowerCase();
                setColor(i, v && !v.startsWith("#") ? "#" + v : v);
              }}
              aria-label={SLOT_LABELS[i] + " (hex)"}
              className={[
                "h-6 w-full min-w-0 rounded border bg-background px-1 font-mono text-[11px] outline-none focus:border-accent",
                HEX.test(c) ? "border-line" : "border-red-500",
              ].join(" ")}
            />
          </label>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        {onDelete &&
          (confirm ? (
            <>
              <span className="text-xs text-muted">Delete “{draft.label}”?</span>
              <Btn onClick={onDelete} disabled={busy}>
                Delete
              </Btn>
              <Btn onClick={() => setConfirm(false)}>Keep</Btn>
            </>
          ) : (
            <IconBtn title="Delete this palette" onClick={() => setConfirm(true)}>
              <IconTrash />
            </IconBtn>
          ))}
        <span className="ml-auto text-[11px] text-muted">{reloads ? "The window reloads" : ""}</span>
        <Btn onClick={onCancel}>Cancel</Btn>
        <Btn primary onClick={onSave} disabled={!valid || busy} title={valid ? undefined : "A name and six #rrggbb colours"}>
          {draft.id ? "Save" : "Create"}
        </Btn>
      </div>
    </div>
  );
}

/** A strategy bar as the grid draws it: all-in → small bet, then check, then fold. */
function Preview({ colors }: { colors: string[] }) {
  const parts = [
    { w: 10, t: "AI" },
    { w: 14, t: "75" },
    { w: 18, t: "50" },
    { w: 12, t: "33" },
    { w: 28, t: "X" },
    { w: 18, t: "F" },
  ];
  return (
    <span className="flex h-7 w-56 shrink-0 overflow-hidden rounded-md text-[10px] font-semibold text-black/70" aria-hidden>
      {parts.map((p, i) => (
        <span key={i} className="flex items-center justify-center" style={{ width: p.w + "%", backgroundColor: colors[i] }}>
          {p.t}
        </span>
      ))}
    </span>
  );
}

/** Requests and log, folded by default: they are for debugging. */
function Activity({ status }: { status: BridgeStatus | null }) {
  const [tab, setTab] = useState<"requests" | "log" | null>(null);
  const reqs = status?.requests ?? [];
  const errors = reqs.filter((q) => q.status >= 400).length;
  const tabs = [
    { id: "requests" as const, label: "Requests", count: reqs.length },
    { id: "log" as const, label: "Log", count: status?.log?.length ?? 0 },
  ];
  return (
    <section className="rounded-xl border border-line bg-surface">
      <header className="flex h-10 items-center gap-2 px-3">
        <span className="text-muted">
          <IconPulse />
        </span>
        <h2 className="text-[13px] font-semibold">Activity</h2>
        {errors > 0 && <span className="text-xs text-red-500">{errors} {errors > 1 ? "errors" : "error"}</span>}
        <div role="tablist" className="ml-auto flex gap-0.5 rounded-[7px] bg-inset p-0.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab((cur) => (cur === t.id ? null : t.id))}
              title={tab === t.id ? "Fold" : undefined}
              className={[
                "rounded-[5px] px-2 py-0.5 text-xs",
                tab === t.id ? "bg-surface font-semibold shadow-sm" : "text-muted hover:text-foreground",
              ].join(" ")}
            >
              {t.label} <span className="tabular-nums opacity-60">{t.count}</span>
            </button>
          ))}
        </div>
      </header>
      {tab === "requests" && (
        <div className="max-h-72 overflow-auto border-t border-line px-3 py-1.5">
          <table className="w-full text-xs">
            <tbody>
              {reqs.slice(0, 40).map((q, i) => (
                <tr key={i} className="align-top [&+&]:border-t [&+&]:border-line">
                  <td className="py-1 pr-3 whitespace-nowrap text-muted tabular-nums">{new Date(q.time).toLocaleTimeString()}</td>
                  <td className={["py-1 pr-3 tabular-nums", q.status >= 400 ? "text-red-500" : ""].join(" ")}>{q.status}</td>
                  <td className="py-1 pr-3 text-right text-muted tabular-nums">{q.ms}ms</td>
                  <td className="py-1 pr-3 font-mono break-all">
                    {q.method} {q.path}
                  </td>
                  <td className="py-1 whitespace-nowrap text-muted">{q.app ? "window" : q.origin || ""}</td>
                </tr>
              ))}
              {!reqs.length && (
                <tr>
                  <td className="py-1.5 text-muted">None yet</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {tab === "log" && (
        <pre className="max-h-72 overflow-auto border-t border-line px-3 py-2 text-[11px] leading-snug whitespace-pre-wrap">
          {(status?.log ?? []).slice(-120).join("\n") || "—"}
        </pre>
      )}
    </section>
  );
}

/* ------------------------------------------------------------- icons */

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}
const IconUser = () => (
  <Svg>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </Svg>
);
const IconSolver = () => (
  <Svg>
    <rect x="5" y="5" width="14" height="14" rx="2" />
    <path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
  </Svg>
);
const IconDb = () => (
  <Svg>
    <ellipse cx="12" cy="5" rx="8" ry="3" />
    <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
  </Svg>
);
const IconApp = () => (
  <Svg>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 9h18" />
  </Svg>
);
const IconPlug = () => (
  <Svg>
    <path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" />
  </Svg>
);
const IconPulse = () => (
  <Svg>
    <path d="M3 12h4l3-8 4 16 3-8h4" />
  </Svg>
);
const IconFolder = () => (
  <Svg>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
);
const IconRestart = () => (
  <Svg>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
  </Svg>
);
const IconDownload = () => (
  <Svg>
    <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
  </Svg>
);
const IconEye = () => (
  <Svg>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);
const IconPencil = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />
  </svg>
);
const IconPlus = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const IconTrash = () => (
  <Svg>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
  </Svg>
);
const IconEyeOff = () => (
  <Svg>
    <path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.9M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </Svg>
);
