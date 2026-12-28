import type { SupabaseClient } from '@supabase/supabase-js';
import { hiddenFromCaller, testAccountIds, visibilityFromIds } from '@/lib/athletes/test-accounts';
import { isSuperUser } from '@/lib/constants';
import { visibleToViewer, type AudienceRow } from '@/lib/feed/audience';
import { onlyMeCardHidden } from '@/lib/feed/only-me';
import { isStaffRow, youthAthleteIds } from '@/lib/youth/world';

/**
 * The feed leaves out every row whose author this viewer may not see (hiddenFromCaller: the U21 closed world, a pending
 * runner, a test account), so a route that is handed an item's id has to ask the same question, or the id alone opens it.
 */
type Viewer = { athleteId?: string | null; isStaff?: boolean; isSuperUser?: boolean };

export async function authorHiddenFrom(db: SupabaseClient, viewer: Viewer, authorId: string | null | undefined): Promise<boolean> {
  if (!authorId || viewer.isStaff || viewer.isSuperUser) return false;
  return hiddenFromCaller(db, viewer, authorId);
}

/**
 * For the routes that take a feed item's id and never read its author. A failed read throws: it is not "allowed".
 * A missing item, or a club post with no author, is not hidden here (the route keeps its own answer).
 */
export async function itemAuthorHiddenFrom(db: SupabaseClient, viewer: Viewer, itemId: string): Promise<boolean> {
  if (viewer.isStaff || viewer.isSuperUser) return false;
  const { data, error } = await db.from('feed_items').select('author_athlete_id').eq('id', itemId).maybeSingle();
  if (error) throw error;
  return authorHiddenFrom(db, viewer, (data as { author_athlete_id?: string | null } | null)?.author_athlete_id);
}

/** The 👍 on a push carries a signed athlete id and no session: is that athlete staff? A failed read throws. */
export async function isStaffAthlete(db: SupabaseClient, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('id, role, extra_roles').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  return !!data && isStaffRow(data as { id: string; role?: string | null; extra_roles?: string[] | null });
}

type PersonRow = { id: string; group_id?: string | null; role?: string | null; extra_roles?: string[] | null; is_super_user?: boolean | null; email?: string | null };
type AuthorRow = { id: string; approved?: boolean | null; role?: string | null; extra_roles?: string[] | null };

/** Ids per roster read, so a large group's list still fits in one request's address. */
const IDS_PER_READ = 100;

/**
 * Of `recipientIds`, those who may open this item: its audience rule (visibleToViewer) and its author rule, asked for each
 * of them as if they were the one reading. A push carries the words and a link, so it may not reach further than the feed
 * does. notifyAthlete asks only about the ACTOR, and a coach may reach everyone: the coach's comment on a youth's post
 * went to every adult they tagged there.
 *
 * The author rule is hiddenFromCaller's, answered from facts read once for the whole list (feedPushAuthorGate.test.ts holds
 * the two to the same answers). Not called per person: that is several reads each, and it takes a failed pending or
 * test-account read for "no", which suits a screen and not a push.
 * Never throws, and fails closed: whoever could not be checked is left out; a deleted item is nobody's.
 */
export async function recipientsWhoMaySee(db: SupabaseClient, itemId: string, recipientIds: string[]): Promise<string[]> {
  if (recipientIds.length === 0) return [];
  try {
    const { data, error } = await db.from('feed_items')
      .select('author_athlete_id, payload, visibility, activity_id').eq('id', itemId).is('deleted_at', null).maybeSingle();
    if (error || !data) return [];
    const item = data as AudienceRow;
    const [hidden, people, cardHidden] = await Promise.all([
      item.author_athlete_id ? authorRuleFor(db, item.author_athlete_id) : null,
      peopleById(db, recipientIds),
      onlyMeCardHidden(db, {}, item), // for anybody but its author and staff
    ]);
    const answers = await Promise.all(recipientIds.map(async (id) => {
      const r = people.get(id);
      if (!r) return false;
      const viewer = { athleteId: id, groupId: r.group_id ?? null, isStaff: isStaffRow(r), isSuperUser: r.is_super_user === true || isSuperUser(r.email) };
      if (!visibleToViewer(item, viewer)) return false;
      if (cardHidden && !viewer.isStaff && !viewer.isSuperUser && id !== item.author_athlete_id) return false;
      return !hidden || viewer.isStaff || viewer.isSuperUser || !(await hidden(id));
    }));
    return recipientIds.filter((_, i) => answers[i]);
  } catch (err) {
    console.error('recipientsWhoMaySee:', (err as Error)?.message);
    return [];
  }
}

/** The recipients' rows. A read that fails leaves its people out, so they are not sent to. */
async function peopleById(db: SupabaseClient, ids: string[]): Promise<Map<string, PersonRow>> {
  const reads: PromiseLike<{ data: unknown; error: unknown }>[] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_READ) {
    reads.push(db.from('athletes').select('id, group_id, role, extra_roles, is_super_user, email').in('id', ids.slice(i, i + IDS_PER_READ)));
  }
  const rows = (await Promise.all(reads)).flatMap((r) => (r.error ? [] : (r.data || []) as PersonRow[]));
  return new Map(rows.map((r) => [r.id, r]));
}

/** hiddenFromCaller(viewer, author) for one author and any non-staff viewer. Throws when a fact it needs cannot be read. */
async function authorRuleFor(db: SupabaseClient, authorId: string): Promise<(viewerId: string) => Promise<boolean>> {
  const [author, testIds, youth] = await Promise.all([
    db.from('athletes').select('id, approved, role, extra_roles').eq('id', authorId).maybeSingle(),
    testAccountIds(db, { orThrow: true }),
    youthAthleteIds(db),
  ]);
  if (author.error) throw author.error;
  const row = author.data as AuthorRow | null;
  const staffAuthor = !!row && isStaffRow(row);
  return async (viewerId) => {
    if (viewerId === authorId) return false;
    if (youth.failed) return true;
    // The closed world: an adult never sees a youth, a youth sees only the staff.
    if (youth.ids.has(viewerId) ? !staffAuthor : youth.ids.has(authorId)) return true;
    if (row?.approved === false) return true;
    // A test account and a real member never see each other; a test account sees those in a demo group.
    if (testIds.has(viewerId) !== testIds.has(authorId)) return true;
    return testIds.has(viewerId) && !(await visibilityFromIds(db, { athleteId: viewerId }, testIds)).sees(authorId);
  };
}
