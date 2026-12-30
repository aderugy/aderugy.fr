/* Mockup only: a made-up PT4 table for the HUD page, one player per kind of note. */
import layout from "@/lib/hud/layout.json";
import type { PlayerHud, Pt4Note, StatValues } from "@/lib/hud/types";

const PLAYERS = [
  { id: 1, name: "Bluebird_7", color: 2, hands: 4210, vpip: 24, pfr: 19 },
  { id: 2, name: "CallStation", color: 7, hands: 1830, vpip: 47, pfr: 8 },
  { id: 3, name: "Dorian88", color: 0, hands: 322, vpip: 27, pfr: 21 },
  { id: 4, name: "GrindMachine", color: 4, hands: 12650, vpip: 22, pfr: 18 },
  { id: 5, name: "lemonTree", color: 1, hands: 968, vpip: 33, pfr: 14 },
  { id: 6, name: "Papillon", color: 6, hands: 2475, vpip: 29, pfr: 25 },
];

export const HUD_PINS = PLAYERS.map(({ id, name, hands }) => ({ id, name, site: "PokerStars", hands }));

const statNames = new Set(
  layout.groups.flatMap((g) => g.items.flatMap((i) => ("stat" in i && i.stat ? [i.stat as string] : []))),
);

export function mockHud(id: number): PlayerHud {
  const p = PLAYERS.find((x) => x.id === id) ?? PLAYERS[0];
  const stats: Record<string, StatValues> = {};
  let n = id * 7;
  for (const s of statNames) {
    const pct = s === "VPIP" ? p.vpip : s === "PFR" ? p.pfr : 5 + ((n += 13) % 60);
    stats[s] = Array.from({ length: 7 }, (_, pos) => {
      const of = Math.round(p.hands / (pos ? 6 : 1));
      return [Math.round((of * pct) / 100), of];
    });
  }
  return { id: p.id, name: p.name, site: "PokerStars", hands: p.hands, total: p.hands, stats, ms: 2 };
}

const notes: Record<string, Pt4Note> = {};
for (const p of PLAYERS)
  if (p.color)
    notes[p.id] = { player: p.id, id: p.id, color: p.color, date: "2026-12-08T21:14:00", text: "Calls the river too wide.\n3bets AhKs, folds to 4bet.", rich: false };

export const mockNotes = (ids: string[]) => Object.fromEntries(ids.filter((i) => notes[i]).map((i) => [i, notes[i]]));

export function saveMockNote(body: { player: number; color: number; text: string }) {
  return (notes[body.player] = { ...body, id: body.player, date: new Date().toISOString().slice(0, 19), rich: false });
}
