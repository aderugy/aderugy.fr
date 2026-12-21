/* Mockup only: invented hands (made-up players) for the Replayer page. */

type P = [name: string, position: string, seat: number, stack: number, cards: string, won: number];
type H = { id: number; no: string; played: string; board: string[]; players: P[]; button: number; text: string; pot: number; rake: number; tags?: string[] };

const pt4 = (c: string) => "23456789TJQKA".indexOf(c[0]) + 1 + 13 * "cdhs".indexOf(c[1]);
const cards = (s: string) => (s.match(/../g) ?? []).map(pt4);

const HANDS: H[] = [
  {
    id: 384120, no: "20382316000165", played: "2026-12-06T11:01:47", button: 1, pot: 100.5, rake: 2.5, tags: ["Review"],
    board: ["Kd", "7h", "2c", "9s", "Kc"],
    players: [["aderugx", "BTN", 1, 50, "AhKs", 48], ["Nordlys", "SB", 2, 52.4, "QsQd", -50], ["petitpont", "BB", 3, 61.1, "", -0.5], ["Marlow", "EP", 4, 48.75, "", 0], ["zigzag88", "MP", 5, 50, "", 0], ["Tilleul", "CO", 6, 74.2, "", 0]],
    text: `*** PRE-FLOP ***
Marlow folds
zigzag88 folds
Tilleul folds
aderugx raises 0.75€ to 1.25€
Nordlys raises 4.25€ to 5.50€
petitpont folds
aderugx calls 4.25€
*** FLOP *** [Kd 7h 2c]
Nordlys bets 3.70€
aderugx calls 3.70€
*** TURN *** [Kd 7h 2c][9s]
Nordlys bets 12.60€
aderugx calls 12.60€
*** RIVER *** [Kd 7h 2c 9s][Kc]
Nordlys checks
aderugx bets 28.20€ and is all-in
Nordlys calls 28.20€
*** SHOW DOWN ***
aderugx shows [Ah Ks] (Trips of Kings)
Nordlys shows [Qs Qd] (Two pairs : Kings and Queens)
aderugx collected 98€ from pot`,
  },
  {
    id: 384127, no: "20382316000172", played: "2026-12-06T11:08:02", button: 6, pot: 7.75, rake: 0.4,
    board: ["Js", "Td", "4h", "3h"],
    players: [["aderugx", "SB", 1, 98.2, "Tc9c", -3.25], ["Nordlys", "BB", 2, 50, "", 4.1], ["petitpont", "EP", 3, 60.6, "", 0], ["Marlow", "MP", 4, 48.75, "", 0], ["zigzag88", "CO", 5, 50, "", 0], ["Tilleul", "BTN", 6, 74.2, "", -1.25]],
    text: `*** PRE-FLOP ***
petitpont folds
Marlow folds
zigzag88 folds
Tilleul raises 0.75€ to 1.25€
aderugx calls 1€
Nordlys calls 0.75€
*** FLOP *** [Js Td 4h]
aderugx checks
Nordlys checks
Tilleul checks
*** TURN *** [Js Td 4h][3h]
aderugx bets 2€
Nordlys raises 5€ to 7€
Tilleul folds
aderugx folds
Uncalled bet (5€) returned to Nordlys
Nordlys collected 7.35€ from pot`,
  },
  {
    id: 384139, no: "20382316000184", played: "2026-12-06T11:21:36", button: 3, pot: 101, rake: 2.5, tags: ["GoodHand"],
    board: ["8c", "5d", "2s", "Qh", "3c"],
    players: [["aderugx", "CO", 1, 50, "JdJc", -50], ["petitpont", "BTN", 3, 60.6, "", 0], ["Marlow", "SB", 4, 48.75, "", -0.25], ["zigzag88", "BB", 5, 66.3, "AsQs", 48.5]],
    text: `*** PRE-FLOP ***
aderugx raises 0.75€ to 1.25€
petitpont folds
Marlow folds
zigzag88 raises 4.75€ to 6€
aderugx raises 44€ to 50€ and is all-in
zigzag88 calls 44€
*** FLOP *** [8c 5d 2s]
*** TURN *** [8c 5d 2s][Qh]
*** RIVER *** [8c 5d 2s Qh][3c]
*** SHOW DOWN ***
zigzag88 shows [As Qs] (One pair : Queens)
aderugx shows [Jd Jc] (One pair : Jacks)
zigzag88 collected 98.50€ from pot`,
  },
];

function history(h: H): string {
  const pos = (p: string) => h.players.find((x) => x[1] === p)![0];
  const hero = h.players.find((p) => p[0] === "aderugx")!;
  return `Winamax Poker - CashGame - HandId: #${h.no.slice(0, 8)}-${Number(h.no.slice(8))}-1796554907 - Holdem no limit (0.25€/0.50€) - 2026/12/06 10:01:47 UTC
Table: 'Sample 15' 6-max (real money) Seat #${h.button} is the button
${h.players.map((p) => `Seat ${p[2]}: ${p[0]} (${p[3]}€)`).join("\n")}
*** ANTE/BLINDS ***
${pos("SB")} posts small blind 0.25€
${pos("BB")} posts big blind 0.50€
Dealt to aderugx [${hero[4].slice(0, 2)} ${hero[4].slice(2)}]
${h.text}
*** SUMMARY ***
Total pot ${h.pot}€ | Rake ${h.rake}€
Board: [${h.board.join(" ")}]`;
}

const find = (ref: string) => HANDS.find((h) => String(h.id) === ref || h.no === ref);

export function mockHand(ref: string) {
  const h = find(ref);
  if (!h) return null;
  const i = HANDS.indexOf(h);
  return {
    id: h.id,
    handNo: h.no,
    site: "Winamax",
    played: h.played,
    limit: "NL50",
    bb: 0.5,
    table: "Sample 15",
    players: h.players.map((p, k) => ({ id: k + 1, name: p[0], position: p[1], cards: cards(p[4]), won: p[5] })),
    tags: (h.tags ?? []).map((name, k) => ({ id: k + 1, name, icon: "tag_blue.png" })),
    history: history(h),
    prev: HANDS[i - 1]?.id ?? 0,
    next: HANDS[i + 1]?.id ?? 0,
  };
}

export function mockHandList(refs: string[]) {
  return refs.flatMap((ref) => {
    const h = find(ref);
    if (!h) return [];
    const me = h.players.find((p) => p[0] === "aderugx")!;
    return [{ ref, id: h.id, handNo: h.no, played: h.played, limit: "NL50", bb: 0.5, position: me[1], cards: cards(me[4]), won: me[5], board: h.board.map(pt4) }];
  });
}
