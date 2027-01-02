/* Mockup only (npm run mock / npm run shots): a fake aderugy-desktop bridge
   answering the window's fetches with generated solver data and sample ranges,
   so the real pages render in any browser, without PioSOLVER, PT4 or Windows.
   When the window starts calling a new endpoint, answer it here too. */

/* The artifact frame may refuse storage: keep an in-memory one then. */
try {
  localStorage.setItem("__probe", "1");
  localStorage.removeItem("__probe");
} catch {
  const mem = new Map<string, string>();
  const shim = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  try {
    Object.defineProperty(window, "localStorage", { value: shim, configurable: true });
  } catch {
    /* nothing more to do */
  }
}

import { HUD_PINS, mockHud, mockNotes, saveMockNote } from "./hud";
import { mockHand, mockHandList } from "./hands";

const RANKS = "23456789TJQKA";
const SUITS = "cdhs";
const CARDS: string[] = [];
for (const r of RANKS) for (const s of SUITS) CARDS.push(r + s);
const ci = (c: string) => RANKS.indexOf(c[0]) * 4 + SUITS.indexOf(c[1]);

// Solver hand order: 2d2c 2h2c 2h2d … AsAh
const HANDS: [number, number][] = [];
for (let i = 1; i < 52; i++) for (let j = 0; j < i; j++) HANDS.push([i, j]);
const HAND_NAMES = HANDS.map(([a, b]) => CARDS[a] + CARDS[b]);

const CHIPS_START = 55;
const STACK = 975;

/* ---------------------------------------------------------------- utils */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}
const sig = (x: number) => 1 / (1 + Math.exp(-x));

/* ------------------------------------------------------------ evaluator */
function evalHand(cards: number[]): number {
  const counts = new Array(13).fill(0);
  const suits = [0, 0, 0, 0];
  const bySuit: number[][] = [[], [], [], []];
  for (const c of cards) {
    counts[c >> 2]++;
    suits[c & 3]++;
    bySuit[c & 3].push(c >> 2);
  }
  const straightHi = (mask: number) => {
    for (let hi = 12; hi >= 3; hi--) {
      let ok = true;
      for (let k = 0; k < 5; k++) {
        const r = hi - k < 0 ? 12 : hi - k;
        const rr = hi - k === -1 ? 12 : r;
        if (!(mask & (1 << rr))) ok = false;
      }
      if (ok) return hi;
    }
    // wheel
    if ((mask & 0b1000000001111) === 0b1000000001111) return 3;
    return -1;
  };
  let mask = 0;
  for (let r = 0; r < 13; r++) if (counts[r]) mask |= 1 << r;
  const fs = suits.findIndex((n) => n >= 5);
  if (fs >= 0) {
    let m = 0;
    for (const r of bySuit[fs]) m |= 1 << r;
    const sh = straightHi(m);
    if (sh >= 0) return 8e6 + sh;
    const top = bySuit[fs].sort((a, b) => b - a).slice(0, 5);
    return 5e6 + top.reduce((a, r) => a * 13 + r, 0);
  }
  const groups: [number, number][] = [];
  for (let r = 12; r >= 0; r--) if (counts[r]) groups.push([counts[r], r]);
  groups.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const kick = (skip: number[], n: number) =>
    groups
      .map((g) => g[1])
      .filter((r) => !skip.includes(r))
      .slice(0, n)
      .reduce((a, r) => a * 13 + r, 0);
  if (groups[0][0] === 4) return 7e6 + groups[0][1] * 13 + kick([groups[0][1]], 1);
  if (groups[0][0] === 3 && groups[1] && groups[1][0] >= 2) return 6e6 + groups[0][1] * 13 + groups[1][1];
  const sh = straightHi(mask);
  if (sh >= 0) return 4e6 + sh;
  if (groups[0][0] === 3) return 3e6 + groups[0][1] * 169 + kick([groups[0][1]], 2);
  if (groups[0][0] === 2 && groups[1] && groups[1][0] === 2)
    return 2e6 + groups[0][1] * 169 + groups[1][1] * 13 + kick([groups[0][1], groups[1][1]], 1);
  if (groups[0][0] === 2) return 1e6 + groups[0][1] * 2197 + kick([groups[0][1]], 3);
  return kick([], 5);
}

