import type { createServerClient } from '@/lib/supabase/server';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { HEARD_FROM, type HeardFrom } from '@/lib/join/intake';
import { logCode } from '@/lib/log-code';
import { REPORT_RUN_TYPES } from '@/lib/reports/last-7-days';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import type { LeaveScope } from './access';
import { loadMembers } from './leavers';
import { inRange, type DateRange } from './range';
import { tenureOf } from './tenure';

// Where a member came from. ONE place: the answers on their own join request (signup_requests.intake). "How did you hear about
// us" is theirs (the form, or POST /api/onboarding/heard); what an admin says about it lies beside it under a name of its own,
// so neither writes over the other, and the admin's word is the one that is shown. When nobody said, the door the request itself
// names is shown: an invite link, or a sign-in with Strava. A member with no request has nowhere to keep it. Staff only; never shown to the member.

type Db = ReturnType<typeof createServerClient>;

export const ACQUISITION_SOURCES = ['friend', 'social', 'web', 'event', 'org', 'invite', 'strava', 'apple', 'other', 'unknown'] as const;
export type AcquisitionSource = (typeof ACQUISITION_SOURCES)[number];
export const isAcquisitionSource = (x: unknown): x is AcquisitionSource => typeof x === 'string' && (ACQUISITION_SOURCES as readonly string[]).includes(x);

const ANSWER: Record<HeardFrom, AcquisitionSource> = {
  'club-member': 'friend', instagram: 'social', facebook: 'social', race: 'event', 'saw-us': 'other', other: 'other',
};

/** The key inside `intake`. Readers of `intake` pick the fields they know, so nobody else sees it. */
export const STAFF_SOURCE = 'staffSource';
export interface StaffSource { source: AcquisitionSource; note: string | null; friendId: string | null; byId: string | null; at: string }

export interface Acquisition { source: AcquisitionSource; via: 'staff' | 'signup'; note: string | null; friendId: string | null; byId: string | null; at: string | null }

interface RequestRow { id: string; athlete_id: string; created_at: string; heard?: unknown; who?: unknown; staff?: unknown; channel?: unknown; door?: unknown }
const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);

/** The door written on the request. The plain form, on the website or in the app, says nothing; Apple is not written on it. */
const doorOf = (r: Pick<RequestRow, 'channel' | 'door'>): AcquisitionSource | null =>
  r.channel === 'invite' ? 'invite' : r.door === 'strava-login' ? 'strava' : null;

export function acquisitionOf(r: Pick<RequestRow, 'created_at' | 'heard' | 'who' | 'staff' | 'channel' | 'door'>): Acquisition | null {
  const s = (r.staff && typeof r.staff === 'object' ? r.staff : {}) as Partial<StaffSource>;
  if (isAcquisitionSource(s.source)) return { source: s.source, via: 'staff', note: text(s.note), friendId: text(s.friendId), byId: text(s.byId), at: text(s.at) };
  const heard = HEARD_FROM.find((h) => h === r.heard);
  if (heard) return { source: ANSWER[heard], via: 'signup', note: text(r.who), friendId: null, byId: null, at: r.created_at };
  const door = doorOf(r);
  return door && { source: door, via: 'signup', note: null, friendId: null, byId: null, at: r.created_at };
}

export interface Kept { requestId: string; acquisition: Acquisition | null }

/** By athlete, from their newest request (the one POST /api/onboarding/heard writes on). Null = no such column yet. */
export async function loadAcquisitions(db: Db, athleteId?: string): Promise<Map<string, Kept> | null> {
  const read = (channel: string) => fetchAllRows<RequestRow>((a, b) => {
    // Typed as a plain string: the client reads the columns out of a literal, and this one has a changing part.
    const cols: string = `id, athlete_id, created_at, door:source${channel}, heard:intake->>heardFrom, who:intake->>heardWho, staff:intake->${STAFF_SOURCE}`;
    const q = db.from('signup_requests').select(cols).neq('status', 'member');
    return (athleteId ? q.eq('athlete_id', athleteId) : q.not('athlete_id', 'is', null)).order('created_at').order('id').range(a, b).returns<RequestRow[]>();
  });
  try {
    const rows = await read(', channel').catch((err) => { if (isMissingColumn(err, 'channel')) return read(''); throw err; });
    return new Map(rows.map((r) => [r.athlete_id, { requestId: r.id, acquisition: acquisitionOf(r) }]));
  } catch (err) {
    if (isSchemaMissing(err)) return null;
    throw err;
  }
}

/** Merged: every other answer on the request stays. False = the request is not there any more. */
export async function saveStaffSource(db: Db, requestId: string, said: StaffSource): Promise<boolean> {
  const { data, error } = await db.from('signup_requests').select('intake').eq('id', requestId).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const before = data.intake && typeof data.intake === 'object' && !Array.isArray(data.intake) ? data.intake as Record<string, unknown> : {};
  const written = await db.from('signup_requests').update({ intake: { ...before, [STAFF_SOURCE]: said } as never }).eq('id', requestId).select('id');
  if (written.error) throw written.error;
  return !!written.data?.length;
}

export interface SourceCount { joined: number; stillMembers: number; /** A run in the last 14 days; null when the runs could not be read. */ active: number | null }
export interface SourcesAnswer {
  range: DateRange; scope: LeaveScope; joined: number; available: boolean;
  /** Only sources somebody came from, largest first; null while not available. */
  sources: Array<{ source: AcquisitionSource } & SourceCount> | null;
  notRecorded: SourceCount | null;
}

/** Who joined in the range, by where they came from, and how many of them stayed. The same people as the leavers list counts. */
export async function countSources(db: Db, scope: LeaveScope, range: DateRange, now: Date = new Date()): Promise<SourcesAnswer> {
  const [members, kept, ran] = await Promise.all([loadMembers(db, scope, false), loadAcquisitions(db), ranLately(db, now)]);
  const joined = members.filter((m) => {
    const since = tenureOf({ createdAt: m.created_at, approvedAt: m.approved_at, isAcademy: m.is_academy, academyJoinedOn: m.academy_joined_on }, now)?.since;
    return !!since && inRange(since, range);
  });
  const sourceOf = (id: string) => kept?.get(id)?.acquisition?.source ?? null;
  const count = (ms: typeof joined): SourceCount => {
    const still = ms.filter((m) => m.status !== REMOVED_STATUS);
    return { joined: ms.length, stillMembers: still.length, active: ran ? still.filter((m) => ran.has(m.id)).length : null };
  };
  return {
    range, scope, joined: joined.length, available: kept !== null,
    sources: kept && ACQUISITION_SOURCES.map((source) => ({ source, ...count(joined.filter((m) => sourceOf(m.id) === source)) }))
      .filter((s) => s.joined > 0).sort((a, b) => b.joined - a.joined),
    notRecorded: kept && count(joined.filter((m) => !sourceOf(m.id))),
  };
}

/** `start_time` is the runner's own clock, so it is compared as a day. */
async function ranLately(db: Db, now: Date): Promise<Set<string> | null> {
  const since = israelToday(new Date(now.getTime() - 13 * 86_400_000));
  try {
    const rows = await fetchAllRows<{ athlete_id: string }>((a, b) => db.from('athlete_activities').select('id, athlete_id')
      .in('activity_type', REPORT_RUN_TYPES).gte('start_time', since).order('id').range(a, b));
    return new Set(rows.map((r) => r.athlete_id));
  } catch (err) {
    console.error('[lifecycle] recent runs not read:', logCode(err));
    return null;
  }
}
