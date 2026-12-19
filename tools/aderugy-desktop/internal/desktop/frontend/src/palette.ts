/**
 * The action colours (lib/solver/colors), a per-user setting: the palette in
 * use (a built-in id or a custom palette's) and the user's own palettes. Both
 * are kept on the aderugy.fr account (Supabase user_metadata "poker_palette"
 * and "poker_custom_palettes", through /app/prefs) so they follow the user,
 * and cached here so the window starts with them, signed in or not.
 *
 * Colours are worked out when data loads and kept (strategies, reports,
 * ranges), so a change to the colours in use reloads the window rather than
 * leaving old and new colours side by side.
 */

import {
  DEFAULT_ACTION_PALETTE,
  cleanCustomPalettes,
  paletteColors,
  setActionPalette,
  type CustomPalette,
} from "@/lib/solver/colors";
import { api, load, store } from "./api";

const KEY = "aderugy-desktop.palette";
const CUSTOM_KEY = "aderugy-desktop.customPalettes";

export interface PaletteState {
  palette: string;
  custom: CustomPalette[];
}

/** The id stands for a palette in this list (or a built-in one). */
const valid = (id: unknown, custom: CustomPalette[]): id is string =>
  typeof id === "string" && paletteColors(id, custom) != null;

const cached = (): PaletteState => {
  const custom = cleanCustomPalettes(load<unknown>(CUSTOM_KEY, []));
  const p = load<unknown>(KEY, DEFAULT_ACTION_PALETTE);
  return { palette: valid(p, custom) ? p : DEFAULT_ACTION_PALETTE, custom };
};

const cache = (s: PaletteState) => {
  store(KEY, s.palette);
  store(CUSTOM_KEY, s.custom);
};

/** What the colours look like: two states that draw the same need no reload. */
const drawn = (s: PaletteState) => JSON.stringify(paletteColors(s.palette, s.custom));

/** Before the first render: the palette last used on this machine. */
export function applyCachedPalette(): void {
  const s = cached();
  setActionPalette(s.palette, s.custom);
}

/** After start: the account's palettes win; reloads once if the colours differ. */
export async function syncPalette(): Promise<void> {
  try {
    const r = await api.prefs();
    const custom = cleanCustomPalettes(r.custom);
    const next = { palette: valid(r.palette, custom) ? r.palette : DEFAULT_ACTION_PALETTE, custom };
    const now = cached();
    if (JSON.stringify(next) === JSON.stringify(now)) return;
    cache(next);
    if (drawn(next) !== drawn(now)) location.reload();
    else window.dispatchEvent(new Event(PALETTES_CHANGED));
  } catch {
    // signed out or offline: keep the cached ones
  }
}

/** Fired when the custom palettes change without a reload (Settings listens). */
export const PALETTES_CHANGED = "aderugy-desktop.palettes-changed";

export const currentPalettes = cached;

/**
 * Saves the palettes on the account (when signed in) and here; reloads when
 * the colours in use change. Returns an error message when the account could
 * not be updated (nothing is changed then).
 */
export async function savePalettes(next: PaletteState, signedIn: boolean): Promise<string | null> {
  const s = { palette: valid(next.palette, next.custom) ? next.palette : DEFAULT_ACTION_PALETTE, custom: next.custom };
  if (signedIn) {
    try {
      await api.savePrefs(s);
    } catch (e) {
      return (e as Error).message;
    }
  }
  const before = cached();
  cache(s);
  if (drawn(s) !== drawn(before)) location.reload();
  else window.dispatchEvent(new Event(PALETTES_CHANGED));
  return null;
}