function drawBonus(h: [number, number], board: number[]): number {
  if (board.length >= 5) return 0;
  const all = [h[0], h[1], ...board];
  const flop = board.length === 3;
  let b = 0;
  for (let s = 0; s < 4; s++) {
    const n = all.filter((c) => (c & 3) === s).length;
    const mine = [h[0], h[1]].filter((c) => (c & 3) === s).length;
    if (n === 4 && mine > 0) b += flop ? 0.2 : 0.11;
  }
  let mask = 0;
  for (const c of all) mask |= 1 << (c >> 2);
  for (let lo = 0; lo <= 9; lo++) {
    let run = 0;
    for (let k = 0; k < 4; k++) if (mask & (1 << (lo + k))) run++;
    if (run === 4) {
      b += flop ? 0.14 : 0.08;
      break;
    }
  }
  return Math.min(0.32, b);
}

/* ------------------------------------------------------------- preflop */
function preflopScore([a, b]: [number, number]): number {
  const hi = Math.max(a >> 2, b >> 2);
  const lo = Math.min(a >> 2, b >> 2);
  const suited = (a & 3) === (b & 3);
  if (hi === lo) return 0.55 + (hi / 12) * 0.45;
  const gap = hi - lo - 1;
  return (hi / 12) * 0.55 + (lo / 12) * 0.3 + (suited ? 0.12 : 0) - Math.min(gap, 4) * 0.03;
}
const RANGE_IP = HANDS.map((h) => {
  const s = preflopScore(h);
  return s > 0.36 ? 1 : s > 0.32 ? 0.5 : 0;
});
const RANGE_OOP = HANDS.map((h) => {
  const s = preflopScore(h);
  if (s > 0.88) return 0.35; // most go in 3-bet pots
  return s > 0.3 ? 1 : s > 0.26 ? 0.6 : 0;
});

/* ---------------------------------------------------------------- tree */
type P = "OOP" | "IP";
type Pot = { oop: number; ip: number; start: number };
type St = {
  type: "ROOT" | "OOP_DEC" | "IP_DEC" | "SPLIT_NODE" | "END_NODE";
  player?: P;
  board: string[];
  pot: Pot;
  raises: number;
  acted: number; // decisions so far this street
  allIn: boolean;
};

function flopOf(file: string): string[] {
  const m = file.match(/([2-9TJQKA][cdhs]){3}/);
  return m ? [m[0].slice(0, 2), m[0].slice(2, 4), m[0].slice(4, 6)] : ["Kh", "7d", "2c"];
}

function walk(file: string, id: string): St {
  const toks = id.split(":");
  const board = flopOf(file);
  const pot: Pot = { oop: 0, ip: 0, start: CHIPS_START };
  if (toks.length === 1) return { type: "ROOT", board, pot, raises: 0, acted: 0, allIn: false };
  let actor: P = "OOP";
  let raises = 0;
  let acted = 0;
  let type: St["type"] = "OOP_DEC";
  for (const t of toks.slice(2)) {
    if (/^[2-9TJQKA][cdhs]$/.test(t)) {
      board.push(t);
      actor = "OOP";
      raises = 0;
      acted = 0;
      type = "OOP_DEC";
      continue;
    }
    const mine = actor === "OOP" ? pot.oop : pot.ip;
    const theirs = actor === "OOP" ? pot.ip : pot.oop;
    if (t === "f") return { type: "END_NODE", board, pot, raises, acted, allIn: false };
    if (t === "c") {
      if (theirs > mine || actor === "IP") {
        if (actor === "OOP") pot.oop = theirs;
        else pot.ip = Math.max(mine, theirs);
        const allIn = Math.max(pot.oop, pot.ip) >= STACK;
        type = board.length >= 5 || allIn ? "END_NODE" : "SPLIT_NODE";
        return walkRest(type, board, pot, raises, acted, allIn);
      }
      actor = "IP";
      acted++;
      type = "IP_DEC";
      continue;
    }
    const total = Number(t.slice(1));
    if (actor === "OOP") pot.oop = total;
    else pot.ip = total;
    if (theirs > mine) raises++;
    else raises = Math.max(raises, 0);
    actor = actor === "OOP" ? "IP" : "OOP";
    acted++;
    type = actor === "OOP" ? "OOP_DEC" : "IP_DEC";
  }
  return { type, player: actor, board, pot, raises, acted, allIn: false };
}
// A street ends: the tokens after it (a card) are handled by the caller via recursion on ids.
function walkRest(type: St["type"], board: string[], pot: Pot, raises: number, acted: number, allIn: boolean): St {
  return { type, board, pot, raises, acted, allIn };
}

