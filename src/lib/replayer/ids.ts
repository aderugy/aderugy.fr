/**
 * Hand ids out of pasted text: PT4 id_hands, Winamax HandIds or hand numbers,
 * Betclic's 26-character ids, or replayer links, one per line or separated by
 * anything. Words, dates, amounts and list numbers around them are skipped.
 */

/** As many as the app reads at once. */
export const MAX_HANDS = 500;

const LINK = /\/(?:replay|replayer)\/([0-9A-Za-z._,%-]+)/;

function refOf(token: string): string | null {
  const t = token.replace(/^#/, "");
  if (/^\d{1,30}$/.test(t)) return t.replace(/^0+(?=\d)/, "");
  // Winamax's HandId ends with a Unix time: a date has the same shape.
  if (/^\d+-\d+-\d{9,}$/.test(t)) return t;
  if (/^(?=.*\d)(?=.*[A-Z])[0-9A-Z]{16,32}$/.test(t)) return t;
  return null;
}

/** The hands named in `text`, in order, each once, at most MAX_HANDS. */
export function parseHandIds(text: string): string[] {
  const out = new Set<string>();
  for (const word of text.split(/[\s;|"'`()[\]<>]+/)) {
    const link = LINK.exec(word)?.[1];
    // "1." or "2)" in front of a line is its number in a list.
    if (!link && /^\d{1,3}\.$/.test(word)) continue;
    // Outside a link a comma only separates when it isn't a decimal ("0,50").
    const parts = link ? link.split(/,|%2C/i) : /^\d+,\d{1,2}$/.test(word) ? [] : word.split(",");
    for (const p of parts) {
      const ref = refOf(p.replace(/[.:]+$/, ""));
      if (ref) out.add(ref);
      if (out.size === MAX_HANDS) return [...out];
    }
  }
  return [...out];
}

/** How the app is asked for one hand: PT4's id_hand is short, a room's number long. */
export function handRef(ref: string): { id: number } | { no: string } {
  return /^\d{1,10}$/.test(ref) ? { id: Number(ref) } : { no: ref };
}
