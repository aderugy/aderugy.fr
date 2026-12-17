/**
 * The bet/raise colours (lib/solver/colors ACTION_PALETTES), a per-user
 * setting. It is kept on the aderugy.fr account (Supabase user_metadata
 * "poker_palette", through /app/prefs) so it follows the user, and cached
 * here so the window starts with it, signed in or not.
 *
 * Colours are worked out when data loads and kept (strategies, reports,
 * ranges), so a change reloads the window rather than leaving old and new
 * colours side by side.
 */

import { DEFAULT_ACTION_PALETTE, isActionPalette, setActionPalette, type ActionPaletteId } from "@/lib/solver/colors";
import { api, load, store } from "./api";

const KEY = "aderugy-desktop.palette";

const cached = (): ActionPaletteId => {
  const p = load<unknown>(KEY, DEFAULT_ACTION_PALETTE);
  return isActionPalette(p) ? p : DEFAULT_ACTION_PALETTE;
};

/** Before the first render: the palette last used on this machine. */
export function applyCachedPalette(): void {
  setActionPalette(cached());
}

/** After start: the account's palette wins; reloads once if it differs. */
export async function syncPalette(): Promise<void> {
  try {
    const { palette } = await api.prefs();
    if (isActionPalette(palette) && palette !== cached()) {
      store(KEY, palette);
      location.reload();
    }
  } catch {
    // signed out or offline: keep the cached one
  }
}

export const currentPalette = cached;

/**
 * Saves the choice on the account (when signed in) and here, then reloads.
 * Returns an error message when the account could not be updated.
 */
export async function choosePalette(id: ActionPaletteId, signedIn: boolean): Promise<string | null> {
  let err: string | null = null;
  if (signedIn) {
    try {
      await api.savePrefs({ palette: id });
    } catch (e) {
      err = (e as Error).message;
    }
  }
  if (err) return err;
  store(KEY, id);
  location.reload();
  return null;
}
