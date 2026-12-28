import type { SupabaseClient } from '@supabase/supabase-js';
import { countView } from '@/lib/account/count-view';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { eraseIdentityCopies } from '@/lib/account/leftovers';
import { LEFT_OPEN_AFTER_MS } from '@/lib/account/left-open';
import {
  dropPackLeader, eraseCharacterization, eraseHealthDeclarations, eraseMemberContent, keepRequestOpen, selfDeleteAccount, stopGarminSync,
  SELF_DELETE_UNFINISHED_REASON, type SelfDeleteResult, type SelfRow,
} from '@/lib/account/self-delete';
import { eraseEverything } from '@/lib/account/self-erase';
import { isId } from '@/lib/account/self-erase/steps';
import { OUR_REASONS, stoppedBy } from '@/lib/account/stop-reason';
import { stravaLoginEmail } from '@/lib/admin/purge-athlete';
import { STAFF_ROLES } from '@/lib/auth/self-or-staff';
import { isProtectedEmail } from '@/lib/constants';
import { readHistoryCursors } from '@/lib/garmin/history-schedule';
import { eraseFaces } from '@/lib/photos/erase-faces';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { WATCH_TABLES } from '@/lib/watch/schema';

/**
 * A member's own deletion that was cut off after the login was gone: they cannot ask again, so a super user finishes it
 * (api/admin/people/finish-deletion, behind `deletion_finish`). One account at a time: first a look, then the deletion.
 *
 * WHO. Only somebody whose own deletion started, and the rows have to say so together:
 *  - their one open request carries the reason that only a deletion of their own writes, after `anonymise_athlete` or at the face
 *    step (lib/account/self-delete), and nobody of the staff handled it;
 *  - the row was anonymised: the address AND the name that 193 writes for exactly this id. So a deletion that stopped BEFORE that
 *    is never finished here: that account is alive, and its owner can ask again;
 *  - no sign that somebody uses it: no Strava or Garmin key, no login, no run and no joined account that came later, no staff role.
 * One doubtful sign and it is refused. A read that failed or came back short is `not_read`, never "there is nothing".
 *
 * WHAT. The resume of the same deletion (`selfDeleteAccount`, with `eraseEverything` and `eraseFaces`): there is no second list here.
 * The look runs those same steps against a view that turns every write into a count.
 */

export type RefusalCode = 'not_found' | 'not_started' | 'still_running' | 'in_use' | 'not_read';
export type Refused = { refused: RefusalCode };
export interface Left { items: number; kinds: Record<string, number> }

/** Nothing goes on after this. `where` is a table or a step: never an id, or what a database answered. */
class NotRead extends Error { constructor(readonly where: string) { super(where); } }

interface Ask { id: string; status: string; reason: string | null; created_at: string | null; handled_at: string | null; handled_by: string | null }
interface Person extends SelfRow { name: string | null; has_strava: boolean | null; has_garmin: boolean | null }

const PERSON = 'id, name, email, status, role, extra_roles, is_super_user, strava_athlete_id, strava_auth, has_strava, has_garmin';
const FORMER = 'לשעבר'; // the name 193 writes ends with it; signing in with Strava again replaces it

/** The later of the two: a request from long ago that the deletion opened again keeps its `created_at`. */
const lastTouched = (r: Pick<Ask, 'created_at' | 'handled_at'>) => Math.max(Date.parse(r.created_at ?? ''), r.handled_at ? Date.parse(r.handled_at) : 0);

async function all<T>(where: string, page: (from: number, to: number) => PromiseLike<unknown>): Promise<T[]> {
  try { return await fetchAllRows<T>(page as never); } catch { throw new NotRead(where); }
}

/** Is there a login at one of these addresses? Every page is read, to the empty one. */
async function hasLogin(client: SupabaseClient, addresses: string[]): Promise<boolean> {
  let seen = 0;
  for (let page = 1; page <= 500; page++) {
    let users: Array<{ email?: string }>, total: number | undefined;
    try {
      const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
      if (error || !data?.users) throw new NotRead('logins');
      users = data.users; total = (data as { total?: number }).total;
    } catch { throw new NotRead('logins'); }
    if (!users.length) {
      if (total && seen < total) throw new NotRead('logins');
      return false;
    }
    seen += users.length;
    if (users.some((u) => u.email && addresses.includes(u.email.trim().toLowerCase()))) return true;
  }
  throw new NotRead('logins');
}

