import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { addDaysToDateStr } from '@/lib/utils';
import { CLUB_WEEK_KIND, clubWeekBody, toClubWeek } from './model';
import { clubWeek } from './server';

/**
 * The club's weekly post goes up on Saturday just after 12:00 (cron/tick), so Saturday afternoon's runs and Friday's late
 * ones are not in it. On Sunday morning the same post is written once more with the whole week (question 68), behind
 * `club_week_post_sunday`, off by default. Nobody is told: the row is changed where it stands, with its time and its likes.
 */
export const SUNDAY_POST_HOURS = [8, 12] as const;

export type PostRefresh = 'off' | 'none' | 'kept' | 'same' | 'updated';

/**
 * `weekEnd`: the Saturday that ended the week. 'none' = no post stands for it (none was written, or it was taken down): none
 * is written now. 'kept' = somebody changed its words by hand. Throws when it could not be read or written: the next run tries again.
 */
export async function refreshClubPost(db: SupabaseClient, weekEnd: string): Promise<PostRefresh> {
  const { rows, failed } = await readClubEnablementRows(['club_week_post_sunday'], db as never);
  if (failed || !resolveClubScope('club_week_post_sunday', rows ?? [])) return 'off';
  const { data, error } = await db.from('feed_items').select('id, body, payload')
    .eq('payload->>kind', CLUB_WEEK_KIND).eq('payload->>weekEnd', weekEnd).is('deleted_at', null).limit(1);
  if (error) throw error;
  const post = (data ?? [])[0] as { id: string; body: string | null; payload: Record<string, unknown> } | undefined;
  const was = toClubWeek(post?.payload);
  if (!post || !was) return 'none';
  if (post.body !== clubWeekBody(was)) return 'kept';
  const now = await clubWeek(db, { weekStart: addDaysToDateStr(weekEnd, -6), weekEnd });
  // Fewer than two runners is no club week: something was not there to read.
  if (now.runners < 2) return 'same';
  const body = clubWeekBody(now);
  if (body === post.body) return 'same';
  const { error: writeError } = await db.from('feed_items').update({ body, payload: { ...post.payload, ...now } })
    .eq('id', post.id).eq('body', post.body).is('deleted_at', null);
  if (writeError) throw writeError;
  return 'updated';
}
