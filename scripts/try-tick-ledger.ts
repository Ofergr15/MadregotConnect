// Tries the cron tick's ledger (src/lib/cron/tick-ledger.ts) against a REAL database: the tests run it on stand-ins, and
// what it rests on (the primary key, 23505, a delete by mark) is the database's word. NEVER production.
//
//   TRY_SUPABASE_KEY=<service key> npx tsx ./scripts/try-tick-ledger.ts --url http://127.0.0.1:54321
//   ... --url https://<ref>.supabase.co --test-db <ref>.supabase.co     # not local: its host has to be named once more
//
// The address is the Supabase API one (http), with migration 027 applied. It is only ever taken from --url: .env.local and
// NEXT_PUBLIC_SUPABASE_URL point at production on a normal checkout, so nothing is read from there.
// Nothing is sent: only `scheduled_notifications` is touched, with rows that already say 'sent', under a made-up tag of
// this run. Every row it may write is listed before it is written, and removed by id at the end, also on Ctrl-C.
// One line per point. Exit code: 0 all proved, 1 something was not (or a row was left), 2 refused, nothing was contacted.
import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { reportUnfinished, tickLedger, UNFINISHED_AFTER_MS } from '@/lib/cron/tick-ledger';
import { PRODUCTION_REFS } from '@/lib/dev-seed/club';
import { ledgerId } from '@/lib/feedback/pain-alert-ledger';

const TABLE = 'scheduled_notifications';
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

/** What a Supabase service key says about its own project; '' when it says nothing (a local or a new-style key). */
function refOfKey(key: string): string {
  try { return String(JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).ref ?? ''); } catch { return ''; }
}

