import type { SupabaseClient } from '@supabase/supabase-js';
import { withCoverers, type At, type CoverTo } from '@/lib/academy/coach-cover-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { academyManagerAthleteIds } from '@/lib/academy/thread-server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

// Who hears a runner's flagged workout feedback — pain, "very hard", or "I'd like a
// reply" — besides the routed staff list (2026-10-19).
//
// The routed list (`notifyStaff`, Control Room → התראות) resolved to the operator
// account alone, so in two months the club's coach received none of the 16 alerts
// and none of the 8 reply requests got an answer: the job existed, but only on an
// account nobody coaches from. staff.ts says what the fix must be — this caller gets
// its own recipient list rather than widening the shared fallback a third time:
//
//   - an academy trainee: every coach of theirs (all equal) and whoever covers for one of them today, plus the academy
//     managers (academy_manager holders and super users — the chat's own definition,
//     thread-server.ts), who have authority over every trainee; a trainee with no
//     coach still reaches the managers;
//   - a club runner: the club's coaches (`coach`, as the primary role or an extra one).
//
// The `Test Coach` fixture (a non-Strava `@madregot.local` address) is left out:
// it holds the coach role for QA, and an alert to it is an alert to nobody.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export interface FeedbackRecipientFacts {
  isAcademy: boolean;
  academyCoaches: string[];
  managers: string[];
  clubCoaches: string[];
}

/** The people a flagged feedback reaches, and whose job it is: their coach, or the managers. */
export function pickFeedbackRecipients(
  runnerId: string,
  f: FeedbackRecipientFacts,
): { ids: string[]; to: 'coach' | 'managers' | null; academy: boolean } {
  const without = (ids: string[]) => [...new Set(ids.filter((id) => id && id !== runnerId))];
  if (f.isAcademy) {
    const coaches = without(f.academyCoaches);
    const ids = without([...coaches, ...f.managers]);
    return { ids, to: coaches.length ? 'coach' : ids.length ? 'managers' : null, academy: true };
  }
  const ids = without(f.clubCoaches);
  return { ids, to: ids.length ? 'coach' : null, academy: false };
}

/** A QA fixture account: `@madregot.local`, but not the synthetic Strava address real people sign in with. */
export function isFixtureEmail(email: string | null | undefined): boolean {
  const e = (email || '').trim().toLowerCase();
  return e.endsWith('@madregot.local') && !e.endsWith('@strava.madregot.local');
}

/**
 * Is this runner an academy trainee? `null` = not known: the read failed twice, or there is no
 * such row. Never read null as "a club runner": that hands a trainee's pain to the club's coaches.
 */
export async function academyMembership(supabase: Db, runnerId: string): Promise<boolean | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const { data, error } = await supabase.from('athletes').select('is_academy').eq('id', runnerId).maybeSingle();
      if (!error) return data ? !!data.is_academy : null;
      console.error('[pain] academy membership unreadable:', error.code);
    } catch (err) {
      console.error('[pain] academy membership unreadable:', (err as Error)?.name);
    }
  }
  return null;
}

/** Who sees every runner's pain whatever their club: the admins and the super user. For an alert whose runner's side is not known. `onUnread`: told once when one of the reads failed. */
export async function adminRecipientIds(supabase: Db, onUnread?: () => void): Promise<string[]> {
  const none = { data: [], error: null };
  let threwOne = false;
  const threw = () => { threwOne = true; return none; };
  const from = () => supabase.from('athletes').select('id, email, status');
  const reads = await Promise.all([
    Promise.resolve().then(() => from().eq('role', 'admin')).catch(threw),
    Promise.resolve().then(() => from().contains('extra_roles', ['admin'])).catch(threw),
    Promise.resolve().then(() => from().eq('is_super_user', true)).catch(threw),
    Promise.resolve().then(() => from().eq('email', SUPER_USER_EMAIL)).catch(threw),
  ]);
  if (threwOne || reads.some((r) => r.error && !isSchemaMissing(r.error))) onUnread?.();
  const rows = reads.flatMap((r) => (r.error ? [] : r.data || [])) as Array<{ id: string; email: string | null; status?: string | null }>;
  return [...new Set(rows.filter((r) => !isFixtureEmail(r.email) && (r.status ?? 'active') === 'active').map((r) => r.id))];
}

/**
 * Reads the facts and picks. Best-effort: a failed read costs only that source; an unknown side reaches the admins only.
 * `incomplete` says that happened, so a caller that must not lose anybody (the pain alert) can ask again.
 */
export async function feedbackRecipients(
  supabase: Db,
  runnerId: string,
  /** When what is told was written: whoever covers hears only of their days. Left out: now. */
  at?: At,
): Promise<ReturnType<typeof pickFeedbackRecipients> & { incomplete?: true; /** Who of them hears only by a cover, to which day. */ coverTo?: CoverTo }> {
  const isAcademy = await academyMembership(supabase, runnerId);
  if (isAcademy === null) {
    const ids = (await adminRecipientIds(supabase)).filter((id) => id !== runnerId);
    return { ids, to: ids.length ? 'managers' : null, academy: false, incomplete: true };
  }
  let incomplete = false;
  let academyCoaches: string[] = [];
  let managers: string[] = [];
  let coverTo: CoverTo = new Map();
  let clubCoaches: string[] = [];
  if (isAcademy) {
    [academyCoaches, managers] = await Promise.all([
      coachIdsOf(supabase, runnerId, undefined, { orThrow: true })
        .catch(() => { incomplete = true; return coachIdsOf(supabase, runnerId).catch(() => [] as string[]); })
        .then((ids) => withCoverers(supabase, runnerId, ids, at)).then((w) => { coverTo = w.coverTo; return w.ids; }),
      academyManagerAthleteIds(supabase, { strict: true })
        .catch(() => { incomplete = true; return academyManagerAthleteIds(supabase); }),
    ]);
  } else {
    const none = { data: [], error: { message: 'read threw' } };
    const [primary, extra] = await Promise.all([
      Promise.resolve().then(() => supabase.from('athletes').select('id, email, status').eq('role', 'coach')).catch(() => none),
      // `extra_roles` is migration 127; a database without it is primary roles only.
      Promise.resolve().then(() => supabase.from('athletes').select('id, email, status').contains('extra_roles', ['coach'])).catch(() => none),
    ]);
    incomplete = [primary.error, extra.error].some((e) => e && !isSchemaMissing(e));
    const rows = [...(primary.error ? [] : primary.data || []), ...(extra.error ? [] : extra.data || [])] as Array<{ id: string; email: string | null; status?: string | null }>;
    clubCoaches = rows.filter((r) => !isFixtureEmail(r.email) && (r.status ?? 'active') === 'active').map((r) => r.id);
  }
  const picked = pickFeedbackRecipients(runnerId, { isAcademy, academyCoaches, managers, clubCoaches });
  return { ...picked, ...(coverTo.size ? { coverTo } : {}), ...(incomplete ? { incomplete: true as const } : {}) };
}
