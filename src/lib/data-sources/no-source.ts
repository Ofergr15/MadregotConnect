import { notPausedToday } from '@/lib/athletes/away-server';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID, isSuperUser } from '@/lib/constants';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { israelToday } from '@/lib/utils';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { youthAthleteIds } from '@/lib/youth/world';
import type { Provider } from '@/lib/providers/health';
import { connectFailureKey, parseConnectFailure, type ConnectFailureCode } from './connect-failure';

/**
 * Members the club let in whose runs reach us from nowhere (item 99b): no Garmin, no Strava, and no iPhone that shares
 * Apple Health or receives workouts. One rule for the staff list (GET /api/admin/no-source) and for the one reminder
 * (./no-source-nudge.ts), so the two never disagree about who has a source.
 *
 * Out: anyone not `active` (left, removed, invited), anyone not approved, all staff (any role they hold, and the super
 * user; the club's own account with them), QA test accounts.
 * A credential is only asked "is it set?" (`has_garmin` / `has_strava`, migration 165).
 */
type Db = ReturnType<typeof createServerClient>;

export interface NoSourceRow {
  id: string;
  name: string | null;
  role: string | null;
  created_at: string | null;
  approved_at: string | null;
  last_seen_at: string | null;
  notification_prefs: Record<string, unknown> | null;
  /** 'active' | 'injured' | 'paused' (migration 186); null = never set. */
  availability: string | null;
  /** `is_youth`, or the u21 role. */
  youth: boolean;
}

const COLUMNS = 'id, name, email, role, extra_roles, is_super_user, availability, created_at, approved_at, last_seen_at, notification_prefs, garmin_auth:has_garmin, strava_auth:has_strava';
const CHUNK = 100;

/** `ids` of these who have an iPhone that shares Health or takes workouts. Throws on a failed read. */
export async function withAppleSource(db: Db, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await db.from(WATCH_TABLES.devices).select('athlete_id, health_authorized, scheduler_authorized')
      .in('athlete_id', ids.slice(i, i + CHUNK)).is('revoked_at', null);
    if (error && isMissingTable(error)) return out;
    if (error) throw error;
    for (const d of (data || []) as Array<{ athlete_id: string; health_authorized: boolean | null; scheduler_authorized: boolean | null }>) {
      if (d.health_authorized || d.scheduler_authorized) out.add(d.athlete_id);
    }
  }
  return out;
}

/** QA accounts. Unlike lib/athletes/test-accounts.ts this throws on a failed read: the reminder must not go out on a guess. */
async function testIds(db: Db): Promise<Set<string>> {
  const { data, error } = await db.from('athletes').select('id').eq('is_test_account', true);
  if (error && !isMissingColumn(error, 'is_test_account')) throw error;
  return new Set(((data || []) as Array<{ id: string }>).map((r) => r.id));
}

type Read = Omit<NoSourceRow, 'youth'> & {
  email: string | null; extra_roles: unknown; is_super_user: boolean | null; garmin_auth: unknown; strava_auth: unknown;
};
const isStaffMember = (r: Read) => r.is_super_user === true || isSuperUser(r.email) || holdsStaffRole(heldRoles(r.role, r.extra_roles));

/** Throws on a failed read: "nobody" and "we could not look" are different answers. */
export async function membersWithoutSource(db: Db): Promise<NoSourceRow[]> {
  const [rows, tests, youth] = await Promise.all([
    fetchAllRows<Read>((from, to) =>
      db.from('athletes').select(COLUMNS).eq('coach_id', COACH_ID).eq('status', 'active').eq('approved', true).order('id').range(from, to)),
    testIds(db),
    youthAthleteIds(db),
  ]);
  if (youth.failed) throw new Error('youth list unreadable');
  const bare = rows.filter((r) => !r.garmin_auth && !r.strava_auth && !isStaffMember(r) && !tests.has(r.id));
  const apple = await withAppleSource(db, bare.map((r) => r.id));
  const out = bare.filter((r) => !apple.has(r.id));
  // A break with days ends by itself: whoever is back from one is expected to run again.
  const back = await notPausedToday(db, out.filter((r) => r.availability === 'paused').map((r) => r.id), israelToday());
  if (!back) throw new Error('breaks unreadable');
  return out.map((r) => ({ ...r, ...(back.has(r.id) ? { availability: 'active' } : {}), youth: youth.ids.has(r.id) || r.role === 'u21' }));
}

export interface LastAttempt { provider: Provider; at: string; code: ConnectFailureCode; attempts: number }

/** Each member's latest failed connect, whichever provider. A member who never tried (or was never recorded) is absent. */
export async function lastAttempts(db: Db, ids: string[]): Promise<Map<string, LastAttempt>> {
  const out = new Map<string, LastAttempt>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const owner = new Map<string, { id: string; provider: Provider }>();
    for (const id of ids.slice(i, i + CHUNK)) for (const provider of ['garmin', 'strava'] as const) owner.set(connectFailureKey(provider, id), { id, provider });
    const { data, error } = await db.from('app_settings').select('key, value').in('key', [...owner.keys()]);
    if (error) throw error;
    for (const r of (data || []) as Array<{ key: string; value: unknown }>) {
      const who = owner.get(r.key);
      const f = parseConnectFailure(r.value);
      if (!who || !f) continue;
      const seen = out.get(who.id);
      if (!seen || Date.parse(f.at) > Date.parse(seen.at)) out.set(who.id, { provider: who.provider, at: f.at, code: f.code, attempts: f.attempts });
    }
  }
  return out;
}
