import type { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { clubHiddenIds } from '@/lib/youth/world';
import { notifyStaff } from '@/lib/notifications/staff';
import { resultApprovalCopy, resultApprovalManyCopy, resultApprovalReminderCopy } from '@/lib/notifications/catalog';
import { APPROVALS, approvalMode } from './store';
import type { Decision } from './rule';
import { errorCode } from '@/lib/errors/swallowed';

/** The admins hear that a result waits (kind `result_approval`, behind `club_result_approval`). No time and no place in the text. */

type Db = ReturnType<typeof createServerClient>;
export const RESULT_APPROVAL_KIND = 'result_approval';
export const RESULT_APPROVALS_URL = '/dashboard/result-approvals';
/** More runs than this at once (an imported history) is one message with a number. */
const ONE_BY_ONE = 3;
export const REMIND_AFTER_MS = 3 * 86_400_000;

/** One group is one run, or one stated / official / test result: what the list shows and one message says. */
export const groupKeyOf = (d: Pick<Decision, 'activityId' | 'resultKey'>) => (d.activityId ? `run:${d.activityId}` : d.resultKey);

/** Whose results are not shown to the admins nor told: test accounts and under-21 runners, as on the club table. Throws when not known. */
export const leftOutIds = (db: Db) => clubHiddenIds(db as never, testAccountIds(db as never));

/** Of these people, the admins. The routing screen can send any kind to coaches; this one is for admins only. Not read = nobody. */
export async function onlyAdmins(db: Db, ids: string[]): Promise<string[]> {
  try { return await adminsOf(db, ids); } catch (error) { console.error('[result-approval] admins not read', (error as { code?: string }).code ?? ''); return []; }
}
/** The same, and it throws when they were not read. */
async function adminsOf(db: Db, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const { data, error } = await db.from('athletes').select('*').in('id', ids);
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; role?: string | null; extra_roles?: string[] | null; email?: string | null }>)
    .filter((r) => r.role === 'admin' || r.extra_roles?.includes('admin') || r.email?.toLowerCase().trim() === SUPER_USER_EMAIL).map((r) => r.id);
}

const base = { kind: RESULT_APPROVAL_KIND, url: RESULT_APPROVALS_URL, category: 'management' as const };

/** `rows`: what writeAsks returned. One message per run. Never throws: the row waits in the list either way. */
export async function tellAdmins(db: Db, rows: Decision[]): Promise<void> {
  if (!rows.length) return;
  try {
    const leftOut = await leftOutIds(db);
    const groups = new Map<string, Decision[]>();
    for (const d of rows) if (!d.athleteId || !leftOut.has(d.athleteId)) groups.set(groupKeyOf(d), [...(groups.get(groupKeyOf(d)) ?? []), d]);
    if (!groups.size) return;
    const told = [...groups.values()].flat().map((d) => d.id);
    // Marked before it is sent: twice is worse than once too few, and the reminder follows either way.
    const { error } = await db.from(APPROVALS).update({ told_at: new Date().toISOString() }).in('id', told).is('told_at', null);
    if (error) throw error;
    const narrow = (ids: string[]) => onlyAdmins(db, ids);
    if (groups.size > ONE_BY_ONE) {
      await notifyStaff({ ...base, tag: 'result-approval', narrow, copy: (l) => resultApprovalManyCopy(l, { count: groups.size }) });
      return;
    }
    const ids = [...groups.values()].flatMap((g) => (g[0].athleteId ? [g[0].athleteId] : []));
    const { data } = ids.length ? await db.from('athletes').select('id, name').in('id', ids) : { data: [] };
    const names = new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name]));
    for (const [key, [d]] of groups) {
      await notifyStaff({
        ...base, tag: `result-approval-${key}`, narrow, actorAthleteId: d.athleteId,
        copy: (l) => resultApprovalCopy(l, { name: (d.athleteId && names.get(d.athleteId)) || d.runnerName }),
      });
    }
  } catch (err) {
    console.error('[result-approval] admins not told:', errorCode(err));
  }
}

/** How many runs wait, as the list counts them. Null: the switch is off, or it could not be read. */
export async function waitingCount(db: Db): Promise<number | null> {
  try {
    if ((await approvalMode(db)) !== 'on') return null;
    const [{ data, error }, leftOut] = await Promise.all([db.from(APPROVALS).select('athlete_id, activity_id, result_key').eq('status', 'waiting').order('waiting_since').order('id').limit(1000), leftOutIds(db)]);
    if (error) return null;
    return new Set(((data ?? []) as Array<{ athlete_id: string | null; activity_id: string | null; result_key: string }>)
      .filter((r) => !r.athlete_id || !leftOut.has(r.athlete_id)).map((r) => groupKeyOf({ activityId: r.activity_id, resultKey: r.result_key }))).size;
  } catch {
    return null;
  }
}

/** Once per result, three days after it began to wait: "N results wait". `send`: the tick's own once-only
 * sender; it throws when nobody was told. Marked before it is sent, so nobody hears it twice; when it failed before the first message
 * left, the marks are taken off and the next try, or the next day, reminds. Returns how many it was about. */
export async function remindAdmins(db: Db, now: Date, send: (copy: Parameters<typeof notifyStaff>[0]) => Promise<number>): Promise<number> {
  if ((await approvalMode(db)) !== 'on') return 0;
  const { data, error } = await db.from(APPROVALS).select('id, athlete_id').eq('status', 'waiting').is('reminded_at', null)
    .lt('waiting_since', new Date(now.getTime() - REMIND_AFTER_MS).toISOString()).order('id').limit(1000);
  if (error) throw error;
  const leftOut = await leftOutIds(db);
  const ids = ((data ?? []) as Array<{ id: string; athlete_id: string | null }>).filter((r) => !r.athlete_id || !leftOut.has(r.athlete_id)).map((r) => r.id);
  if (!ids.length) return 0;
  const count = await waitingCount(db);
  if (!count) return 0;
  const at = now.toISOString();
  let started = false;
  try {
    for (let i = 0; i < ids.length; i += 200) {
      const { error: markError } = await db.from(APPROVALS).update({ reminded_at: at }).in('id', ids.slice(i, i + 200)).is('reminded_at', null);
      if (markError) throw markError;
    }
    await send({ ...base, tag: 'result-approval-reminder', narrow: (list) => adminsOf(db, list), copy: (l) => resultApprovalReminderCopy(l, { count }), onStart: () => { started = true; } });
  } catch (err) {
    if (!started) for (let i = 0; i < ids.length; i += 200) {
      const { error: offError } = await db.from(APPROVALS).update({ reminded_at: null }).in('id', ids.slice(i, i + 200)).eq('reminded_at', at);
      if (offError) console.error('[result-approval] the reminder is not sent again:', (offError as { code?: string }).code ?? '');
    }
    throw err;
  }
  return count;
}
