import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { clubHiddenIds } from '@/lib/youth/world';
import { nextBirthday } from '@/lib/events/upcoming';
import { BIRTHDAY_DAYS_KEY, readBirthdayDays, untilAfter } from '@/lib/feed/celebration-days';
import { birthdayBody, birthdayPostAllowed } from '@/lib/feed/birthday';
import { readStorySettings, storyGateMany } from '@/lib/stories/gate';
import { effectiveFor, readInstances, type Effective, type StoryInstance } from '@/lib/stories/instances';
import { israelDateOf } from '@/lib/reports/last-7-days';
import { errorCode } from '@/lib/errors/swallowed';

// Server-only half of lib/feed/birthday.ts (that one is bundled for the client too):
// the 06:00 public birthday post, behind THE STORIES GATE (birthdayPostAllowed).

/** The post's `until`: the last Israel day it shows, inclusive. A hand-set end keeps its own day. A hand-set number of days
 *  counts from the birthday, the day it is posted, that day included, as the club setting does (`e.until` is the first moment it is over). */
function lastCircleDay(e: Effective, inst: StoryInstance | null, today: string, clubDays: number): string {
  if (inst?.until_at && new Date(inst.until_at) > e.publishAt) return israelDateOf(e.until.toISOString());
  if (inst?.until_at || inst?.display_days) return untilAfter(today, e.displayDays);
  return untilAfter(today, clubDays);
}

/** Today's posts, once each. Never throws — a missed card must not fail the tick. Returns how many were posted. */
export async function publishBirthdayPosts(supabase: SupabaseClient, today: string, now: Date = new Date(), opts: { athleteId?: string } = {}): Promise<number> {
  try {
    // Closed unless the birthday feature AND its public-post switch are on (fails closed).
    const settings = await readStorySettings('birthday', { db: supabase as never });
    if (!birthdayPostAllowed(settings, true, null, null)) return 0;
    const { data: daysRow } = await supabase.from('app_settings').select('value').eq('key', BIRTHDAY_DAYS_KEY).maybeSingle();
    const birthdayDays = readBirthdayDays((daysRow as { value?: string } | null)?.value);
    const { data } = await supabase.from('athletes').select('id, name, birth_date')
      .eq('coach_id', COACH_ID).eq('status', 'active').not('birth_date', 'is', null);
    // A test account (migration 201 — the App Review account) never gets a club-wide birthday post.
    // Test accounts + U21 youth (migration 414): no club birthday post for either.
    const testIds = await clubHiddenIds(supabase, testAccountIds(supabase));
    const born = ((data || []) as Array<{ id: string; name: string | null; birth_date: string }>)
      .filter((a) => a.name && !testIds.has(a.id) && nextBirthday(a.birth_date, today) === today && (!opts.athleteId || a.id === opts.athleteId));
    if (born.length === 0) return 0;
    const gated = await storyGateMany('birthday', born.map((a) => a.id), { db: supabase as never, forPush: false });
    const prefs = new Map<string, unknown>();
    {
      const { data: p, error } = await supabase.from('athletes').select('id, story_prefs').in('id', born.map((a) => a.id));
      if (!error) for (const r of (p || []) as { id: string; story_prefs: unknown }[]) prefs.set(r.id, r.story_prefs);
    }
    const { map } = await readInstances(supabase, 'birthday', [today]).catch(() => ({ map: new Map<string, StoryInstance>() }));
    let n = 0;
    for (const a of born) {
      const inst = map.get(`${a.id}:${today}`) ?? null;
      if (!birthdayPostAllowed(settings, gated.has(a.id), prefs.get(a.id), inst)) continue;
      const e = effectiveFor(settings!, today, inst);
      // Moved later by hand (postponed): its own time, not 06:00.
      if (e.publishAt > now) continue;
      const { data: existing } = await supabase.from('feed_items').select('id')
        .eq('type', 'announcement').eq('payload->>birthdayOf', a.id).eq('payload->>date', today).maybeSingle();
      if (existing) continue;
      const { error } = await supabase.from('feed_items').insert({
        type: 'announcement',
        author_athlete_id: null,
        body: birthdayBody(a.name!, a.id),
        payload: {
          birthdayOf: a.id, honoreeId: a.id, date: today,
          until: lastCircleDay(e, inst, today, birthdayDays),
          // Where it shows (162): only the circle keeps it out of the feed list; only the post keeps it off the circles.
          ...(e.placement === 'circle' ? { circleOnly: true } : e.placement === 'feed' ? { noCircle: true } : {}),
        },
        occurred_at: now.toISOString(),
      });
      if (error) console.warn(`publishBirthdayPosts ${a.id} failed:`, error.message);
      else n++;
    }
    return n;
  } catch (err) {
    console.warn('publishBirthdayPosts failed:', errorCode(err));
    return 0;
  }
}
