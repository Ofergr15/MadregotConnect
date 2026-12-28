import type { TickLedger } from '@/lib/cron/tick-ledger';

/** The tick's ledger over a list or a set of tags: the same answers, no database. */
export function fakeLedger(fired: Set<string> | string[] = new Set()): TickLedger {
  const has = (t: string) => (Array.isArray(fired) ? fired.includes(t) : fired.has(t));
  const add = (t: string) => { if (!has(t)) { if (Array.isArray(fired)) fired.push(t); else fired.add(t); } };
  const drop = (t: string) => { if (Array.isArray(fired)) fired.splice(fired.indexOf(t), 1); else fired.delete(t); };
  const ledger: TickLedger = {
    already: async (t) => has(t),
    claim: async (t) => { if (has(t)) return 'taken'; add(t); return 'mine'; },
    sendClaimed: (t, send) => send(() => {}).catch((err) => { drop(t); throw err; }),
    claimFired: async (t) => { if (has(t)) return false; add(t); return true; },
    releaseFired: async (t) => { drop(t); },
    markFired: async (t) => { add(t); },
    sendOnce: async (t, send) => { if (has(t)) return null; add(t); try { return await send(() => {}); } catch (err) { drop(t); throw err; } },
  };
  return ledger;
}
