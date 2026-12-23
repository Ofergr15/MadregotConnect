import type { createServerClient } from '@/lib/supabase/server';
import type { HeardFrom } from '@/lib/join/intake';
import { errCode, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';

// ═════════════════════════════════════════════════════════════════════════════
// WHERE A MEMBER CAME FROM (mgmt-v5 leave-flow, migration 461).
//
// Two places, one answer:
//   member_acquisition                  what an admin recorded. Wins.
//   signup_requests.acquisition_source  stamped when a NEW request is submitted, from what the sign-up already knows:
//                                       the answer to "how did you hear about us", else the door they used.
// Neither = not recorded. Old requests are never stamped and nothing is derived for them at read time: an older
// request does hold a door, but the owner asked for no guesses about old members.
// The sign-up form asks nothing new. Staff only; never sent to a member, never logged.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;

/** The CHECK list of migration 461 (both places). `unknown` = somebody looked and nobody knows. */
export const ACQUISITION_SOURCES = ['friend', 'social', 'web', 'event', 'org', 'invite', 'strava', 'apple', 'other', 'unknown'] as const;
export type AcquisitionSource = (typeof ACQUISITION_SOURCES)[number];
export const isAcquisitionSource = (x: unknown): x is AcquisitionSource => typeof x === 'string' && (ACQUISITION_SOURCES as readonly string[]).includes(x);

const ANSWER: Record<HeardFrom, AcquisitionSource> = {
  'club-member': 'friend', instagram: 'social', facebook: 'social', race: 'event', 'saw-us': 'other', other: 'other',
};

/**
 * The source of a new form request. What the person answered beats the door. The app itself (`app_ios`) says how they
 * signed up, not where they came from, so without an answer it stays null.
 */
export function signupAcquisition(s: { heardFrom?: HeardFrom | null; channel?: unknown; apple?: boolean }): AcquisitionSource | null {
  if (s.heardFrom) return ANSWER[s.heardFrom];
  if (s.channel === 'invite') return 'invite';
  if (s.apple) return 'apple';
  return s.channel === 'web' ? 'web' : null;
}

/** Stamp the request this submission created. Never throws, never fails a sign-up; before 461 it does nothing. */
export async function stampAcquisition(db: Db, requestId: string, source: AcquisitionSource | null): Promise<void> {
  if (!source) return;
  try {
    const { error } = await db.from('signup_requests').update({ acquisition_source: source }).eq('id', requestId);
    if (error && !isSchemaMissing(error)) console.error('[acquisition] stamp failed:', errCode(error));
  } catch (err) {
    console.error('[acquisition] stamp threw:', errCode(err));
  }
}

/** The same for the request a Strava sign-in just opened. */
export async function stampStravaAcquisition(db: Db, athleteId: string): Promise<void> {
  try {
    const { error } = await db.from('signup_requests').update({ acquisition_source: 'strava' })
      .eq('athlete_id', athleteId).eq('status', 'pending').eq('source', 'strava-login').is('acquisition_source', null);
    if (error && !isSchemaMissing(error)) console.error('[acquisition] stamp failed:', errCode(error));
  } catch (err) {
    console.error('[acquisition] stamp threw:', errCode(err));
  }
}

export interface Acquisition {
  source: AcquisitionSource;
  /** `staff` = an admin recorded it; `signup` = stamped when they asked to join. */
  via: 'staff' | 'signup';
  note: string | null;
  referredById: string | null;
  setById: string | null;
  setAt: string | null;
}

type StaffRow = { athlete_id: string; source: AcquisitionSource; note: string | null; referred_by_id: string | null; set_by_id: string | null; set_at: string | null };
type SignupRow = { athlete_id: string | null; acquisition_source: AcquisitionSource | null; created_at: string };


/** Every recorded source by athlete id (one athlete when given). Null = migration 461 is not there. Any other failure throws. */
export async function loadAcquisition(db: Db, athleteId?: string): Promise<Map<string, Acquisition> | null> {
  try {
    const [staff, signup] = await Promise.all([
      fetchAllRows<StaffRow>((a, b) => {
        const q = db.from('member_acquisition').select('athlete_id, source, note, referred_by_id, set_by_id, set_at');
        return (athleteId ? q.eq('athlete_id', athleteId) : q).order('athlete_id').range(a, b);
      }),
      fetchAllRows<SignupRow>((a, b) => {
        const q = db.from('signup_requests').select('id, athlete_id, acquisition_source, created_at').not('acquisition_source', 'is', null);
        return (athleteId ? q.eq('athlete_id', athleteId) : q).order('created_at').order('id').range(a, b);
      }),
    ]);
    const out = new Map<string, Acquisition>();
    // Oldest first: the newest request of somebody who came back wins.
    for (const r of signup) {
      if (r.athlete_id && r.acquisition_source) out.set(r.athlete_id, { source: r.acquisition_source, via: 'signup', note: null, referredById: null, setById: null, setAt: r.created_at });
    }
    for (const r of staff) out.set(r.athlete_id, { source: r.source, via: 'staff', note: r.note, referredById: r.referred_by_id, setById: r.set_by_id, setAt: r.set_at });
    return out;
  } catch (err) {
    if (isSchemaMissing(err)) return null;
    throw err;
  }
}
