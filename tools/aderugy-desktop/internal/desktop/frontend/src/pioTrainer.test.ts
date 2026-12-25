import assert from "node:assert/strict";
import { test } from "node:test";
import { RANKS } from "@/lib/solver/cards";
import type { PioDecision, PioNode, PioPlayer, PioTree } from "@/lib/solver/pio";
import { framesAfter } from "@/lib/trainer/replay";
import { noteAnswer, parseSpots, spotOf, tagCounts, toggleTag } from "./trainerTags";
import { decodeTree, encodeTree, exportTree, inSteps, treeSource } from "@/lib/trainer/savedTree";
import { sceneFromState } from "@/lib/trainer/scene";
import { addMember, addToStats, answerTally, boardOf, covered, dealBoth, evLoss, expand, fileBag, grade, handTally, NO_STATS, parseGroups, playOn, rollMiss, startHand, startSpot, stopsHand, turnsOf, type PioHand, type Source, type Streets } from "./pioTrainer";

const CARDS = [...RANKS].reverse().flatMap((r) => ["c", "d", "h", "s"].map((s) => r + s));
const ORDER = CARDS.flatMap((a, i) => CARDS.slice(0, i).map((b) => a + b));
const idx = (a: string, b: string) => ORDER.findIndex((h) => h === a + b || h === b + a);
const vec = (f: (h: string) => number) => ORDER.map(f);
const only = (...hands: number[]) => ORDER.map((_, i) => (hands.includes(i) ? 1 : 0));

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const FLOP = ["Kh", "7d", "2c"];
const STACK = 400;

/** A small tree by rules: check / bet pot, call / fold facing a bet. Pot 100 chips. */
function nodeAt(id: string): PioNode {
  const board = [...FLOP];
  const pot = { oop: 0, ip: 0, start: 100 };
  let who: PioPlayer | undefined = "OOP";
  let type = "OOP_DEC";
  for (const t of id.split(":").slice(2)) {
    if (/^[2-9TJQKA][cdhs]$/.test(t)) {
      board.push(t);
      who = "OOP";
      type = "OOP_DEC";
      continue;
    }
    const facing = pot.oop !== pot.ip;
    if (t === "f") [who, type] = [undefined, "END_NODE"];
    else if (t === "c" && !facing && who === "OOP") [who, type] = ["IP", "IP_DEC"];
    else if (t === "c") {
      pot.oop = pot.ip = Math.max(pot.oop, pot.ip);
      who = undefined;
      type = board.length === 5 || pot.oop >= STACK ? "END_NODE" : "SPLIT_NODE";
    } else {
      pot[who === "OOP" ? "oop" : "ip"] = Number(t.slice(1));
      who = who === "OOP" ? "IP" : "OOP";
      type = `${who}_DEC`;
    }
  }
  return { id, type, player: who, last: id.split(":").pop(), board, pot, children: 2, flags: [], solved: true };
}

function kids(n: PioNode): string[] {
  if (n.type === "SPLIT_NODE") return CARDS.filter((c) => !n.board.includes(c));
  if (n.type === "END_NODE") return [];
  if (n.pot.oop !== n.pot.ip) return ["c", "f"];
  return [`b${Math.min(STACK, n.pot.oop + n.pot.start + 2 * n.pot.oop)}`, "c"];
}

const asked: string[] = [];
const source = (over: { oop?: number[]; ip?: number[]; strategy?: (n: PioNode, k: number) => number; range?: (n: PioNode) => number } = {}): Source => ({
  tree: async (file) =>
    ({
      file,
      board: FLOP,
      root: nodeAt("r"),
      first: nodeAt("r:0"),
      effectiveStack: STACK,
      info: {},
      infoBoardMatches: true,
      ranges: { oop: over.oop ?? vec(() => 1), ip: over.ip ?? vec(() => 1) },
    }) as PioTree,
  node: async (_f, id) => ({ children: kids(nodeAt(id)).map((t) => nodeAt(`${id}:${t}`)) }),
  decision: async (file, id) => {
    asked.push(id);
    const node = nodeAt(id);
    const ks = kids(node);
    return {
      file,
      node,
      children: ks.map((t) => nodeAt(`${id}:${t}`)),
      player: node.player!,
      strategy: ks.map((_, k) => vec(() => over.strategy?.(node, k) ?? 1 / ks.length)),
      range: vec(() => over.range?.(node) ?? 1),
      villainRange: vec(() => 1),
      stats: { childEv: ks.map((_, k) => vec(() => 20 * (k + 1))) },
      ms: 1,
    } as unknown as PioDecision;
  },
  handOrder: async () => ORDER,
});

