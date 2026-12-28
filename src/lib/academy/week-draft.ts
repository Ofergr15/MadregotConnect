import type { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { errorCode } from '@/lib/errors/swallowed';

type Row = { athlete_id: string; state: string; published_at: string | null };

/**
 * Who of these trainees has a week that was written and is not out: a draft, one waiting for its time,
 * one whose publish began and did not finish, or one that was taken back.
 * The editor keeps them in weekly_plan_versions alone (lib/plan-builder/server `saveDraft`), so weekly_plans says nothing of them.
 * Null = not read, which is not "none". For staff only: a trainee does not hear of a draft.
 */
export async function withWeekDraft(db: ReturnType<typeof createServerClient>, ids: string[], weekStart: string): Promise<Set<string> | null> {
  if (!ids.length) return new Set();
  try {
    const rows = await fetchAllRows<Row>((from, to) => db.from('weekly_plan_versions').select('id, athlete_id, state, published_at')
      .in('athlete_id', ids).eq('week_start', weekStart).in('state', ['draft', 'scheduled', 'unpublished', 'published']).order('id').range(from, to));
    // `published` with no time is a publish that began: its week is not in weekly_plans yet, and may never be.
    const out = new Set(rows.filter((r) => r.state === 'published' && r.published_at).map((r) => r.athlete_id));
    const waits = (r: Row) => r.state === 'draft' || r.state === 'scheduled' || (r.state === 'published' && !r.published_at) || (r.state === 'unpublished' && !out.has(r.athlete_id));
    return new Set(rows.filter(waits).map((r) => r.athlete_id));
  } catch (err) {
    console.error('academy: drafts of the week were not read (nobody is said to have none):', errorCode(err));
    return null;
  }
}
