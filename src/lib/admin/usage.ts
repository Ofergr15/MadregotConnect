import type { createServerClient } from '@/lib/supabase/server';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { heldRoles } from '@/lib/auth/roles';
import { COACH_ID } from '@/lib/constants';
import { isMember } from '@/lib/groups/pack-manage-right';
import { pushReach } from '@/lib/push';
import { fetchAllRows, MAX_ROWS } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;

/**
 * Who uses the app and the website, for the super user alone (GET /api/admin/usage). Only what is stored today for other reasons:
 * by name only what an admin's people screen already shows (last opening, last opening of the website, notifications on or off), and the
 * versions and the rest as totals.
 * No screens, no minutes, no history, no place and no address: none of those is in our database, and none is asked for here.
 */

const DAY = 86_400_000;
export const WEB_DAYS = 30;
/** Lines of the list by name. Whoever is past it is said, never dropped quietly. */
export const LIST_MAX = 500;
const PER_READ = 40; // ids go into the address of the read

export interface Counts { members: number; today: number; week: number; month: number; never: number }
export interface CountRow extends Counts { key: string | null; name?: string }
export interface UsagePerson {
  id: string; name: string; role: string; pack: string | null;
  lastSeenAt: string | null; webOpenedAt: string | null; push: boolean;
}
export interface Usage {
  at: string; totals: Counts; byRole: CountRow[]; byPack: CountRow[];
  /** Members by the version of their newest phone and of their last opening of the website. `null` = none is known. */
  byApp: Array<{ key: string | null; members: number }>; byWeb: Array<{ key: string | null; members: number }>;
  people: UsagePerson[];
  /** `more` = past LIST_MAX. `notNamed` = under 21, or not known to be 21 or more: they are in the numbers alone.
   *  `admins` = whose main role is admin: the people screen leaves them out, so they are in the numbers alone here too. */
  list: { shown: number; more: number; notNamed: number; admins: number };
  web: { days: number; cut: boolean };
}

interface Member {
  id: string; name: string | null; role: string | null; extra_roles: string[] | null; group_id: string | null;
  status: string | null; approved: boolean | null; last_seen_at: string | null;
}
interface Phone { athlete_id: string; app_version: string | null; last_seen_at: string | null }
interface Boot { athlete_id: string | null; app_version: string | null; created_at: string }

const ROLES = ['admin', 'coach', 'academy_manager', 'academy_coach'];
const roleOf = (m: Member) => { const held = heldRoles(m.role, m.extra_roles); return ROLES.find((r) => held.includes(r)) ?? 'runner'; };

export function countOf(members: Array<Pick<Member, 'last_seen_at'>>, now: Date): Counts {
  const today = israelToday(now);
  const seen = members.map((m) => (m.last_seen_at ? new Date(m.last_seen_at) : null));
  const within = (days: number) => seen.filter((d) => d && now.getTime() - d.getTime() < days * DAY).length;
  return { members: members.length, today: seen.filter((d) => d && israelToday(d) === today).length, week: within(7), month: within(30), never: seen.filter((d) => !d).length };
}

function grouped<T>(rows: T[], keyOf: (r: T) => string | null): Map<string | null, T[]> {
  const out = new Map<string | null, T[]>();
  for (const r of rows) { const k = keyOf(r); out.set(k, [...(out.get(k) ?? []), r]); }
  return out;
}

/** Newest version first, "not known" last. */
const byVersion = (a: { key: string | null }, b: { key: string | null }) =>
  a.key === null ? 1 : b.key === null ? -1 : b.key.localeCompare(a.key, 'en', { numeric: true });

/** Throws when any part was not read: half of a picture of who uses the app would be read as "they do not". */
export async function loadUsage(db: Db, now = new Date()): Promise<Usage> {
  const since = new Date(now.getTime() - WEB_DAYS * DAY).toISOString();
  const [rows, packs, phones, boots, tests] = await Promise.all([
    fetchAllRows<Member>((from, to) => db.from('athletes')
      .select('id, name, role, extra_roles, group_id, status, approved, last_seen_at').eq('coach_id', COACH_ID).order('id').range(from, to)),
    db.from('groups').select('id, name').eq('coach_id', COACH_ID),
    fetchAllRows<Phone>((from, to) => db.from('athlete_devices')
      .select('athlete_id, app_version, last_seen_at').is('revoked_at', null).order('id').range(from, to)),
    fetchAllRows<Boot>((from, to) => db.from('client_events')
      .select('athlete_id, app_version, created_at').eq('kind', 'boot').gte('created_at', since)
      .order('created_at', { ascending: false }).order('id').range(from, to)),
    testAccountIds(db, { orThrow: true }),
  ]);
  if (packs.error) throw packs.error;
  const packName = new Map(((packs.data ?? []) as Array<{ id: string; name: string | null }>).map((g) => [g.id, g.name ?? '']));
  const members = rows.filter((m) => isMember(m) && !tests.has(m.id));
  const ids = members.map((m) => m.id);

  const chunks = Array.from({ length: Math.ceil(ids.length / PER_READ) }, (_, i) => ids.slice(i * PER_READ, (i + 1) * PER_READ));
  const [adults, reach] = await Promise.all([Promise.all(chunks.map((c) => surelyNotU21(db as never, c))), pushReach(ids)]);
  if (!reach) throw new Error('push devices were not read');
  const named = new Set(adults.flatMap((s) => [...s]));

  const phone = new Map<string, Phone>();
  for (const p of phones) {
    const had = phone.get(p.athlete_id);
    if (!had || (p.last_seen_at ?? '') > (had.last_seen_at ?? '')) phone.set(p.athlete_id, p);
  }
  const web = new Map<string, Boot>(); // newest first, so the first of each person is the last opening
  for (const b of boots) if (b.athlete_id && !web.has(b.athlete_id)) web.set(b.athlete_id, b);

  const counts = (keyOf: (m: Member) => string | null) => [...grouped(members, keyOf)].map(([key, of]) => ({ key, ...countOf(of, now) }));
  const versions = (keyOf: (m: Member) => string | null) => [...grouped(members, keyOf)].map(([key, of]) => ({ key, members: of.length })).sort(byVersion);

  // As api/admin/people: a main role of admin is not in the list; admin beside another role is.
  const listable = members.filter((m) => m.role !== 'admin');
  const adultsHere = listable.filter((m) => named.has(m.id)).sort((a, b) => (b.last_seen_at ?? '').localeCompare(a.last_seen_at ?? ''));
  const people = adultsHere.slice(0, LIST_MAX).map((m): UsagePerson => ({
    id: m.id, name: m.name ?? '', role: roleOf(m), pack: m.group_id ? packName.get(m.group_id) ?? null : null,
    lastSeenAt: m.last_seen_at, webOpenedAt: web.get(m.id)?.created_at ?? null, push: (reach.get(m.id)?.devices ?? 0) > 0,
  }));
  return {
    at: now.toISOString(), totals: countOf(members, now),
    byRole: counts(roleOf).sort((a, b) => b.members - a.members),
    byPack: counts((m) => m.group_id).map((r) => ({ ...r, name: r.key ? packName.get(r.key) ?? '' : '' })).sort((a, b) => b.members - a.members),
    byApp: versions((m) => phone.get(m.id)?.app_version ?? null), byWeb: versions((m) => web.get(m.id)?.app_version ?? null),
    people, list: { shown: people.length, more: adultsHere.length - people.length, notNamed: listable.length - adultsHere.length, admins: members.length - listable.length },
    web: { days: WEB_DAYS, cut: boots.length >= MAX_ROWS },
  };
}