// walk() returns early at a street end; ids that go past it need the card branch.
function state(file: string, id: string): St {
  const toks = id.split(":");
  // Find the last card token; walk segments so the early return at street end doesn't cut a later street.
  const board = flopOf(file);
  let pot: Pot = { oop: 0, ip: 0, start: CHIPS_START };
  if (toks.length === 1) return { type: "ROOT", board, pot, raises: 0, acted: 0, allIn: false };
  let seg: string[] = [];
  const segs: string[][] = [];
  const cards: string[] = [];
  for (const t of toks.slice(2)) {
    if (/^[2-9TJQKA][cdhs]$/.test(t)) {
      segs.push(seg);
      cards.push(t);
      seg = [];
    } else seg.push(t);
  }
  segs.push(seg);
  let st: St | null = null;
  for (let k = 0; k < segs.length; k++) {
    const b = [...board, ...cards.slice(0, k)];
    st = streetWalk(b, pot, segs[k]);
    pot = st.pot;
  }
  return st!;
}

function streetWalk(board: string[], pot0: Pot, toks: string[]): St {
  const pot = { ...pot0 };
  let actor: P = "OOP";
  let raises = 0;
  let acted = 0;
  for (const t of toks) {
    const mine = actor === "OOP" ? pot.oop : pot.ip;
    const theirs = actor === "OOP" ? pot.ip : pot.oop;
    if (t === "f") return { type: "END_NODE", board, pot, raises, acted, allIn: false };
    if (t === "c") {
      if (theirs > mine || actor === "IP") {
        if (actor === "OOP") pot.oop = Math.max(mine, theirs);
        else pot.ip = Math.max(mine, theirs);
        const allIn = Math.max(pot.oop, pot.ip) >= STACK;
        return { type: board.length >= 5 || allIn ? "END_NODE" : "SPLIT_NODE", board, pot, raises, acted, allIn };
      }
      actor = "IP";
      acted++;
      continue;
    }
    const total = Number(t.slice(1));
    if (theirs > mine) raises++;
    if (actor === "OOP") pot.oop = total;
    else pot.ip = total;
    actor = actor === "OOP" ? "IP" : "OOP";
    acted++;
  }
  return { type: actor === "OOP" ? "OOP_DEC" : "IP_DEC", player: actor, board, pot, raises, acted, allIn: false };
}
void walk;

function childTokens(st: St): string[] {
  if (st.type === "ROOT") return ["0"];
  if (st.type === "SPLIT_NODE") return CARDS.filter((c) => !st.board.includes(c));
  if (st.type === "END_NODE") return [];
  const p = st.player!;
  const mine = p === "OOP" ? st.pot.oop : st.pot.ip;
  const theirs = p === "OOP" ? st.pot.ip : st.pot.oop;
  const potNow = st.pot.oop + st.pot.ip + st.pot.start;
  const out: string[] = [];
  if (theirs > mine) {
    if (st.raises < 2 && theirs < STACK) {
      const add = theirs - mine;
      let to = Math.round(theirs + (potNow + add) * 0.7);
      if (to > STACK * 0.6) to = STACK;
      out.push("b" + to);
    }
    out.push("c", "f");
  } else {
    const sizes = st.board.length === 3 ? [0.75, 0.33] : st.board.length === 4 ? [1.25, 0.66] : [1.5, 0.66];
    const seen = new Set<number>();
    for (const s of sizes) {
      let to = Math.round(mine + potNow * s);
      if (to > STACK * 0.7) to = STACK;
      if (!seen.has(to)) {
        seen.add(to);
        out.push("b" + to);
      }
    }
    out.push("c");
  }
  return out;
}

function nodeJson(file: string, id: string) {
  const st = state(file, id);
  const kids = childTokens(st);
  const last = id === "r" ? undefined : id.split(":").pop();
  return {
    id,
    type: st.type,
    ...(st.player ? { player: st.player } : {}),
    ...(last ? { last } : {}),
    board: st.board,
    pot: st.pot,
    children: kids.length,
    flags: [],
    solved: true,
  };
}
const childIds = (file: string, id: string) =>
  childTokens(state(file, id)).map((t) => (id === "r" ? "r:0" : `${id}:${t}`));