const FILE = "3BP SB vs BTN/Kh7d2c.cfr";

test("deals two combos off the board that share no card", () => {
  const rand = rng(7);
  for (let i = 0; i < 300; i++) {
    const d = dealBoth(vec(() => 1), vec(() => 1), ORDER, FLOP, rand)!;
    const cards = [...FLOP, ...[d.OOP, d.IP].flatMap((h) => [ORDER[h].slice(0, 2), ORDER[h].slice(2)])];
    assert.equal(new Set(cards).size, 7);
  }
  const aa = idx("As", "Ah");
  assert.equal(dealBoth(only(aa), only(aa), ORDER, FLOP, rand), null);
});

test("deals in proportion to both ranges, card removal included", () => {
  // IP has AsAh or QsQh; OOP always holds the As: IP can only have queens.
  const rand = rng(3);
  for (let i = 0; i < 50; i++) {
    const d = dealBoth(only(idx("As", "Kd")), only(idx("As", "Ah"), idx("Qs", "Qh")), ORDER, FLOP, rand)!;
    assert.equal(d.IP, idx("Qs", "Qh"));
  }
});

async function playAll(src: Source, seed: number, streets: Streets = "all"): Promise<PioHand> {
  const rand = rng(seed);
  let h = await startHand(src, FILE, "both", { rand, streets });
  while (h.pending) {
    const s = sceneFromState({ state: h.state, heroSeat: h.heroSeat, villainSeat: h.villainSeat, stackBb: 0, heroActions: h.pending.actions });
    // What the button says is what the solver's child has in it.
    h.pending.data.children.forEach((c, i) => {
      const put = h.table.hero === "OOP" ? c.pot.oop - h.table.street.oop : c.pot.ip - h.table.street.ip;
      const now = s.seats.find((x) => x.role === "hero")!.bet;
      if (s.actions[i].kind === "bet") assert.ok(Math.abs(s.actions[i].amountBb! - put / 10) < 1e-6);
      if (s.actions[i].kind === "call") assert.ok(Math.abs(s.actions[i].amountBb! + now - put / 10) < 1e-6);
    });
    h = await playOn(src, grade(h, Math.floor(rand() * h.pending.actions.length)), { rand, streets });
  }
  return h;
}

test("a hand plays to a real end, chips conserved at every step", async () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 150; seed++) {
    const h = await playAll(source(), seed);
    seen.add(h.end!.reason);
    for (const s of h.steps) {
      const { center, bets, stacks, board } = s.after;
      const total = center + Object.values(bets).reduce((a, b) => a + b, 0) + Object.values(stacks).reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(total - (10 + 2 * 40)) < 1e-6, `${s.nodeId}: ${total}`);
      const out = [...board, h.combo!.slice(0, 2), h.combo!.slice(2), h.villainCombo!.slice(0, 2), h.villainCombo!.slice(2)];
      assert.equal(new Set(out).size, out.length);
    }
    assert.ok(framesAfter(h, h.decisions.length - 1).at(-1)!.end);
  }
  assert.deepEqual([...seen].sort(), ["allin", "fold", "showdown"]);
});

test("flop and turn: the hand never sees a river", async () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 80; seed++) {
    const h = await playAll(source(), seed, "turn");
    seen.add(`${h.state.board.length} ${h.end!.reason}`);
  }
  assert.ok(seen.has("4 end_of_street"));
  assert.ok([...seen].every((s) => !s.startsWith("5") && s !== "3 end_of_street"), [...seen].join());
  const old = parseGroups([{ id: "a", name: "A", oneStreet: true }, { id: "b", name: "B" }, { id: "c", name: "C", streets: "turn" }]);
  assert.deepEqual(old.map((g) => g.streets), ["one", "all", "turn"]);
});

test("one street: the hand stops before the next card", async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const h = await playAll(source(), seed, "one");
    assert.equal(h.state.board.length, 3);
    assert.ok(["end_of_street", "fold", "allin"].includes(h.end!.reason));
  }
});

test("the villain plays his strategy, and folding gives the other player the pot", async () => {
  // OOP always bets, everyone facing a bet folds.
  const src = source({ strategy: (n, k) => (n.pot.oop !== n.pot.ip ? (k === 1 ? 1 : 0) : k === 0 ? 1 : 0) });
  const h = await startHand(src, FILE, "OOP", { rand: rng(1) });
  assert.equal(h.heroSeat, "SB");
  const end = await playOn(src, grade(h, 0), { rand: rng(2) });
  assert.equal(end.end!.reason, "fold");
  assert.deepEqual(end.state.terminal, { kind: "fold", winner: "SB", potBb: 20 });
});

