import type { SupabaseClient } from '@supabase/supabase-js';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

/**
 * When a week first went out to its runners (WG-17). `weekly_plans.created_at` is when its row was made, and a week that
 * was a draft first has it days before anybody could see it: "new" was over by the time the week was up, and a runner who
 * opened the app in between counted as having read it.
 *
 * The first publish among the plan's versions; none, or no table yet: when the row was made, as before. `strict`: a failed
 * read throws. Without it the time of the row stands in.
 */
export async function firstPublishedAt(db: SupabaseClient, plan: { id?: string | null; created_at?: string | null }, opts: { strict?: boolean } = {}): Promise<string | null> {
  const made = plan.created_at ?? null;
  if (!plan.id) return made;
  const { data, error } = await db.from('weekly_plan_versions').select('published_at')
    .eq('plan_id', plan.id).not('published_at', 'is', null).order('published_at', { ascending: true }).limit(1);
  if (error && !isSchemaMissing(error)) {
    if (opts.strict) throw error;
    noteSwallowed('plans.first-published', error);
  }
  const first = (data as Array<{ published_at: string | null }> | null)?.[0]?.published_at;
  // Never before the row itself: versions of an earlier row are not this one's.
  return first && made && Date.parse(first) > Date.parse(made) ? first : made ?? first ?? null;
}