/* ------------------------------------------------------------- solving */
type Solved = {
  ranges: Record<P, number[]>;
  equity: Record<P, (number | null)[]>;
  strategy?: number[][];
  ev?: Record<P, (number | null)[]>;
  childEv?: (number | null)[][];
};
const memo = new Map<string, Solved>();

function equities(board: number[], hero: number[], villain: number[]): (number | null)[] {
  const dead = new Set(board);
  const score = HANDS.map((h) => (dead.has(h[0]) || dead.has(h[1]) ? -1 : evalHand([h[0], h[1], ...board])));
  const vs = HANDS.map((_, i) => i)
    .filter((i) => villain[i] > 0 && score[i] >= 0)
    .sort((a, b) => score[a] - score[b]);
  const cum: number[] = [];
  let tot = 0;
  for (const i of vs) cum.push((tot += villain[i]));
  return HANDS.map((h, i) => {
    if (hero[i] <= 0 || score[i] < 0 || tot <= 0) return null;
    let lo = 0,
      hi = vs.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (score[vs[m]] < score[i]) lo = m + 1;
      else hi = m;
    }
    let tieEnd = lo;
    while (tieEnd < vs.length && score[vs[tieEnd]] === score[i]) tieEnd++;
    const below = lo > 0 ? cum[lo - 1] : 0;
    const ties = (tieEnd > 0 ? cum[tieEnd - 1] : 0) - below;
    const made = (below + ties / 2) / tot;
    const d = drawBonus(h, board);
    return Math.min(0.995, made + (1 - made) * d * 0.9);
  });
}

function solve(file: string, id: string): Solved {
  const key = file + "|" + id;
  const hit = memo.get(key);
  if (hit) return hit;
  const st = state(file, id);
  const board = st.board.map(ci);
  const dead = new Set(board);
  let ranges: Record<P, number[]>;
  if (id === "r" || id === "r:0") {
    ranges = { OOP: [...RANGE_OOP], IP: [...RANGE_IP] };
  } else {
    const parts = id.split(":");
    const parentId = parts.slice(0, -1).join(":");
    const parent = solve(file, parentId);
    const pst = state(file, parentId);
    ranges = { OOP: [...parent.ranges.OOP], IP: [...parent.ranges.IP] };
    if (pst.player && parent.strategy) {
      const k = childIds(file, parentId).indexOf(id);
      ranges[pst.player] = ranges[pst.player].map((r, h) => r * (parent.strategy![k]?.[h] ?? 0));
    }
  }
  for (const p of ["OOP", "IP"] as P[])
    ranges[p] = ranges[p].map((r, h) => (dead.has(HANDS[h][0]) || dead.has(HANDS[h][1]) ? 0 : r));
  const equity = {
    OOP: equities(board, ranges.OOP, ranges.IP),
    IP: equities(board, ranges.IP, ranges.OOP),
  };
  const out: Solved = { ranges, equity };
  if (st.player) {
    const p = st.player;
    const v: P = p === "OOP" ? "IP" : "OOP";
    const kids = childTokens(st);
    const mine = p === "OOP" ? st.pot.oop : st.pot.ip;
    const theirs = p === "OOP" ? st.pot.ip : st.pot.oop;
    const facing = theirs > mine;
    const potNow = st.pot.oop + st.pot.ip + st.pot.start;
    const odds = facing ? (theirs - mine) / (potNow + theirs - mine) : 0;
    const firstOOP = p === "OOP" && st.acted === 0;
    const strategy: number[][] = kids.map(() => new Array(1326).fill(0));
    const childEv: (number | null)[][] = kids.map(() => new Array(1326).fill(null));
    const ev: (number | null)[] = new Array(1326).fill(null);
    for (let h = 0; h < 1326; h++) {
      const e = equity[p][h];
      if (e == null || ranges[p][h] <= 0) continue;
      const d = drawBonus(HANDS[h], board);
      const j = hash(id + h);
      const j2 = hash(h + "x" + id);
      const w: number[] = [];
      kids.forEach((t, k) => {
        if (t === "f") w[k] = 0;
        else if (t === "c") w[k] = 0;
        else {
          const big = k === 0 && kids.filter((x) => x.startsWith("b")).length > 1;
          if (facing) w[k] = sig((e - 0.86) * 16) + (d > 0.12 && e < 0.45 ? 0.22 * j : 0);
          else if (big) w[k] = sig((e - 0.8) * 14) + (d > 0.1 && e < 0.45 ? 0.5 * j : 0) + (e < 0.2 ? 0.12 * j2 : 0);
          else w[k] = 0.65 * Math.exp(-(((e - 0.6) / 0.14) ** 2)) + (e < 0.28 ? 0.18 * j : 0);
          if (firstOOP) w[k] *= 0.3;
          w[k] *= 0.8 + 0.4 * j2;
        }
      });
      const aggr = Math.min(0.97, w.reduce((a, x) => a + x, 0));
      const sumB = w.reduce((a, x) => a + x, 0) || 1;
      kids.forEach((t, k) => {
        if (t.startsWith("b")) w[k] = (w[k] / sumB) * aggr;
      });
      const rest = 1 - aggr;
      if (facing) {
        const call = sig((e - odds - 0.04) * 11 + (d > 0.12 ? 1 : 0)) * rest;
        w[kids.indexOf("c")] = call;
        w[kids.indexOf("f")] = rest - call;
      } else w[kids.indexOf("c")] = rest;
      const realize = 0.72 + 0.55 * e;
      const base = potNow * e * realize - (facing ? 0 : 0);
      let nodeEv = 0;
      const maxW = Math.max(...w);
      kids.forEach((t, k) => {
        strategy[k][h] = Math.max(0, w[k]);
        const cev = t === "f" ? 0 : Math.max(0, base * (1 + 0.12 * (w[k] - maxW)) - (t === "c" && facing ? (theirs - mine) * (1 - e) * 0.6 : 0));
        childEv[k][h] = cev;
        nodeEv += strategy[k][h] * cev;
      });
      ev[h] = nodeEv;
    }
    const vev = equity[v].map((e) => (e == null ? null : potNow * e * (0.72 + 0.55 * e)));
    out.strategy = strategy;
    out.childEv = childEv;
    out.ev = { [p]: ev, [v]: vev } as Record<P, (number | null)[]>;
  }
  memo.set(key, out);
  return out;
}