test("a combo the solver never brings to a node ends the hand", async () => {
  const src = source({ range: (n) => (n.board.length > 3 ? 0 : 1), strategy: (n, k) => (n.pot.oop !== n.pot.ip ? 1 - k : k) });
  const h = await playOn(src, grade(await startHand(src, FILE, "OOP", { rand: rng(4) }), 1), { rand: rng(5) });
  assert.equal(h.end!.reason, "off_range");
});

test("EV loss is against the best action; tallies add up", async () => {
  const h = grade(await startHand(source(), FILE, "OOP", { rand: rng(9) }), 0);
  const d = h.decisions[0];
  // Bet is worth 2 bb, check 4 bb.
  assert.deepEqual(d.evs, [2, 4]);
  assert.equal(evLoss(d), 2);
  const at = { id: "s", at: "2026-01-01" };
  const s = addToStats(addToStats(NO_STATS, at, FILE, answerTally(d)), at, FILE, handTally(h));
  assert.equal(s.sessions.length, 1);
  assert.equal(s.files[FILE].decisions, 1);
  assert.equal(s.total.hands, 1);
  assert.equal(s.total.evLoss, 2);
});

test("groups: folders cover their saves and are read when the session starts", async () => {
  let m = addMember([], { kind: "cfr", path: "a/b/x.cfr" });
  m = addMember(m, { kind: "cfr", path: "c.cfr" });
  m = addMember(m, { kind: "dir", path: "a" });
  assert.deepEqual(m.map((x) => x.path), ["c.cfr", "a"]);
  assert.equal(covered(m, "a/b/x.cfr"), "folder");
  assert.equal(covered(m, "ab/x.cfr"), null);
  const dirs: Record<string, { path: string; kind: "dir" | "cfr" }[]> = {
    a: [{ path: "a/b", kind: "dir" }, { path: "a/y.cfr", kind: "cfr" }],
    "a/b": [{ path: "a/b/x.cfr", kind: "cfr" }],
  };
  const list = async (d: string) => (dirs[d] ? { entries: dirs[d] } : Promise.reject(new Error("gone")));
  assert.deepEqual(await expand([...m, { kind: "dir", path: "zzz" }], list), { files: ["c.cfr", "a/y.cfr", "a/b/x.cfr"], missing: ["zzz"] });
  assert.deepEqual(parseGroups([{ id: "1", name: "n", members: [{ kind: "x" }, null] }, 3])[0].members, []);
});

test("the bag goes through every save before repeating, never twice in a row", () => {
  const next = fileBag(["a", "b", "c"], rng(11));
  let last: string | null = null;
  for (let r = 0; r < 30; r++) {
    const round = [next(), next(), next()];
    assert.equal(new Set(round).size, 3);
    assert.notEqual(round[0], last);
    last = round[2];
  }
  const one = fileBag(["a"]);
  assert.deepEqual([one(), one()], ["a", "a"]);
  assert.equal(fileBag([])(), null);
});

test("a tagged spot is dealt again where it was, with its hand or another of the range", async () => {
  const src = source();
  let h: PioHand;
  // A decision after the flop, so that the street's pot matters.
  let seed = 1;
  do {
    const rand = rng(seed++);
    h = await startHand(src, FILE, "OOP", { rand });
    if (h.pending) h = await playOn(src, grade(h, 0), { rand });
  } while (!h.pending || h.state.board.length !== 4);
  const spot = JSON.parse(JSON.stringify(spotOf(h, h.pending)));
  const same = await startSpot(src, spot, { rand: rng(2) });
  assert.equal(same.combo, h.combo);
  assert.equal(same.pending!.nodeId, h.pending.nodeId);
  assert.deepEqual(same.state, h.state);
  assert.deepEqual(same.pending!.actions.map((a) => a.label), h.pending.actions.map((a) => a.label));
  const any = new Set<string | null>();
  for (let i = 0; i < 5; i++) any.add((await startSpot(src, spot, { rand: rng(i + 20), anyHand: true })).combo);
  assert.ok(any.size > 1);
  await assert.rejects(startSpot(src, { ...spot, hero: "IP" }), /changed/);
});

