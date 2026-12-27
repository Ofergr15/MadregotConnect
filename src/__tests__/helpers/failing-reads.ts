/** One table read of a supabase-js client, as the calls made on it. */
export type ReadCall = [method: string, args: unknown[]];
/** What Postgres answers when a statement runs too long: a real failure, not a missing table. */
export const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };

interface Client { from: (table: string) => unknown }

/** `client`, with every read that `fails` picks answering TIMEOUT. The others run as they were. */
export function failingReads<C extends Client>(client: C, fails: (table: string, calls: ReadCall[]) => boolean): C {
  const from = (table: string) => {
    const calls: ReadCall[] = [];
    const proxy: unknown = new Proxy({}, {
      get: (_t, method: string | symbol) => {
        if (method !== 'then') return (...args: unknown[]) => { calls.push([String(method), args]); return proxy; };
        return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
          if (fails(table, calls)) return Promise.resolve({ data: null, error: TIMEOUT, count: null }).then(ok, bad);
          let q = client.from(table) as Record<string, (...a: unknown[]) => unknown>;
          for (const [name, args] of calls) q = q[name](...args) as typeof q;
          return Promise.resolve(q as unknown).then(ok, bad);
        };
      },
    });
    return proxy;
  };
  return { ...client, from };
}

/** The read filters `column` by `method` (`in`, `eq`, `is`…). */
export const filtersBy = (calls: ReadCall[], method: string, column: string) => calls.some(([m, a]) => m === method && a[0] === column);