const wmean = (vals: (number | null)[], w: number[]) => {
  let s = 0,
    t = 0;
  vals.forEach((x, i) => {
    if (x != null && w[i] > 0) {
      s += x * w[i];
      t += w[i];
    }
  });
  return t > 0 ? s / t : null;
};

function decision(file: string, id: string) {
  const st = state(file, id);
  const s = solve(file, id);
  const p = st.player!;
  const v: P = p === "OOP" ? "IP" : "OOP";
  const rnd = (a: (number | null)[]) => a.map((x) => (x == null ? null : Math.round(x * 10000) / 10000));
  return {
    file,
    node: nodeJson(file, id),
    children: childIds(file, id).map((c) => nodeJson(file, c)),
    player: p,
    strategy: s.strategy!.map(rnd),
    range: rnd(s.ranges[p]),
    villainRange: rnd(s.ranges[v]),
    stats: {
      unit: "chips",
      equity: rnd(s.equity[p]),
      equityWeights: s.ranges[p],
      equityTotal: wmean(s.equity[p], s.ranges[p]),
      ev: rnd(s.ev![p]),
      evWeights: s.ranges[p],
      childEv: s.childEv!.map(rnd),
      villainEquity: rnd(s.equity[v]),
      villainEquityWeights: s.ranges[v],
      villainEquityTotal: wmean(s.equity[v], s.ranges[v]),
      villainEv: rnd(s.ev![v]),
      villainEvWeights: s.ranges[v],
      notes: [],
    },
    ms: 412,
  };
}

function runouts(file: string, id: string, after: string | null) {
  const st = state(file, id);
  const cards = CARDS.filter((c) => !st.board.includes(c)).map((card) => {
    const dealtId = `${id}:${card}`;
    const nid = after ? `${dealtId}:${after}` : dealtId;
    const nst = state(file, nid);
    const s = solve(file, nid);
    const kids = childIds(file, nid);
    const strat = s.strategy && nst.player ? s.strategy.map((row) => wmean(row, s.ranges[nst.player!])) : undefined;
    return {
      card,
      node: nodeJson(file, nid),
      ...(after ? { dealt: nodeJson(file, dealtId) } : {}),
      children: kids.map((c) => nodeJson(file, c)),
      ...(strat ? { strategy: strat } : {}),
      equity: { OOP: wmean(s.equity.OOP, s.ranges.OOP), IP: wmean(s.equity.IP, s.ranges.IP) },
      ev: s.ev
        ? { OOP: wmean(s.ev.OOP, s.ranges.OOP), IP: wmean(s.ev.IP, s.ranges.IP) }
        : { OOP: null, IP: null },
      notes: [],
    };
  });
  return { file, node: nodeJson(file, id), cards, ms: 2300 };
}

