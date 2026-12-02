import { useEffect, useState, type ReactNode } from "react";
import { api, type AppConfig, type BridgeStatus, type Config } from "../api";
import { STATE_COLORS, STATE_LABELS } from "../BridgeDot";

const UPDATE_LABELS: Record<string, string> = {
  dev: "Local build — updates are off",
  off: "Automatic updates are off",
  idle: "Waiting for the first check",
  checking: "Checking…",
  up_to_date: "Up to date",
  downloading: "Downloading",
  waiting: "Downloaded, installs once aderugy-desktop is unused",
  installing: "Installing — aderugy-desktop restarts in a few seconds",
  error: "Error",
};

/** What the old status page held: state, updates, settings, requests, log. */
export function SettingsPage({ active }: { active: boolean }) {
  const [info, setInfo] = useState<AppConfig | null>(null);
  const [form, setForm] = useState<Config | null>(null);
  const [origins, setOrigins] = useState("");
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showDsn, setShowDsn] = useState(false);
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

  const save = async () => {
    if (!form) return;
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
  const dirty =
    !!form &&
    !!info &&
    (JSON.stringify({ ...form, allowedOrigins: [] }) !== JSON.stringify({ ...info.config, allowedOrigins: [] }) ||
      origins.trim() !== info.config.allowedOrigins.join("\n").trim());

  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 px-6 py-6">
      {flash && (
        <div
          className={[
            "flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm",
            flash.ok ? "border-line bg-surface" : "border-red-500/40 bg-red-500/10",
          ].join(" ")}
        >
          <span>{flash.text}</span>
          <button type="button" className="text-muted hover:text-foreground" onClick={() => setFlash(null)}>
            ×
          </button>
        </div>
      )}

      <Card title="aderugy.fr account">
        {account?.signedIn ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>
              Signed in as <span className="font-medium">{account.email}</span>
            </span>
            <span className="text-muted">— your ranges come from there.</span>
            <div className="ml-auto">
              <Button onClick={signOut}>Sign out</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-muted">
              {signingIn
                ? "Finish signing in in your browser (Google, then back here)…"
                : "Sign in to read your ranges (private to your account)."}
            </span>
            <button
              type="button"
              onClick={signIn}
              className="ml-auto rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white"
            >
              {signingIn ? "Open the sign-in again" : "Sign in with Google"}
            </button>
          </div>
        )}
      </Card>

      <Card title="State" right={<span className="text-xs text-muted">{versionLabel(info?.version ?? status?.version)}</span>}>
        <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Solver</dt>
          <dd className="flex items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: status ? (STATE_COLORS[s!.state] ?? "#9ca3af") : "#dc2626" }}
            />
            {status ? (STATE_LABELS[s!.state] ?? s!.state) : "No answer"}
          </dd>
          {s?.message && (
            <>
              <dt className="text-muted">Message</dt>
              <dd className="break-words">{s.message}</dd>
            </>
          )}
          <dt className="text-muted">PioSOLVER</dt>
          <dd>{s?.pioVersion || "—"}</dd>
          <dt className="text-muted">Loaded save</dt>
          <dd className="break-all">{s?.file || "—"}</dd>
          <dt className="text-muted">Board</dt>
          <dd>{s?.board?.join(" ") || "—"}</dd>
          <dt className="text-muted">PokerTracker 4</dt>
          <dd className="break-words">
            {!p
              ? "—"
              : !p.configured
                ? p.error || "not configured"
                : p.connected
                  ? `connected · ${p.database} · last hand #${p.maxHand} · ${p.cachedPlayers} players in memory`
                  : `not connected · ${p.database} · ${p.error ?? ""}`}
          </dd>
          <dt className="text-muted">Site API</dt>
          <dd>{info?.listenPort ? `http://127.0.0.1:${info.listenPort}` : "not listening"}</dd>
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => action(api.restartSolver)}>Restart solver</Button>
          <Button onClick={() => api.openSolves()}>Open solves folder</Button>
          <Button onClick={() => api.openData()}>Open data folder</Button>
        </div>
      </Card>

      <Card title="Updates">
        <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Status</dt>
          <dd>
            {u?.state
              ? [UPDATE_LABELS[u.state] ?? u.state, u.latest && u.state !== "up_to_date" ? "v" + u.latest : "", u.message]
                  .filter(Boolean)
                  .join(" · ")
              : "—"}
          </dd>
          <dt className="text-muted">Last check</dt>
          <dd>{u?.checked && !u.checked.startsWith("0001") ? new Date(u.checked).toLocaleString() : "—"}</dd>
        </dl>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Button onClick={() => action(api.checkUpdate)}>Check for updates now</Button>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={autostart ?? false} disabled={autostart === null} onChange={toggleAutostart} />
            Start with Windows (in the tray)
          </label>
        </div>
        <p className="mt-2 text-xs text-muted">
          A newer version found by the button installs right away. Automatic updates wait until aderugy-desktop has been
          unused for 5 minutes. Either way it closes, updates and starts again by itself, keeping your settings.
        </p>
      </Card>

      <Card title="Settings">
        {!form ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <div className="space-y-3">
            <Field label="PioSOLVER executable">
              <Input value={form.pioPath} onChange={(v) => set("pioPath", v)} />
            </Field>
            <Field label="Solves folder (only .cfr files under it can be opened)">
              <Input value={form.solvesDir} onChange={(v) => set("solvesDir", v)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Port of the site API">
                <Input value={String(form.port)} onChange={(v) => set("port", Number(v) || 0)} />
              </Field>
              <Field label="Stop the solver after (minutes idle, 0 = never)">
                <Input value={String(form.idleMinutes)} onChange={(v) => set("idleMinutes", Number(v) || 0)} />
              </Field>
            </div>
            <Field
              label="PokerTracker 4 database (read-only role)"
              hint="postgres://aderugy_ro:PASSWORD@localhost:5432/PT4%20DB — a space in the database name is written %20, special characters in the password too (@ → %40). Empty = off."
            >
              <div className="flex gap-2">
                <Input
                  type={showDsn ? "text" : "password"}
                  value={form.pt4}
                  onChange={(v) => set("pt4", v)}
                />
                <Button onClick={() => setShowDsn((x) => !x)}>{showDsn ? "Hide" : "Show"}</Button>
              </div>
            </Field>
            <Field
              label="Sites allowed to use the bridge (one per line)"
              hint="aderugy.fr's solver notes and HUD reach aderugy-desktop on 127.0.0.1. The first time, Chrome asks whether the site may access apps on this computer: allow it."
            >
              <textarea
                className="h-24 w-full rounded-md border border-line bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:border-accent"
                value={origins}
                onChange={(e) => setOrigins(e.target.value)}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.autoUpdate} onChange={(e) => set("autoUpdate", e.target.checked)} />
              Install updates automatically
            </label>
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                disabled={!dirty || saving}
                onClick={save}
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
              >
                {saving ? "Saving…" : "Save"}
              </button>
              {dirty && (
                <button type="button" className="text-sm text-muted hover:text-foreground" onClick={() => info && reset(info)}>
                  Discard changes
                </button>
              )}
              <span className="ml-auto truncate text-xs text-muted" title={info?.configPath}>
                {info?.configPath}
              </span>
            </div>
          </div>
        )}
      </Card>

      <Card title="Recent requests">
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-muted">
              <tr>
                <th className="py-1 pr-3 font-normal">Time</th>
                <th className="py-1 pr-3 font-normal">Status</th>
                <th className="py-1 pr-3 font-normal">ms</th>
                <th className="py-1 pr-3 font-normal">Request</th>
                <th className="py-1 font-normal">From</th>
              </tr>
            </thead>
            <tbody>
              {(status?.requests ?? []).slice(0, 40).map((q, i) => (
                <tr key={i} className="border-t border-line align-top">
                  <td className="py-1 pr-3 whitespace-nowrap">{new Date(q.time).toLocaleTimeString()}</td>
                  <td className={["py-1 pr-3", q.status >= 400 ? "text-red-500" : ""].join(" ")}>{q.status}</td>
                  <td className="py-1 pr-3">{q.ms}</td>
                  <td className="py-1 pr-3 font-mono break-all">
                    {q.method} {q.path}
                  </td>
                  <td className="py-1 whitespace-nowrap text-muted">{q.app ? "window" : q.origin || ""}</td>
                </tr>
              ))}
              {!status?.requests?.length && (
                <tr>
                  <td colSpan={5} className="py-2 text-muted">
                    None yet
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Log">
        <pre className="max-h-72 overflow-auto rounded-md bg-inset p-2 text-[11px] leading-snug whitespace-pre-wrap">
          {(status?.log ?? []).slice(-120).join("\n") || "—"}
        </pre>
      </Card>
    </main>
  );
}

function versionLabel(v: string | undefined) {
  if (!v) return "";
  return /^\d/.test(v) ? "v" + v : v + " build";
}

function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs text-muted">{label}</div>
      {children}
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Input({ value, onChange, type = "text" }: { value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <input
      type={type}
      autoComplete="off"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-md border border-line bg-background px-2.5 py-1.5 text-sm outline-none focus:border-accent"
    />
  );
}

function Button({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 rounded-md border border-line px-3 py-1.5 text-sm hover:bg-inset"
    >
      {children}
    </button>
  );
}
