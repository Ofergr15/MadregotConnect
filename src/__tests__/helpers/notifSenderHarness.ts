/**
 * d0112 `notif_unified_senders` equivalence harness. Each sender test runs the same input twice — flag OFF
 * (the old direct call, behind legacyPush.*) and flag ON (sendNotification exact mode) — against recording
 * stand-ins for lib/push, and compares what reached the transport.
 *
 * A recorded call evaluates every push builder for both locales, so two builders are "the same push" only if
 * they produce the same payload in Hebrew and in English. Device lookups (resolveAudience,
 * subscriptionsForAthletes) are recorded too: the audience must be resolved the same way, not just end up equal.
 *
 * Use from a vi.mock factory: `vi.mock('@/lib/push', async (orig) => pushMock(await orig(), h))`, with `h`
 * from vi.hoisted(newHarnessState).
 */

export type Dev = { id: string; endpoint: string; p256dh: string; auth: string; athlete_id: string };
export const dev = (athleteId: string, n = 1): Dev => ({ id: `sub-${athleteId}-${n}`, endpoint: `https://push/${athleteId}/${n}`, p256dh: 'k', auth: 'a', athlete_id: athleteId });

export interface HarnessState {
  flag: boolean;
  calls: unknown[];
  /** resolveAudience(type, id) → these athletes' devices. */
  audience: Record<string, string[]>;
  /** Athletes with no device (subscriptionsForAthletes leaves them out). */
  noDevice: Set<string>;
  /** Athletes with more than one device (default 1). */
  deviceCount: Record<string, number>;
  /** Make the next push throw (error-propagation tests). */
  pushThrows: boolean;
}

export function newHarnessState(): HarnessState {
  return { flag: false, calls: [], audience: {}, noDevice: new Set(), deviceCount: {}, pushThrows: false };
}

function result(subs: Dev[]) {
  const byAthlete: Record<string, number> = {};
  for (const s of subs) byAthlete[s.athlete_id] = (byAthlete[s.athlete_id] || 0) + 1;
  return { sent: subs.length, byAthlete };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pushMock(orig: any, h: HarnessState) {
  const devicesFor = (ids: string[]) => ids.filter((id) => !h.noDevice.has(id)).flatMap((id) => Array.from({ length: h.deviceCount[id] ?? 1 }, (_, i) => dev(id, i + 1)));
  return {
    ...orig,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendPushLocalized: async (subs: Dev[], build: (l: 'he' | 'en') => any) => {
      h.calls.push(['sendPushLocalized', subs, build('he'), build('en')]);
      if (h.pushThrows) throw new Error('push down');
      return result(subs);
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendPushDetailed: async (subs: Dev[], payload: any) => {
      h.calls.push(['sendPushDetailed', subs, payload]);
      if (h.pushThrows) throw new Error('push down');
      return result(subs);
    },
    sendPushToSubscriptions: async () => { throw new Error('not expected'); },
    persistNotifications: async (rows: unknown[], byAthlete?: Record<string, number>) => {
      h.calls.push(['persistNotifications', rows, byAthlete]);
    },
    resolveAudience: async (type: string, id: string | null) => {
      h.calls.push(['resolveAudience', type, id]);
      return devicesFor(h.audience[`${type}:${id ?? ''}`] ?? []);
    },
    subscriptionsForAthletes: async (ids: string[]) => {
      h.calls.push(['subscriptionsForAthletes', ids]);
      return devicesFor(ids);
    },
    localesForAthletes: async (ids: string[]) => new Map(ids.map((id) => [id, id.endsWith('-en') ? 'en' : 'he'])),
    notificationLocaleFor: async (id: string) => (id.endsWith('-en') ? 'en' : 'he'),
    allAthleteIds: async () => h.audience['all:'] ?? [],
    suppressedForTestActor: async () => false,
  };
}

/** Run `scenario` with the flag off, then on; returns both transport-call logs. */
export async function offThenOn(h: HarnessState, scenario: () => Promise<unknown>): Promise<{ off: unknown[]; on: unknown[] }> {
  h.flag = false; h.calls = [];
  await scenario();
  const off = h.calls;
  h.flag = true; h.calls = [];
  await scenario();
  const on = h.calls;
  return { off, on };
}

/**
 * A chainable supabase-js stand-in. `fixtures[table]` answers every read of that table (array, or a function of
 * the recorded filters); inserts echo their row back with an id. Every write is recorded in `writes`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function fakeDb(fixtures: Record<string, any> = {}, writes: unknown[] = []) {
  let seq = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain = (table: string): any => {
    let op = 'select';
    let payload: unknown = null;
    const filters: unknown[] = [];
    const rows = () => {
      if (op === 'insert' || op === 'upsert') {
        const list = (Array.isArray(payload) ? payload : [payload]) as Record<string, unknown>[];
        return list.map((r) => ({ id: `${table}-${++seq}`, ...r }));
      }
      // An update answers with the row it matched (a claim `update … .select('id')` wins); a delete with nothing.
      if (op === 'update') return [{ id: `${table}-updated` }];
      if (op !== 'select') return [];
      const f = fixtures[table];
      return typeof f === 'function' ? f(filters) : (f ?? []);
    };
    const done = () => ({ data: rows(), error: null, count: 0 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p: any = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then') return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(done()).then(res, rej);
        if (prop === 'single' || prop === 'maybeSingle') return () => Promise.resolve({ data: rows()[0] ?? null, error: null });
        if (prop === 'insert' || prop === 'update' || prop === 'upsert' || prop === 'delete') {
          return (v?: unknown) => { if (op === 'select') { op = String(prop); payload = v ?? null; writes.push([table, op, v]); } return p; };
        }
        return (...args: unknown[]) => { filters.push([String(prop), ...args]); return p; };
      },
      apply() { return p; },
    });
    return p;
  };
  return new Proxy({}, {
    get(_t, prop) {
      if (prop === 'from') return (table: string) => chain(table);
      if (prop === 'rpc') return () => Promise.resolve({ data: null, error: null });
      if (prop === 'storage') return { from: () => chain('storage') };
      return () => chain(String(prop));
    },
  });
}