/** The row, when everything above holds. Throws `NotRead`. */
async function proven(client: SupabaseClient, id: string, now: number): Promise<{ row: Person } | Refused> {
  const { db } = countView(client); // only for its reads: a short one is an error there
  const [row] = await all<Person>('athletes', (from, to) => db.from('athletes').select(PERSON).eq('id', id).order('id').range(from, to));
  if (!row) return { refused: 'not_found' };

  const asks = await all<Ask>('account_deletion_requests', (from, to) => db.from('account_deletion_requests')
    .select('id, status, reason, created_at, handled_at, handled_by').eq('athlete_id', id).order('id').range(from, to));
  const open = asks.filter((r) => r.status === 'pending');
  const [ask] = open;
  if (open.length !== 1 || !stoppedBy(ask.reason) || (ask.handled_by && ask.handled_by !== id)) return { refused: 'not_started' };
  if (!hasDeletedAddress(row) || !(row.name ?? '').trim().endsWith(FORMER)) return { refused: 'not_started' };
  const stoppedAt = lastTouched(ask);
  if (!Number.isFinite(stoppedAt)) return { refused: 'not_started' };
  if (now - stoppedAt < LEFT_OPEN_AFTER_MS) return { refused: 'still_running' };

  if (row.has_strava !== false || row.has_garmin !== false || row.is_super_user || isProtectedEmail(row.email)
    || [row.role, ...(row.extra_roles ?? [])].some((r) => !!r && STAFF_ROLES.includes(r))) return { refused: 'in_use' };
  const strava = stravaLoginEmail(row.strava_athlete_id);
  if (await hasLogin(client, [String(row.email).toLowerCase(), ...(strava ? [strava.toLowerCase()] : [])])) return { refused: 'in_use' };
  // A run on its way can still arrive in the first minutes. Later, somebody is using the row.
  const late = new Date(stoppedAt + LEFT_OPEN_AFTER_MS).toISOString();
  const runs = await all('athlete_activities', (from, to) => db.from('athlete_activities').select('id').eq('athlete_id', id).gt('created_at', late).order('id').range(from, to));
  const joined = await all('athlete_merge_log', (from, to) => db.from('athlete_merge_log').select('id').eq('real_id', id).gt('ran_at', new Date(stoppedAt).toISOString()).order('id').range(from, to));
  return runs.length || joined.length ? { refused: 'in_use' } : { row };
}

/** `failed` is "where: what happened". Only where, and never an id. */
export const places = (failed: string[]) => [...new Set(failed.map((f) => (/^[a-z_ ]+/i.exec(f.replace(/^device [\s\S]*/, 'device').replace(/[0-9a-f-]{36}/gi, ''))?.[0] ?? 'unknown').trim()))];

/** What the deletion would still change. Changes nothing. Throws `NotRead` when any part of it could not be read. */
async function countLeft(client: SupabaseClient, row: Person): Promise<Left> {
  const { db, counts } = countView(client);
  const id = row.id;
  const failed: string[] = [];
  const add = (kind: string, n: number) => { if (n) counts[kind] = (counts[kind] ?? 0) + n; };
  try {
    failed.push(...(await eraseEverything(db, id)));
    const faces = await eraseFaces(db, id, { write: false });
    failed.push(...faces.failed);
    add('face templates', faces.templates); add('face files', faces.files); add('face rows', faces.rows);
    const copies = await eraseIdentityCopies(db, id, { write: false });
    failed.push(...copies.failed);
    add('copies of the name and notes by id', copies.found);
    failed.push(...(await eraseMemberContent(db, id)));
    for (const step of [eraseCharacterization, eraseHealthDeclarations, dropPackLeader]) {
      const error = await step(db, id);
      if (error) failed.push(error);
    }
    await stopGarminSync(db, id, failed);
    // It forgets this one without a word when it can't, and writes it as part of everybody's list, so it is counted here.
    try { if (id in await readHistoryCursors(db as never)) add('place in the Garmin history', 1); } catch { failed.push('garmin history: not read'); }
    const live = await db.from(WATCH_TABLES.devices).select('id').eq('athlete_id', id).is('revoked_at', null).order('id').range(0, 999);
    if (live.error) failed.push(`${WATCH_TABLES.devices}: not read`);
    add('live phones and watches', live.data?.length ?? 0);
    if (row.status !== 'removed') add('still listed in the club', 1);
  } catch (e) {
    throw e instanceof NotRead ? e : new NotRead('unknown');
  }
  if (failed.length) throw new NotRead(places(failed).join(', '));
  return { items: Object.values(counts).reduce((a, b) => a + b, 0), kinds: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) };
}

