import { useEffect, useState, type ReactNode } from "react";
import { api, type AppConfig, type BridgeStatus, type Config } from "../api";
import { STATE_COLORS, STATE_LABELS } from "../BridgeDot";
import { ACTION_PALETTES, FOLD_COLOR, PASSIVE_COLOR, type ActionPaletteId } from "@/lib/solver/colors";
import { choosePalette, currentPalette } from "../palette";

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

  const dot = (color: string) => <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
  const pt4State = !p
    ? { color: "#9ca3af", text: "—" }
    : !p.configured
      ? { color: "#9ca3af", text: p.error || "Not configured" }
      : p.connected
        ? { color: "#16a34a", text: `Connected · ${p.database} · last hand #${p.maxHand}` }
        : { color: "#dc2626", text: `Not connected · ${p.error ?? ""}` };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto max-w-[74rem] space-y-4">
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

          <div className="grid items-start gap-4 lg:grid-cols-2">
            <div className="space-y-4">
              <Card title="aderugy.fr account">
                {account?.signedIn ? (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="min-w-0 flex-1">
                      Signed in as <span className="font-medium">{account.email}</span>
                      <span className="block text-xs text-muted">Your ranges come from there.</span>
                    </span>
                    <Button onClick={signOut}>Sign out</Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="min-w-0 flex-1 text-muted">
                      {signingIn
                        ? "Finish signing in in your browser (Google, then back here)…"
                        : "Sign in to read your ranges (private to your account)."}
                    </span>
                    <button
                      type="button"
                      onClick={signIn}
                      className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white"
                    >
                      {signingIn ? "Open the sign-in again" : "Sign in with Google"}
                    </button>
                  </div>
                )}
              </Card>

              <PaletteCard
                signedIn={!!account?.signedIn}
                onError={(text) => setFlash({ ok: false, text: "Colours not saved: " + text })}
              />

              <Card
                title="PioSOLVER"
                right={
                  <span className="flex items-center gap-1.5 text-xs text-muted">
                    {dot(status ? (STATE_COLORS[s!.state] ?? "#9ca3af") : "#dc2626")}
                    {status ? (STATE_LABELS[s!.state] ?? s!.state) : "No answer"}
                  </span>
                }
              >
                <dl className="mb-3 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                  {s?.message && (
                    <>
                      <dt className="text-muted">Message</dt>
                      <dd className="break-words">{s.message}</dd>
                    </>
                  )}
                  <dt className="text-muted">Version</dt>
                  <dd>{s?.pioVersion || "—"}</dd>
                  <dt className="text-muted">Loaded save</dt>
                  <dd className="break-all">{s?.file || "—"}</dd>
                  <dt className="text-muted">Board</dt>
                  <dd>{s?.board?.join(" ") || "—"}</dd>
                </dl>
                {form && (
                  <div className="space-y-3">
                    <Field label="PioSOLVER executable">
                      <Input value={form.pioPath} onChange={(v) => set("pioPath", v)} />
                    </Field>
                    <Field label="Solves folder · only .cfr files under it can be opened">
                      <Input value={form.solvesDir} onChange={(v) => set("solvesDir", v)} />
                    </Field>
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label="Stop the solver after (minutes idle, 0 = never)">
                        <div className="w-24">
                          <Input value={String(form.idleMinutes)} onChange={(v) => set("idleMinutes", Number(v) || 0)} />
                        </div>
                      </Field>
                      <div className="ml-auto flex gap-2">
                        <Button onClick={() => action(api.restartSolver)}>Restart solver</Button>
                        <Button onClick={() => api.openSolves()}>Open solves folder</Button>
                      </div>
                    </div>
                  </div>
                )}
              </Card>

              <Card
                title="PokerTracker 4"
                right={
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted" title={pt4State.text}>
                    {dot(pt4State.color)}
                    <span className="truncate">{pt4State.text}</span>
                  </span>
                }
              >
                {form && (
                  <Field
                    label="Database (read-only role)"
                    hint="postgres://aderugy_ro:PASSWORD@localhost:5432/PT4%20DB — a space in the database name is written %20, special characters in the password too (@ → %40). Empty = off."
                  >
                    <div className="flex gap-2">
                      <Input type={showDsn ? "text" : "password"} value={form.pt4} onChange={(v) => set("pt4", v)} />
                      <Button onClick={() => setShowDsn((x) => !x)}>{showDsn ? "Hide" : "Show"}</Button>
                    </div>
                  </Field>
                )}
              </Card>
            </div>

            <div className="space-y-4">
              <Card title="App" right={<span className="text-xs text-muted">{versionLabel(info?.version ?? status?.version)}</span>}>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="min-w-0 flex-1">
                    {u?.state
                      ? [UPDATE_LABELS[u.state] ?? u.state, u.latest && u.state !== "up_to_date" ? "v" + u.latest : "", u.message]
                          .filter(Boolean)
                          .join(" · ")
                      : "—"}
                    <span className="block text-xs text-muted">
                      Last check:{" "}
                      {u?.checked && !u.checked.startsWith("0001") ? new Date(u.checked).toLocaleString() : "—"}
                    </span>
                  </span>
                  <Button onClick={() => action(api.checkUpdate)}>Check for updates now</Button>
                </div>
                <div className="mt-3 space-y-2 text-sm">
                  {form && (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="accent-accent"
                        checked={form.autoUpdate}
                        onChange={(e) => set("autoUpdate", e.target.checked)}
                      />
                      Install updates automatically
                    </label>
                  )}
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-accent"
                      checked={autostart ?? false}
                      disabled={autostart === null}
                      onChange={toggleAutostart}
                    />
                    Start with Windows (in the tray)
                  </label>
                </div>
                <p className="mt-2 text-xs text-muted">
                  A newer version found by the button installs right away. Automatic updates wait until aderugy-desktop
                  has been unused for 5 minutes. Either way it closes, updates and starts again by itself, keeping your
                  settings.
                </p>
                <div className="mt-3 flex items-center gap-2 border-t border-line pt-3 text-xs text-muted">
                  <span className="min-w-0 flex-1 truncate" title={info?.configPath}>
                    {info?.configPath}
                  </span>
                  <Button onClick={() => api.openData()}>Open data folder</Button>
                </div>
              </Card>

              <Card
                title="Bridge"
                right={
                  <span className="flex items-center gap-1.5 text-xs text-muted">
                    {dot(info?.listenPort ? "#16a34a" : "#dc2626")}
                    {info?.listenPort ? `Listening on 127.0.0.1:${info.listenPort}` : "Not listening"}
                  </span>
                }
              >
                {form && (
                  <div className="grid gap-3 sm:grid-cols-[7rem_minmax(0,1fr)]">
                    <Field label="Port">
                      <Input value={String(form.port)} onChange={(v) => set("port", Number(v) || 0)} />
                    </Field>
                    <Field
                      label="Sites allowed to use the bridge (one per line)"
                      hint="The first time, Chrome asks whether the site may access apps on this computer: allow it."
                    >
                      <textarea
                        className="h-20 w-full rounded-md border border-line bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:border-accent"
                        value={origins}
                        onChange={(e) => setOrigins(e.target.value)}
                      />
                    </Field>
                  </div>
                )}
              </Card>

              <Activity status={status} />
            </div>
          </div>
        </div>
      </div>

      {dirty && (
        <div className="flex shrink-0 items-center gap-3 border-t border-line bg-surface px-6 py-2.5">
          <span className="text-xs text-muted">Unsaved changes</span>
          <div className="ml-auto flex items-center gap-2">
            <Button onClick={() => info && reset(info)}>Discard</Button>
            <button
              type="button"
              disabled={saving}
              onClick={save}
              className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Requests and log, behind two tabs. */
function Activity({ status }: { status: BridgeStatus | null }) {
  const [tab, setTab] = useState<"requests" | "log">("requests");
  return (
    <Card
      title="Activity"
      right={
        <div role="tablist" className="flex gap-0.5 rounded-[7px] bg-inset p-0.5">
          {(["requests", "log"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={[
                "rounded-[5px] px-2.5 py-0.5 text-xs",
                tab === t ? "bg-surface font-semibold shadow-sm" : "text-muted hover:text-foreground",
              ].join(" ")}
            >
              {t === "requests" ? "Requests" : "Log"}
            </button>
          ))}
        </div>
      }
    >
      {tab === "requests" ? (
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
      ) : (
        <pre className="max-h-72 overflow-auto rounded-md bg-inset p-2 text-[11px] leading-snug whitespace-pre-wrap">
          {(status?.log ?? []).slice(-120).join("\n") || "—"}
        </pre>
      )}
    </Card>
  );
}

function versionLabel(v: string | undefined) {
  if (!v) return "";
  return /^\d/.test(v) ? "v" + v : v + " build";
}

function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line px-4 py-2">
        <h2 className="shrink-0 text-[13px] font-semibold tracking-tight">{title}</h2>
        {right}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/** Bet/raise colours: one row per palette, largest sizing on the left. */
function PaletteCard({ signedIn, onError }: { signedIn: boolean; onError: (text: string) => void }) {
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
    <Card
      title="Action colours"
      right={<span className="text-xs text-muted">{signedIn ? "Saved on your account" : "This computer only"}</span>}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        {(Object.keys(ACTION_PALETTES) as ActionPaletteId[]).map((id) => {
          const p = ACTION_PALETTES[id];
          const on = id === current;
          return (
            <button
              key={id}
              type="button"
              onClick={() => pick(id)}
              aria-pressed={on}
              title={on ? "In use" : "Use these colours (the window reloads)"}
              className={[
                "rounded-lg border px-2.5 py-2 text-left text-sm",
                on ? "border-accent ring-1 ring-accent" : "border-line hover:bg-inset",
              ].join(" ")}
            >
              <span className="mb-1.5 flex h-4 overflow-hidden rounded-[3px]">
                {[...p.ramp, PASSIVE_COLOR, FOLD_COLOR].map((c) => (
                  <span key={c} className="flex-1" style={{ backgroundColor: c }} />
                ))}
              </span>
              {p.label}
              {busy === id && <span className="ml-1 text-xs text-muted">…</span>}
            </button>
          );
        })}
      </div>
    </Card>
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
