/**
 * One line to the solver for everything a drill asks. PioSOLVER answers one
 * request at a time and holds one save in memory, so several tables on
 * different saves would make it load a save for almost every request. The queue
 * sends one request at a time and picks the next one: what a table is waiting
 * for first, then what is only prepared ahead; among those, the save already
 * loaded before another one.
 */

import type { Source } from "./pioTrainer";

/** Who asks. Can be made urgent, or dropped, while its requests are waiting. */
export type Ticket = { urgent: boolean; dropped?: boolean };

type Item = { file: string | null; ticket: Ticket; run: () => Promise<void> };

export class SolverQueue {
  private items: Item[] = [];
  private busy = false;
  private closed = false;
  private loaded: string | null = null;

  constructor(private readonly source: Source) {}

  /** The source, its requests queued under a ticket. A dropped ticket's requests never answer. */
  for(ticket: Ticket): Source {
    const s = this.source;
    return {
      tree: (file) => this.add(file, ticket, () => s.tree(file)),
      node: (file, id) => this.add(file, ticket, () => s.node(file, id)),
      decision: (file, id) => this.add(file, ticket, () => s.decision(file, id)),
      handOrder: () => this.add(null, ticket, () => s.handOrder()),
    };
  }

  close() {
    this.closed = true;
    this.items = [];
  }

  private add<T>(file: string | null, ticket: Ticket, ask: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closed) return;
      this.items.push({ file, ticket, run: () => ask().then(resolve, reject) });
      // Later in the same tick, so requests made together are weighed together.
      queueMicrotask(() => void this.pump());
    });
  }

  private next(): Item | undefined {
    this.items = this.items.filter((i) => !i.ticket.dropped);
    const rank = (i: Item) => (i.ticket.urgent ? 0 : 2) + (i.file === null || i.file === this.loaded ? 0 : 1);
    let best: Item | undefined;
    for (const i of this.items) if (!best || rank(i) < rank(best)) best = i;
    this.items = this.items.filter((i) => i !== best);
    return best;
  }

  private async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let item = this.next(); item; item = this.next()) {
        if (item.file !== null) this.loaded = item.file;
        await item.run();
        // Let the asker queue its next request (same save) before choosing.
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      this.busy = false;
    }
  }
}