const notRead = (e: unknown): Refused & { where: string } => ({ refused: 'not_read', where: e instanceof NotRead ? e.where : 'unknown' });

/** The deletions that wait for somebody, by id. Not yet proven: the look does that. */
export async function waitingDeletions(client: SupabaseClient, now = Date.now()): Promise<{ waiting: Array<{ athleteId: string; since: string }> } | (Refused & { where: string })> {
  try {
    const { db } = countView(client);
    const asks = await all<Ask & { athlete_id: string }>('account_deletion_requests', (from, to) => db.from('account_deletion_requests')
      .select('id, athlete_id, reason, created_at, handled_at').eq('status', 'pending').like('reason', OUR_REASONS).order('id').range(from, to));
    return { waiting: asks.filter((r) => stoppedBy(r.reason) && now - lastTouched(r) >= LEFT_OPEN_AFTER_MS).map((r) => ({ athleteId: r.athlete_id, since: new Date(lastTouched(r)).toISOString() })) };
  } catch (e) { return notRead(e); }
}

/** What is left of one account, in numbers. Reads only. */
export async function lookAtDeletion(client: SupabaseClient, person: string, now = Date.now()): Promise<{ left: Left } | (Refused & { where?: string })> {
  if (!isId(person)) return { refused: 'not_found' };
  try {
    const who = await proven(client, person.toLowerCase(), now);
    return 'refused' in who ? who : { left: await countLeft(client, who.row) };
  } catch (e) { return notRead(e); }
}

export type Finished =
  | (Refused & { where?: string })
  /** The numbers are not the ones that were looked at. Nothing was deleted. */
  | { changed: Left }
  /** `finished` false: what is in `failed` did not go. The request stays open, and it can be finished again. */
  | { finished: boolean; failed: string[]; left: Left | null; result: SelfDeleteResult };

const same = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([kind, n]) => Object.hasOwn(b, kind) && b[kind] === n);

/** Finish it. `seen` = `kinds` of the look: when one of them is another number by now, nothing is deleted. Counted again first, and
 *  proven before and after the count, because it can take minutes. */
export async function finishDeletion(client: SupabaseClient, person: string, seen: Record<string, number>, now = Date.now()): Promise<Finished> {
  if (!isId(person)) return { refused: 'not_found' };
  const id = person.toLowerCase();
  let row: Person;
  try {
    const who = await proven(client, id, now);
    if ('refused' in who) return who;
    row = who.row;
    const before = await countLeft(client, row);
    if (!same(before.kinds, seen)) return { changed: before };
    const still = await proven(client, id, now);
    if ('refused' in still) return still;
    row = still.row;
  } catch (e) { return notRead(e); }

  const result = await selfDeleteAccount(client, row, null, { resume: true, everything: true });
  const failed = places(result.failed);
  // It closes the request when every step answered well. Then look again: only nothing left is finished.
  let left: Left | null = null;
  try { left = await countLeft(client, { ...row, status: result.failed.some((f) => f.startsWith('softRemove')) ? row.status : 'removed' }); } catch (e) { failed.push(`not read again: ${e instanceof NotRead ? e.where : 'unknown'}`); }
  const stillOpen = await client.from('account_deletion_requests').select('id').eq('athlete_id', id).eq('status', 'pending').limit(1);
  const closed = !stillOpen.error && stillOpen.data?.length === 0;
  if (result.ok && !closed) failed.push('the request was not closed');
  const finished = result.ok && closed && left?.items === 0;
  if (!finished && !(await keepRequestOpen(client, id, SELF_DELETE_UNFINISHED_REASON))) failed.push('the request could not be kept open');
  return { finished, failed, left, result };
}