test("tags: on, off, one spelling, and the last answer kept", async () => {
  const h = await startHand(source(), FILE, "OOP", { rand: rng(3) });
  const spot = spotOf(h, h.pending!);
  let s = toggleTag([], spot, " Leak ");
  s = toggleTag(s, { ...spot, id: "other" }, "leak");
  s = toggleTag(s, spot, "3bet  pot");
  assert.deepEqual(tagCounts(s), [{ tag: "Leak", count: 2 }, { tag: "3bet pot", count: 1 }]);
  const g = grade(h, 0);
  s = noteAnswer(s, spotOf(g, g.decisions[0]));
  assert.equal(s.find((x) => x.id === spot.id)!.loss, 2);
  assert.deepEqual(parseSpots(JSON.parse(JSON.stringify(s))), s);
  s = toggleTag(toggleTag(s, spot, "leak"), spot, "3bet pot");
  assert.deepEqual(s.map((x) => x.id), ["other"]);
  assert.equal(toggleTag(s, spot, "  "), s);
});

test("only an action the solver doesn't play stops the hand; one against the roll waits for its end", async () => {
  // The first action's share, against a roll of 0–99.
  const answers = async (first: number, i: number) => {
    const src = source({ strategy: (_, k) => (k === 0 ? first : 1 - first) });
    return Promise.all([...Array(12).keys()].map(async (s) => grade(await startHand(src, FILE, "OOP", { rand: rng(s + 1) }), i)));
  };
  for (const h of await answers(1, 0)) assert.deepEqual([stopsHand(h.decisions[0]), rollMiss(h)], [false, -1]);
  for (const h of await answers(0, 0)) assert.deepEqual([stopsHand(h.decisions[0]), rollMiss(h)], [true, -1]);
  const mixed = await answers(0.5, 0);
  assert.ok(mixed.every((h) => !stopsHand(h.decisions[0])));
  assert.deepEqual([...new Set(mixed.map(rollMiss))].sort(), [-1, 0]);
});

const HERO = ["OOP", "IP"] as const;

test("a saved tree plays like its save, without the solver", async () => {
  // Uneven on purpose: every hand has its own frequencies, some never act.
  const strategy = (n: PioNode, k: number, h: number) => {
    const x = (h * 7 + n.id.length * 3) % 11 < 2 ? 0 : ((h * 13 + n.id.length * 5) % 50) / 50;
    return k === 0 ? x : 1 - x;
  };
  const src = source();
  const uneven: Source = { ...src, decision: async (f, id) => {
    const d = await src.decision(f, id);
    return { ...d, strategy: d.children.map((_, k) => ORDER.map((_, h) => strategy(d.node, k, h))) };
  } };
  const turns = ["As", "7h", "3d", "Kh"];
  const progress: number[] = [];
  const made = await exportTree(uneven, FILE, { turns, onProgress: (x) => progress.push(x) });
  // A card of the board isn't a turn.
  assert.deepEqual(made.header.turns, ["As", "7h", "3d"]);
  assert.ok(progress.every((x, i) => i === 0 || x >= progress[i - 1]) && progress.at(-1) === 1);
  const back = await decodeTree(await encodeTree(made));
  assert.deepEqual(back.header, made.header);
  for (const [id, c] of made.columns) assert.deepEqual(back.columns.get(id)!.freq, c.freq, id);
  assert.equal(back.columns.size, made.columns.size);

  asked.length = 0;
  const rand = rng(8);
  const dealt = new Set<string>();
  const ends = new Set<string>();
  for (let g = 0; g < 300; g++) {
    const hero = HERO[g % 2];
    const one = treeSource(back, hero);
    let h = await startHand(one, FILE, hero, { streets: "turn", rand });
    while (h.pending) {
      const real = nodeAt(h.pending.nodeId);
      const at = ORDER.findIndex((x) => x === h.combo || x === h.combo!.slice(2) + h.combo!.slice(0, 2));
      assert.deepEqual([h.pending.data.node.pot, h.pending.data.node.board, h.pending.data.node.player], [real.pot, real.board, real.player]);
      assert.deepEqual(h.pending.data.children.map((c) => [c.id, c.pot, c.player]), kids(real).map((t) => nodeAt(`${real.id}:${t}`)).map((c) => [c.id, c.pot, c.player]));
      h.pending.vector.forEach((x, k) => assert.ok(Math.abs(x - 100 * strategy(real, k, at)) <= 1, `${real.id} ${h.combo} ${x}`));
      const pot = (real.pot.oop + real.pot.ip + real.pot.start) / 10;
      h.pending.evs.forEach((x, k) => assert.ok(Math.abs(x! - (kids(real)[k] === "f" ? 0 : 2 * (k + 1))) <= 0.005 * pot + 1e-9));
      h = await playOn(one, grade(h, Math.floor(rand() * h.pending.actions.length)), { streets: "turn", rand });
    }
    if (h.state.board.length > 3) dealt.add(h.state.board[3]);
    ends.add(h.end!.reason);
    assert.ok(h.state.board.length <= 4 && !h.state.board.some((c) => (h.combo! + h.villainCombo!).includes(c)));
  }
  assert.deepEqual([...dealt].sort(), ["3d", "7h", "As"]);
  assert.ok(ends.has("end_of_street") && ends.has("fold"), [...ends].join());
  assert.equal(asked.length, 0);
});

