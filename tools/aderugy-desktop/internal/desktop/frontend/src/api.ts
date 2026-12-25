/**
 * The window's own endpoints (bridge.AppHandler + internal/desktop), on the
 * page's origin. They are not on the network: Wails's asset server hands
 * them to the Go side in-process.
 */

import type { FoundHand, HandTag } from "./handNotes";
import type { RangeRow } from "./ranges";

export type Config = {
  pioPath: string;
  solvesDir: string;
  port: number;
  allowedOrigins: string[];
  idleMinutes: number;
  pt4: string;
  autoUpdate: boolean;
  supabaseUrl: string;
  supabaseKey: string;
};

export type AppConfig = {
  version: string;
  config: Config;
  configPath: string;
  dataDir: string;
  listenPort: number;
};

export type BridgeStatus = {
  version: string;
  status: { state: string; message?: string; file?: string; board?: string[]; pioVersion?: string; updated?: string };
  requests: { time: string; method: string; path: string; origin?: string; app?: boolean; status: number; ms: number }[];
  log: string[];
  pt4: { configured: boolean; connected: boolean; database?: string; error?: string; maxHand: number; cachedPlayers: number };
  update: { state: string; latest?: string; page?: string; message?: string; checked?: string };
  /** Game mode: PioSOLVER is off and every solver request is refused. */
  gameMode: boolean;
};

/** A save cut down for the phone, as the account has it. */
export type TreeRow = { id: string; group_name: string; file: string; board: string; turns: string; stamp: string; bytes: number; updated_at: string };

export type SpotRow = { id: string; name: string; updated_at: string };

export class ApiError extends Error {}
export class SignedOutError extends ApiError {}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(String(e));
  }
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (res.status === 401) throw new SignedOutError(data?.message ?? "Not signed in");
  if (!res.ok || !data) throw new ApiError(data?.message ?? (res.ok ? `aderugy-desktop sent an unreadable answer (HTTP ${res.status})` : `aderugy-desktop answered ${res.status}`));
  return data;
}

export const api = {
  config: () => req<AppConfig>("GET", "/app/config"),
  saveConfig: (c: Config) => req<{ message: string; config: Config }>("POST", "/app/config", c),
  status: () => req<BridgeStatus>("GET", "/api/status"),
  restartSolver: () => req<{ message: string }>("POST", "/app/restart"),
  setGameMode: (on: boolean) => req<{ on: boolean }>("POST", "/app/game-mode", { on }),
  checkUpdate: () => req<{ message: string }>("POST", "/app/update"),
  autostart: () => req<{ on: boolean }>("GET", "/app/autostart"),
  setAutostart: (on: boolean) => req<{ on: boolean }>("POST", "/app/autostart", { on }),
  openSolves: () => req<{ ok: boolean }>("POST", "/app/open-solves"),
  openData: () => req<{ ok: boolean }>("POST", "/app/open-data"),
  /** Signed in to aderugy.fr? */
  account: () => req<{ signedIn: boolean; email?: string }>("GET", "/app/account"),
  /** Opens the browser on the sign-in page; Settings polls account() after. */
  login: () => req<{ url: string; opened: boolean }>("POST", "/app/login"),
  logout: () => req<{ signedIn: boolean }>("POST", "/app/logout"),
  /** Settings kept on the aderugy.fr account (throws when signed out). */
  prefs: () => req<{ palette?: string; custom?: unknown }>("GET", "/app/prefs"),
  /** custom: the full list of the user's own palettes (CustomPalette[]). */
  savePrefs: (p: { palette: string; custom: unknown[] }) =>
    req<{ palette?: string; custom?: unknown }>("POST", "/app/prefs", p),
  /** PT4's hand tags. */
  handTags: () => req<{ tags: HandTag[] }>("GET", "/pt4/hand-tags"),
  /** PT4 cash hands with exactly these cards (PT4 numbers) within ±hours of at (wall time), nearest first. */
  findHands: (cards: [number, number], at: string, hours: number) =>
    req<{ hands: FoundHand[] }>(
      "GET",
      `/pt4/hands/find?cards=${cards.join(",")}&at=${encodeURIComponent(at)}&hours=${hours}`,
    ),
  /** Adds or removes a PT4 tag on a hand; the hand's tags afterwards. */
  setHandTag: (hand: number, tag: number, on: boolean) =>
    req<{ tags: number[] }>("POST", "/pt4/hand-tags", { hand, tag, on }),
  /** The hands a clicked link asked to replay, once ([] when there are none). */
  takeReplay: () => req<{ refs: string[] }>("POST", "/app/replay/take"),
  /** Spot studies saved on the account, most recent first (throw SignedOutError when signed out). */
  spots: () => req<SpotRow[]>("GET", "/app/spots"),
  spot: (id: string) => req<SpotRow & { data: unknown }>("GET", `/app/spots/${id}`),
  saveSpot: (id: string, name: string, data: unknown) => req<SpotRow>("PUT", `/app/spots/${id}`, { name, data }),
  deleteSpot: (id: string) => req<{ ok: boolean }>("DELETE", `/app/spots/${id}`),
  /** A trainer group's saves on the phone: trees on the account, one per save. */
  trees: (group: string) => req<TreeRow[]>("GET", `/app/trees/${group}`),
  saveTree: (group: string, tree: { name: string; file: string; board: string; turns: string; stamp: string; data: string }) => req<TreeRow>("PUT", `/app/trees/${group}`, tree),
  renameTrees: (group: string, name: string) => req<{ ok: boolean }>("PATCH", `/app/trees/${group}`, { name }),
  deleteTree: (group: string, id: string) => req<{ ok: boolean }>("DELETE", `/app/trees/${group}/${id}`),
  /** The user's ranges (poker_ranges rows). Throws SignedOutError when not signed in. */
  ranges: async (): Promise<RangeRow[]> => {
    const res = await fetch("/app/ranges", { cache: "no-store" });
    const body = (await res.json().catch(() => null)) as (RangeRow[] & { error?: string; message?: string }) | null;
    if (res.status === 401) throw new SignedOutError(body?.message ?? "Not signed in");
    if (!res.ok || !Array.isArray(body)) throw new ApiError(body?.message ?? (res.ok ? `aderugy-desktop sent an unreadable answer (HTTP ${res.status})` : `aderugy-desktop answered ${res.status}`));
    return body;
  },
};

/** localStorage, never throwing (the webview's storage can be unavailable). */
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or off: the choice just isn't remembered
  }
}
