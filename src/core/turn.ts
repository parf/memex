// The database runs in this process (PGlite): its awaits resolve without giving the event loop a turn, so a long loop
// of queries holds every surface (chat, mail, the folders, the bus) until it ends; the M47 sweep stalled the core for
// minutes so. A long loop takes turns: yieldTurn() between its steps, or turns() to yield when its time slice is spent.

/** Give the event loop one turn (timers, incoming messages) before going on. */
export const yieldTurn = () => new Promise<void>(r => setTimeout(r, 0));

/** The longest a loop holds the event loop between turns, by default. */
export const TURN_MS = 50;

/** A loop's turn-taker: call it once per step; it yields when `ms` have passed since the last turn (cheap otherwise). */
export function turns(ms = TURN_MS): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < ms) return;
    await yieldTurn();
    last = performance.now();
  };
}

/** Split a list into chunks of `n` (a long write done as several short transactions, with turns between them). */
export function chunks<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}