/** The address to try, or a throw. The key counts too: a local address may be a tunnel, and a production key says whose it is. */
export function assertTryTarget(p: { url?: string; key?: string; testDb?: string; env?: Record<string, string | undefined> }): string {
  const no = (why: string): never => { throw new Error(`refused: ${why}`); };
  const env = p.env ?? {};
  if (!p.url) return no('no address. Give it with --url');
  let u: URL;
  try { u = new URL(p.url); } catch { return no('--url is not an address'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return no('--url has to be the http address of the Supabase API, not of Postgres itself');
  if (u.username || u.password) return no('no user or password in the address');
  const host = u.hostname.replace(/\.$/, '');
  const known = PRODUCTION_REFS as readonly string[];
  if (known.some((ref) => p.url!.toLowerCase().includes(ref))) return no('this is the production database');
  if (env.VERCEL_ENV === 'production') return no('VERCEL_ENV is production');
  if (!LOCAL.includes(host)) {
    if (p.testDb?.toLowerCase() !== host) return no(`${host} is not local. If it is a test database, name it: --test-db ${host}`);
    let live = '';
    try { live = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? '').hostname; } catch { /* not set */ }
    if (live === host) return no('this is the address the app itself uses here (NEXT_PUBLIC_SUPABASE_URL)');
  }
  if (!p.key) return no('no key. Give the service key in TRY_SUPABASE_KEY');
  if (known.includes(refOfKey(p.key))) return no('the key is of the production database');
  return u.origin;
}

type Fetch = typeof fetch;
type Said = { step: string; why: string };

/** All eight points. `fetch` is only for the test: a stand-in server. */
export async function tryTickLedger(p: { url: string; key: string; log: (line: string) => void; fetch?: Fetch; onStart?: (cleanUp: () => Promise<boolean>) => void }): Promise<boolean> {
  // A redirect would lead to an address nobody checked.
  const net: Fetch = (input, init) => (p.fetch ?? fetch)(input, { ...init, redirect: 'error' });
  const client = (f: Fetch = net) => createClient(p.url, p.key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: f } });
  const db = client();
  const run = `try-ledger:${randomUUID()}`;
  const ids: string[] = [];
  const idOf = (tag: string) => ledgerId(`tick:${tag}`);
  const tagOf = (name: string) => { const tag = `${run}:${name}`; ids.push(idOf(tag)); return tag; };
  const row = (id: string, tag: string) => ({
    id, kind: 'training_before', title_he: 'reminder', body_he: tag, body_en: null, audience_type: 'all', schedule_type: 'now',
    status: 'sent', last_sent_at: new Date().toISOString(), sent_count: 0, url: `#ledger:${tag}`,
  });
  const ledger = (f?: Fetch) => {
    const said: Said[] = [];
    return { said, ...tickLedger(client(f) as never, (step, err) => { said.push({ step, why: String((err as Error)?.message ?? err) }); }) };
  };
  const read = async (tag: string) => {
    const { data, error } = await db.from(TABLE).select('id, body_en, title_en, sent_count').eq('id', idOf(tag));
    if (error) throw new Error(`not read: ${error.code} ${error.message}`);
    return (data ?? [])[0] as { id: string; body_en: string | null; title_en: string | null; sent_count: number } | undefined;
  };
  const must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };

  /** The database did it, and the client is told it ran out of time. `when` picks the requests; `stored` keeps what the database answered. */
  const late = (when: (method: string) => boolean, stored: number[] = []): Fetch => async (input, init) => {
    const res = await net(input, init);
    if (!when(init?.method ?? 'GET')) return res;
    stored.push(res.status);
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };

  const cleanUp = async (): Promise<boolean> => {
    if (!ids.length) return true;
    let { error } = await db.from(TABLE).delete().in('id', ids);
    if (error) ({ error } = await db.from(TABLE).delete().in('id', ids));
    const { data, error: unread } = await db.from(TABLE).select('id').in('id', ids);
    if (!error && !unread && !data?.length) return true;
    p.log(`rows may be left, remove them by id: ${(data?.length ? data.map((r) => r.id as string) : ids).join(' ')}`);
    return false;
  };
  p.onStart?.(cleanUp);

  let good = true;
  const point = async (n: number, what: string, check: () => Promise<string | void>) => {
    try {
      const more = await check();
      p.log(`ok   ${n}. ${what}${more ? ` (${more})` : ''}`);
    } catch (err) {
      good = false;
      p.log(`FAIL ${n}. ${what}: ${(err as Error)?.message ?? err}`);
    }
  };

  try {
    await point(1, 'the id is the primary key: a second row with the same id is refused', async () => {
      const a = tagOf('key-a'), b = tagOf('key-b');
      const first = await db.from(TABLE).insert(row(idOf(a), a));
      must(!first.error, `first row not written: ${first.error?.code} ${first.error?.message}`);
      const second = await db.from(TABLE).insert(row(idOf(a), b));
      must(second.error?.code === '23505', `expected 23505, got ${second.error ? second.error.code || second.error.message : 'a second row'}`);
      const name = /constraint "([^"]+)"/.exec(second.error?.message ?? '')?.[1] ?? 'no name given';
      must(name.endsWith('_pkey'), `refused by "${name}", not by the primary key`);
      return name;
    });

    await point(2, 'two inserts of one tag at once: one works, the other gets 23505', async () => {
      const other = client();
      for (let i = 0; i < 5; i++) {
        const tag = tagOf(`race-${i}`);
        const got = await Promise.all([db, other].map((c) => c.from(TABLE).insert(row(idOf(tag), tag))));
        const codes = got.map((r) => (r.error ? r.error.code || r.error.message : 'ok')).sort();
        must(codes.join() === '23505,ok', `round ${i + 1}: ${codes.join(' and ')}`);
      }
      const tag = tagOf('race-claim'), a = ledger(), b = ledger();
      const took = await Promise.all([a.claimFired(tag), b.claimFired(tag)]);
      must(took.filter(Boolean).length === 1 && !a.said.length && !b.said.length, `claims: ${took.join(' and ')}`);
      return '5 rounds, and once through claimFired';
    });

    await point(3, "the tag's id is a uuid the database takes and gives back unchanged", async () => {
      const tag = tagOf('uuid'), l = ledger();
      must(await l.claimFired(tag), `not claimed: ${l.said[0]?.why}`);
      must((await read(tag))?.id === idOf(tag), 'the row came back with another id');
    });

    await point(4, 'giving back removes only the row with its own id and mark', async () => {
      const mine = tagOf('own'), next = tagOf('next'), taken = tagOf('taken'), a = ledger(), b = ledger();
      must(await a.claimFired(mine) && await b.claimFired(next) && await a.claimFired(taken), 'not claimed');
      await b.releaseFired(mine); // never took it
      must(await read(mine), 'a run that did not take the row removed it');
      const { error } = await db.from(TABLE).update({ body_en: 'another run' }).eq('id', idOf(taken));
      must(!error, `mark not changed: ${error?.message}`);
      await a.releaseFired(taken);
      must((await read(taken))?.body_en === 'another run', 'a row with another mark was removed');
      await a.releaseFired(mine);
      must(!(await read(mine)), 'its own row is still there');
      must(await read(next), "the other run's row was removed too");
    });

    await point(5, 'markFired writes the count and empties the mark', async () => {
      const tag = tagOf('mark'), l = ledger();
      must(await l.claimFired(tag), 'not claimed');
      must((await read(tag))?.body_en, 'the claim has no mark');
      await l.markFired(tag, 7);
      const r = await read(tag);
      must(r?.sent_count === 7 && r.body_en === null, `count ${r?.sent_count}, mark ${r?.body_en === null ? 'empty' : 'still there'}`);
    });

    await point(6, 'already(): an old row with a random id and a new one are found, a timeout is null', async () => {
      const old = tagOf('old'), fresh = tagOf('new'), none = tagOf('none'), l = ledger(), random = randomUUID();
      ids.push(random);
      const { error } = await db.from(TABLE).insert(row(random, old));
      must(!error, `old row not written: ${error?.message}`);
      must(await l.claimFired(fresh), 'not claimed');
      const got = [await l.already(old), await l.already(fresh), await l.already(none)];
      must(got.join() === 'true,true,false', `old, new, none: ${got.join(', ')}`);
      const slow = await ledger(late(() => true)).already(fresh);
      must(slow === null, `on a timeout: ${slow}`);
    });

    await point(7, 'a claim that was stored though the client gave up is cleaned up', async () => {
      const tag = tagOf('late'), stored: number[] = [], l = ledger(late((m) => m === 'POST', stored));
      must((await l.claimFired(tag)) === false, 'the claim was taken as good');
      must(stored.length > 0 && stored[0] === 201, `the row was not stored in the first place: ${stored.join()}`);
      must(!(await read(tag)), 'the row is still there: the message would never be sent');
      must(l.said.length === 1 && l.said[0].step.startsWith('ledger not written'), `said: ${l.said.map((s) => s.step).join('; ') || 'nothing'}`);
    });

    await point(8, '"claimed and never finished" is reported once, a finished one never', async () => {
      const cut = tagOf('cut'), done = tagOf('done'), l = ledger();
      must(await l.claimFired(cut) && await l.claimFired(done), 'not claimed');
      await l.markFired(done, 1);
      // reportUnfinished asks for every such row of the week: here only for these two, so nobody else's is touched.
      const fenced = client((input, init) => {
        const u = new URL(input instanceof Request ? input.url : String(input));
        u.searchParams.append('id', `in.(${idOf(cut)},${idOf(done)})`);
        return net(u, init);
      }) as never;
      const said: string[] = [], later = new Date(Date.now() + UNFINISHED_AFTER_MS + 60_000);
      const report = () => reportUnfinished(fenced, later, (step) => { said.push(step); });
      await Promise.all([report(), report()]);
      await report();
      must(said.join('|') === `claimed and never finished: ${cut}`, `reported ${said.length} times`);
      return 'two runs at once, and one after them';
    });
  } finally {
    const clean = await cleanUp();
    good = good && clean;
    if (clean) p.log('its own rows are removed');
  }
  return good;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const key = process.env.TRY_SUPABASE_KEY;
  let url: string;
  try { url = assertTryTarget({ url: flag('--url'), key, testDb: flag('--test-db'), env: process.env }); } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  console.log(`try-tick-ledger: ${url}`);
  const good = await tryTickLedger({
    url, key: key!, log: (line) => console.log(line),
    onStart: (cleanUp) => { process.once('SIGINT', () => { void cleanUp().finally(() => process.exit(130)); }); },
  });
  console.log(good ? 'all eight proved' : 'not all proved');
  return good ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (err) => { console.error((err as Error)?.message ?? err); process.exitCode = 1; });
}
