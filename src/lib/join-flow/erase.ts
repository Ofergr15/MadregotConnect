import type { SupabaseClient } from '@supabase/supabase-js';
import { DAY_MS, JOIN_RETENTION } from '@/lib/retention/policy';
import { withoutJoiner, withoutPersonal } from './joiner';
import { LIMIT_STEPS } from './limits';

/** The few filters used here, on a read and on a write alike. */
interface Filters { eq(c: string, v: string): Filters; lt(c: string, v: string): Filters; is(c: string, v: null): Filters; like(c: string, v: string): Filters }
const narrowed = <Q>(q: Q, only: (q: Filters) => Filters): Q => only(q as unknown as Filters) as unknown as Q;

/**
 * Nightly. Takes the birth date and the parent's phone out of a join request:
 *  - `declinedDays` after a "no";
 *  - `unansweredDays` after it was sent, when nobody answered;
 *  - the same when staff moved them to the U21 track, whose own row holds them from then on;
 *  - of a deleted account, whatever deleted it: a staff delete leaves an approved request with no
 *    athlete_id, and a self-delete leaves the placeholder address (lib/account/leftovers).
 * The request itself stays, as before. Never throws; the next night does what this one could not.
 */
export async function eraseJoinAnswers(db: SupabaseClient, nowMs = Date.now()): Promise<{ erased: number; failed: string[] }> {
  const out = { erased: 0, failed: [] as string[] };
  const before = (days: number) => new Date(nowMs - days * DAY_MS).toISOString();
  const due: Array<{ what: string; clean: (intake: unknown) => unknown; only: (q: Filters) => Filters }> = [
    { what: 'declined', clean: withoutJoiner, only: (q) => q.eq('status', 'rejected').lt('rejected_at', before(JOIN_RETENTION.declinedDays)) },
    { what: 'unanswered', clean: withoutPersonal, only: (q) => q.eq('status', 'pending').lt('created_at', before(JOIN_RETENTION.unansweredDays)) },
    { what: 'moved to U21', clean: withoutPersonal, only: (q) => q.eq('status', 'moved').lt('created_at', before(JOIN_RETENTION.unansweredDays)) },
    { what: 'deleted by staff', clean: withoutJoiner, only: (q) => q.eq('status', 'approved').is('athlete_id', null) },
    { what: 'deleted', clean: withoutJoiner, only: (q) => q.like('email', 'deleted+%@invalid') },
  ];
  for (const d of due) {
    try {
      const { data, error } = await narrowed(db.from('signup_requests').select('id, intake').not('intake->>joiner', 'is', null), d.only).order('id').limit(1000);
      if (error) throw error;
      for (const r of (data ?? []) as Array<{ id: string; intake: unknown }>) {
        const clean = d.clean(r.intake);
        if (clean === r.intake) continue;
        // The same condition again: a decision taken back meanwhile stands.
        const { error: writeError } = await narrowed(db.from('signup_requests').update({ intake: clean }).eq('id', r.id), d.only);
        if (writeError) throw writeError;
        out.erased++;
      }
    } catch (err) {
      out.failed.push(`${d.what}: ${(err as { code?: string }).code ?? 'failed'}`);
    }
  }
  try {
    const { error } = await db.from('onboarding_events').delete().in('step', [...LIMIT_STEPS]).lt('created_at', before(JOIN_RETENTION.limitRowDays));
    if (error) throw error;
  } catch (err) {
    out.failed.push(`limits: ${(err as { code?: string }).code ?? 'failed'}`);
  }
  return out;
}
