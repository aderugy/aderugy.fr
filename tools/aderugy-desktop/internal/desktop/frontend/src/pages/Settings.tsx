import { useEffect, useState, type ReactNode } from "react";
import { api, type AppConfig, type BridgeStatus, type Config } from "../api";
import { STATE_COLORS, STATE_LABELS } from "../BridgeDot";
import { ACTION_PALETTES, FOLD_COLOR, PASSIVE_COLOR, type ActionPaletteId } from "@/lib/solver/colors";
import { choosePalette, currentPalette } from "../palette";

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
            <Row label="Colours" hint={account?.signedIn ? "Bet/raise colours, saved on your account. The window reloads." : "Bet/raise colours, this computer only (sign in to keep them on your account). The window reloads."}>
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

/** Bet/raise colours: one swatch strip per palette, largest sizing on the left. */
function Palettes({ signedIn, onError }: { signedIn: boolean; onError: (text: string) => void }) {
  const [busy, setBusy] = useState<ActionPaletteId | null>(null);
  const current = currentPalette();
  const pick = async (id: ActionPaletteId) => {
    if (id === current || busy) return;
    setBusy(id);
    const err = await choosePalette(id, signedIn);
    if (err) {
      setBusy(null);
      onError(err);
    }
  };
  return (
    <div role="radiogroup" className="flex flex-wrap gap-1.5">
      {(Object.keys(ACTION_PALETTES) as ActionPaletteId[]).map((id) => {
        const p = ACTION_PALETTES[id];
        const on = id === current;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => pick(id)}
            title={on ? p.label + " (in use)" : p.label}
            className={[
              "flex h-7 items-center gap-2 rounded-md border px-2 text-xs",
              on ? "border-accent ring-1 ring-accent" : "border-line hover:bg-inset",
            ].join(" ")}
          >
            <span className="flex h-3 w-16 overflow-hidden rounded-[3px]">
              {[...p.ramp, PASSIVE_COLOR, FOLD_COLOR].map((c) => (
                <span key={c} className="flex-1" style={{ backgroundColor: c }} />
              ))}
            </span>
            {p.label}
            {busy === id && <span className="text-muted">…</span>}
          </button>
        );
      })}
    </div>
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
const IconEyeOff = () => (
  <Svg>
    <path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.9M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </Svg>
);