/* --------------------------------------------------------------- files */
const now = "2026-12-08T21:14:00Z";
const FILES: Record<string, { name: string; kind: "dir" | "cfr" }[]> = {
  "": [
    { name: "SRP", kind: "dir" },
    { name: "3BP", kind: "dir" },
    { name: "Limped", kind: "dir" },
  ],
  SRP: [
    { name: "BB vs BTN", kind: "dir" },
    { name: "BB vs CO", kind: "dir" },
    { name: "BTN vs CO", kind: "dir" },
    { name: "SB vs BTN", kind: "dir" },
  ],
  "SRP/BB vs BTN": ["Kh7d2c", "As8d3c", "Qs9h4d", "Jc8c3h", "Td9d6s", "8h5d3d", "7c6c2h", "Ah Kd 5s".replace(/ /g, ""), "6s4h4c", "KsQd8h"].map(
    (n) => ({ name: n + ".cfr", kind: "cfr" as const }),
  ),
  "3BP": [{ name: "BTN vs SB", kind: "dir" }],
  "3BP/BTN vs SB": ["AhQd5s", "Ts9s8h", "Kc6d2h"].map((n) => ({ name: n + ".cfr", kind: "cfr" as const })),
  Limped: [],
};

/* -------------------------------------------------------------- ranges */
const rangeRow = (grp: string, hero: string, villain: string | null, range: string, sort = 0) => ({
  collection: "Sample",
  grp,
  name: hero,
  hero,
  villain,
  variant: "",
  range,
  sort,
});
const SAMPLE_RANGES = [
  rangeRow("OR", "CO", null, "22+,A2s+,K6s+,Q8s+,J8s+,T8s+,97s+,86s+,75s+,65s,54s,A8o+,KTo+,QTo+,JTo"),
  rangeRow("OR", "BTN", null, "22+,A2s+,K2s+,Q4s+,J6s+,T6s+,96s+,85s+,74s+,63s+,53s+,43s,A2o+,K8o+,Q9o+,J9o+,T8o+,98o"),
  rangeRow("OR", "SB", null, "22+,A2s+,K2s+,Q2s+,J4s+,T6s+,96s+,85s+,75s+,64s+,54s,A2o+,K7o+,Q9o+,J9o+,T9o"),
  rangeRow("3bet", "BB", "BTN", "TT+,AQs+,AKo,[50]A5s,A4s,KJs,QJs,76s[/50]"),
  rangeRow("Call", "BB", "BTN", "22-99,A2s-AJs,K2s+,Q6s+,J7s+,T7s+,97s+,86s+,75s+,64s+,54s,A9o-AQo,KTo+,QTo+,JTo"),
  rangeRow("3bet", "SB", "BTN", "99+,AJs+,KQs,AQo+,[50]A5s,A4s,KJs,QJs,JTs[/50]"),
  rangeRow("C3bet", "BTN", "BB", "77-QQ,AJs,AQs,KQs,QJs,JTs,T9s,AQo"),
  rangeRow("4bet", "BTN", "BB", "KK+,AKs,[50]A5s,AKo[/50]"),
];

/* --------------------------------------------------------------- fetch */
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const status = {
  version: "0.9.4",
  status: { state: "ready", pioVersion: "3.0 Edge", file: "SRP/BB vs BTN/Kh7d2c.cfr", board: ["Kh", "7d", "2c"] },
  requests: [
    { time: now, method: "GET", path: "/api/decision?file=SRP/BB%20vs%20BTN/Kh7d2c.cfr&id=r:0", app: true, status: 200, ms: 42 },
    { time: now, method: "GET", path: "/api/runouts?file=SRP/BB%20vs%20BTN/Kh7d2c.cfr&id=r:0:c", app: true, status: 200, ms: 318 },
    { time: now, method: "GET", path: "/pt4/players?site=ps", origin: "https://aderugy.fr", status: 200, ms: 12 },
    { time: now, method: "GET", path: "/api/node?id=r:0:b30", origin: "https://aderugy.fr", status: 404, ms: 3 },
  ],
  log: ["19:02:11 bridge listening on 127.0.0.1:7878", "19:02:12 pio: started PioSOLVER 3.0 Edge", "19:02:14 pt4: connected to PT4 DB (284113 hands)", "19:05:40 pio: loaded SRP/BB vs BTN/Kh7d2c.cfr"],
  pt4: { configured: true, connected: true, database: "PT4 DB", maxHand: 284113, cachedPlayers: 37 },
  update: { state: "up_to_date", latest: "0.9.4", checked: now },
  gameMode: false,
};

