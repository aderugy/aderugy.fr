import assert from "node:assert/strict";
import { test } from "node:test";
import type { Source } from "./pioTrainer";
import { SolverQueue } from "./solverQueue";

function fake() {
  const log: string[] = [];
  let running = 0;
  const ask = async (what: string) => {
    assert.equal(++running, 1, "one request at a time");
    log.push(what);
    await new Promise((r) => setTimeout(r, 2));
    running--;
    if (what.endsWith("bad")) throw new Error("no");
    return what;
  };
  return { log, source: { tree: ask, node: (f: string, id: string) => ask(`${f}/${id}`), decision: (f: string, id: string) => ask(`${f}/${id}`), handOrder: () => ask("order") } as unknown as Source };
}

test("urgent first, then the save already loaded", async () => {
  const { log, source } = fake();
  const q = new SolverQueue(source);
  const later = q.for({ urgent: false });
  const now = q.for({ urgent: true });
  await Promise.all([later.decision("a", "1"), later.decision("b", "1"), later.decision("a", "2"), now.decision("b", "9"), later.decision("b", "2")]);
  assert.deepEqual(log, ["b/9", "b/1", "b/2", "a/1", "a/2"]);
});

test("a ticket made urgent jumps the line, a dropped one is never asked", async () => {
  const { log, source } = fake();
  const q = new SolverQueue(source);
  const [t1, t2, t3] = [{ urgent: false }, { urgent: false, dropped: false }, { urgent: false }];
  const a = q.for(t1).decision("a", "1");
  void q.for(t2).decision("a", "2");
  const c = q.for(t3).decision("c", "3");
  t3.urgent = true;
  t2.dropped = true;
  await Promise.all([a, c]);
  assert.deepEqual(log, ["c/3", "a/1"]);
});

test("a failure reaches its asker and the line goes on", async () => {
  const { log, source } = fake();
  const q = new SolverQueue(source);
  const s = q.for({ urgent: true });
  const bad = s.decision("a", "bad");
  const ok = s.decision("a", "1");
  await assert.rejects(bad);
  await ok;
  q.close();
  void s.decision("a", "2");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(log, ["a/bad", "a/1"]);
});