test("a saved tree leaves out what follows a rare action, not the action", async () => {
  // One hand bets, half the time: less than once in 1,000 hands.
  const rare = 5;
  const src = source();
  const tree: Source = { ...src, decision: async (f, id) => {
    const d = await src.decision(f, id);
    if (id !== "r:0") return d;
    return { ...d, strategy: [ORDER.map((_, h) => (h === rare ? 0.5 : 0)), ORDER.map((_, h) => (h === rare ? 0.5 : 1))] };
  } };
  const t = await exportTree(tree, FILE, { turns: ["As"] });
  const ids = [...t.columns.keys()];
  assert.ok(ids.includes("r:0:c") && !ids.some((x) => x.startsWith("r:0:b")), ids.slice(0, 5).join());
  const as = async (hero: PioPlayer) => (await treeSource(t, hero).decision(FILE, "r:0")).strategy[0].filter((x) => x! > 0).length;
  // Hero is told it is played; the villain never does it.
  assert.deepEqual([await as("OOP"), await as("IP")], [1, 0]);
  const oop = treeSource(t, "OOP");
  const h = await startHand(oop, FILE, "OOP", { streets: "turn", rand: rng(1) });
  const bet = await playOn(oop, grade(h, 0), { streets: "turn", rand: rng(2) });
  assert.equal(bet.end!.reason, "end_of_solution");
});

test("without a turn a saved tree is its flop; exporting stops when told to", async () => {
  const t = await exportTree(source(), FILE, { turns: [] });
  assert.ok([...t.columns.keys()].every((id) => nodeAt(id).board.length === 3));
  const one = treeSource(await decodeTree(await encodeTree(t)), "IP");
  let h = await startHand(one, FILE, "IP", { streets: "one", rand: rng(3) });
  for (let i = 0; h.pending && i < 5; i++) h = await playOn(one, grade(h, 1), { streets: "one", rand: rng(4) });
  assert.ok(["end_of_street", "fold", "showdown", "allin"].includes(h.end!.reason), h.end!.reason);
  const stop = new AbortController();
  await assert.rejects(exportTree(source(), FILE, { turns: ["As", "3d"], signal: stop.signal, onProgress: () => stop.abort() }));
  await assert.rejects(decodeTree(btoa("nope")));
});

test("frequencies are cut in steps that add up", () => {
  for (const f of [[1 / 3, 1 / 3, 1 / 3], [0.005, 0.99, 0.005], [0, 0, 0], [0.5004, 0.4996]]) assert.equal(inSteps(f).reduce((a, b) => a + b, 0), 50);
  assert.deepEqual(inSteps([0.02, 0.98]), [1, 49]);
});

test("a board is read in the save's name; a board's own turns win over the group's", () => {
  assert.deepEqual(["SRP/Kh7d2c.cfr", "Ah Kd 5s.cfr", "BB vs BTN Qs9h4d v2.cfr", "x/Ts9s8h2c.cfr"].map(boardOf), [["Kh", "7d", "2c"], ["Ah", "Kd", "5s"], ["Qs", "9h", "4d"], ["Ts", "9s", "8h", "2c"]]);
  assert.deepEqual(["Notes.cfr", "Kh7d.cfr", "KhKh2c.cfr"].map(boardOf), [[], [], []]);
  const [g] = parseGroups([{ id: "a", name: "A", turns: ["2h", "As", "As", "zz"], ownTurns: { "Kh7d2c.cfr": ["3d"], "8s5s4s.cfr": [] } }]);
  assert.deepEqual(g.turns, ["As", "2h"]);
  assert.deepEqual([turnsOf(g, "Kh7d2c.cfr"), turnsOf(g, "8s5s4s.cfr"), turnsOf(g, "As8d3c.cfr")], [["3d"], [], ["2h"]]);
  assert.deepEqual(parseGroups([{ id: "a", name: "A" }])[0].turns, []);
});