let autostartOn = true;
const appConfig = {
  version: "0.9.4",
  configPath: "C:/Users/You/AppData/Roaming/aderugy-desktop/config.json",
  dataDir: "C:/Users/You/AppData/Roaming/aderugy-desktop",
  listenPort: 7878,
  config: {
    pioPath: "C:/PioSOLVER/PioSOLVER3-edge.exe",
    solvesDir: "D:/Poker/Solvers",
    port: 7878,
    allowedOrigins: ["https://aderugy.fr", "http://localhost:3000"],
    idleMinutes: 30,
    pt4: "postgres://aderugy_ro:secret@localhost:5432/PT4%20DB",
    autoUpdate: true,
    supabaseUrl: "",
    supabaseKey: "",
  },
};
// Spot studies kept on the account (/app/spots), in memory: two saved ones to list.
// (spot.ts loads lazily: static imports would run before the storage shim above.)
const SPOTS = new Map<string, { id: string; name: string; data: unknown; updated_at: string }>();
let spotsSeeded = false;
async function spotsRoute(path: string, init?: RequestInit): Promise<Response> {
  if (!spotsSeeded) {
    spotsSeeded = true;
    const { sampleSpot } = await import("../src/spot");
    for (const [name, mins] of [["SRP BTN vs BB · K72r · AQo", 95], ["3BP SB vs BTN · T98ss · JJ", 60 * 26]] as const) {
      const s = sampleSpot();
      SPOTS.set(s.id!, { id: s.id!, name, data: { ...s, name }, updated_at: new Date(Date.now() - mins * 60_000).toISOString() });
    }
  }
  const id = path.split("/")[3];
  const method = init?.method ?? "GET";
  const row = (r: { id: string; name: string; updated_at: string }) => ({ id: r.id, name: r.name, updated_at: r.updated_at });
  if (!id) return json([...SPOTS.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(row));
  if (method === "PUT") {
    const b = JSON.parse(String(init!.body));
    const r = { id, name: b.name, data: b.data, updated_at: new Date().toISOString() };
    SPOTS.set(id, r);
    return json(row(r));
  }
  if (method === "DELETE") return (SPOTS.delete(id), json({ ok: true }));
  const r = SPOTS.get(id);
  return r ? json(r) : json({ error: "not_found", message: "No such spot" }, 404);
}

// A trainer group's saves on the phone (/app/trees), in memory.
type TreeRow = { id: string; group: string; group_name: string; file: string; board: string; turns: string; stamp: string; bytes: number; updated_at: string };
const TREES: TreeRow[] = [];
function treesRoute(path: string, init?: RequestInit): Response {
  const [group, id] = path.split("/").slice(3);
  const method = init?.method ?? "GET";
  const mine = TREES.filter((t) => t.group === group);
  if (method === "PUT") {
    const { name, data, ...b } = JSON.parse(String(init!.body)) as { name: string; data: string; file: string; board: string; turns: string; stamp: string };
    const old = mine.find((t) => t.file === b.file);
    const row = { ...b, id: old?.id ?? crypto.randomUUID(), group, group_name: name, bytes: data.length, updated_at: new Date().toISOString() };
    if (old) TREES.splice(TREES.indexOf(old), 1);
    TREES.push(row);
    return json(row);
  }
  if (method === "PATCH") for (const t of mine) t.group_name = (JSON.parse(String(init!.body)) as { name: string }).name;
  if (method === "DELETE") TREES.splice(TREES.findIndex((t) => t.id === id), 1);
  return json(method === "GET" ? mine : { ok: true });
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw, "http://127.0.0.1:7878");
  const q = (k: string) => u.searchParams.get(k);
  const path = u.pathname;
  if (!/^\/(api|app|pt4)\//.test(path)) return realFetch(input, init);
  await new Promise((r) => setTimeout(r, 60));
  try {
    if (path === "/app/spots" || path.startsWith("/app/spots/")) return await spotsRoute(path, init);
    if (path.startsWith("/app/trees/")) return treesRoute(path, init);
    switch (path) {
      case "/api/status":
        return json(status);
      case "/api/health":
        return json({ bridge: "aderugy-desktop", version: status.version, status: status.status, solvesDir: "C:/PioSOLVER/Saves" });
      case "/api/hand-order":
        return json({ hands: HAND_NAMES });
      case "/api/files": {
        const dir = q("dir") ?? "";
        const list = FILES[dir];
        if (!list) return json({ error: "not_found", message: "No such folder" }, 404);
        return json({
          dir,
          entries: list.map((e) => ({ ...e, path: dir ? `${dir}/${e.name}` : e.name, modified: now, size: e.kind === "cfr" ? 48_000_000 : undefined })),
        });
      }
      case "/api/tree": {
        const file = q("file")!;
        const s = solve(file, "r:0");
        return json({
          file,
          board: flopOf(file),
          root: nodeJson(file, "r"),
          first: nodeJson(file, "r:0"),
          effectiveStack: STACK,
          modified: Date.parse(now),
          info: {},
          infoBoardMatches: true,
          ranges: { oop: s.ranges.OOP, ip: s.ranges.IP },
        });
      }
      case "/api/node": {
        const file = q("file")!;
        const id = q("id")!;
        return json({ file, node: nodeJson(file, id), children: childIds(file, id).map((c) => nodeJson(file, c)) });
      }
      case "/api/decision":
        return json(decision(q("file")!, q("id")!));
      case "/api/runouts":
        return json(runouts(q("file")!, q("id")!, q("after")));
      case "/app/account":
        return json({ signedIn: true, email: "signed-in@example.com" });
      case "/app/ranges":
        return json(SAMPLE_RANGES);
      case "/app/autostart":
        if (init?.method === "POST") autostartOn = JSON.parse(String(init.body)).on;
        return json({ on: autostartOn });
      case "/app/config":
        if (init?.method === "POST") {
          appConfig.config = JSON.parse(String(init.body));
          return json({ message: "Saved (mockup: nothing written)", config: appConfig.config });
        }
        return json(appConfig);
      case "/app/prefs":
        if (init?.method === "POST") return json(JSON.parse(String(init.body)));
        return json({
          palette: JSON.parse(localStorage.getItem("aderugy-desktop.palette") ?? '"pio"'),
          custom: JSON.parse(localStorage.getItem("aderugy-desktop.customPalettes") ?? "[]"),
        });
      case "/pt4/status":
        return json({ ...status.pt4, notesVersion: "1" });
      case "/pt4/limits":
        return json({ limits: [{ id: 1, name: "NL50", bb: 0.5, currency: "€", hands: 284113 }] });
      case "/pt4/players":
        return json({ players: HUD_PINS.filter((p) => p.name.toLowerCase().includes((q("q") ?? "").toLowerCase())) });
      case "/pt4/hud":
        return json({ maxHand: 284113, players: q("ids")!.split(",").map((id) => mockHud(Number(id))), ms: 3 });
      case "/pt4/notes":
        if (init?.method === "POST") return json({ note: saveMockNote(JSON.parse(String(init.body))) });
        return json({ notes: mockNotes(q("ids")!.split(",")) });
      case "/pt4/autonotes":
        return json({ autonotes: {} });
      case "/pt4/reload":
        return json({ players: HUD_PINS.length });
      case "/pt4/hand": {
        const hand = mockHand(q("id") ?? q("no") ?? "");
        return hand ? json(hand) : json({ error: "not_found", message: "No such cash hand in the PT4 database" }, 404);
      }
      case "/pt4/hands":
        return json({ hands: mockHandList(JSON.parse(String(init?.body)).refs) });
      case "/app/replay/take":
        return json({ refs: [] });
      case "/app/restart":
        return json({ message: "Solver restarted" });
      case "/app/update":
        return json({ message: "Up to date (v0.9.4)" });
      case "/app/open-solves":
      case "/app/open-data":
        return json({ ok: true });
      case "/app/login":
        return json({ url: "https://aderugy.fr/login", opened: true });
      case "/app/logout":
        return json({ signedIn: false });
      default:
        return json({ error: "mock", message: "Not in the mockup" }, 404);
    }
  } catch (e) {
    return json({ error: "mock", message: String(e) }, 500);
  }
};

export {};
