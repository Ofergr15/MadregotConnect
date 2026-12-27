import type { SupabaseClient } from '@supabase/supabase-js';
import { MASKED_STATS, parseHiddenStats, type MaskedStat } from '@/lib/activities/hidden-stats';
import { addDaysToDateStr } from '@/lib/utils';

/** A page this full may have been cut short, and then it is not known what the rest hid. */
const PAGE = 1000;
const missingColumn = (e: { code?: string }) => e.code === '42703' || e.code === 'PGRST204';

/**
 * What this runner's shared pictures leave out (lib/share/mask.ts): what they hide by default
 * (`athletes.default_hidden_fields`), and, for a picture of a span of days, whatever they hid on
 * any run in it, since a total carries that run too. A failed read hides everything.
 */
export async function readShareHidden(db: SupabaseClient, athleteId: string, span?: { from: string; to: string }): Promise<MaskedStat[]> {
  try {
    const [own, items] = await Promise.all([
      db.from('athletes').select('default_hidden_fields').eq('id', athleteId).maybeSingle(),
      span
        ? db.from('feed_items').select('payload, athlete_activities!inner(athlete_id)')
          .eq('athlete_activities.athlete_id', athleteId)
          .gte('athlete_activities.start_time', `${span.from}T00:00:00`)
          .lt('athlete_activities.start_time', `${addDaysToDateStr(span.to, 1)}T00:00:00`)
          .not('payload', 'is', null).limit(PAGE)
        : null,
    ]);
    // Before migration 193 there was nothing to hide by default.
    if (own.error ? !missingColumn(own.error) : !own.data) return [...MASKED_STATS];
    if (items && (items.error || (items.data ?? []).length >= PAGE)) return [...MASKED_STATS];
    const hidden = parseHiddenStats((own.data as { default_hidden_fields?: unknown } | null)?.default_hidden_fields);
    for (const f of (items?.data ?? []) as Array<{ payload?: { hiddenFields?: unknown } | null }>) {
      for (const k of parseHiddenStats(f.payload?.hiddenFields)) hidden.add(k);
    }
    return [...hidden];
  } catch {
    return [...MASKED_STATS];
  }
}

/**
 * What the year and birthday stories leave out: the default list, and the pace when it was hidden on
 * the run of the year or on a run that holds one of the records, the runs those pictures are about.
 */
export async function readYearShareHidden(
  db: SupabaseClient, athleteId: string,
  stats: { moment?: { activityId?: string | null } | null; bests?: Array<{ activityId?: string | null }> } | null | undefined,
): Promise<MaskedStat[]> {
  const ids = [stats?.moment?.activityId, ...(stats?.bests ?? []).map((b) => b.activityId)].filter((id): id is string => !!id);
  const [own, runs] = await Promise.all([readShareHidden(db, athleteId), readRunsHidden(db, [...new Set(ids)])]);
  return own.includes('pace') || ![...runs.values()].some((h) => h.has('pace')) ? own : [...own, 'pace'];
}

const IDS = 150;
/** What was hidden on each of these runs. A run that is not in the answer hid nothing; a read that failed hides everything on all of them. */
export async function readRunsHidden(db: SupabaseClient, activityIds: string[]): Promise<Map<string, Set<MaskedStat>>> {
  const out = new Map<string, Set<MaskedStat>>();
  try {
    for (let i = 0; i < activityIds.length; i += IDS) {
      const { data, error } = await db.from('feed_items').select('activity_id, payload').in('activity_id', activityIds.slice(i, i + IDS));
      if (error) throw error;
      for (const f of (data ?? []) as Array<{ activity_id: string; payload?: { hiddenFields?: unknown } | null }>) {
        const hidden = parseHiddenStats(f.payload?.hiddenFields);
        if (hidden.size) out.set(f.activity_id, new Set([...(out.get(f.activity_id) ?? []), ...hidden]));
      }
    }
    return out;
  } catch {
    return new Map(activityIds.map((id) => [id, new Set(MASKED_STATS)]));
  }
}
