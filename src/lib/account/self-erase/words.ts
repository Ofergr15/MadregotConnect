import { FORMER_MEMBER } from '@/lib/account/leftovers';
import { ourReason } from '@/lib/account/stop-reason';
import { chunks, type Eraser, type Row } from './steps';

/** A conversation about one report of theirs. The staff's lines in it are about their body too, and go with it. */
const THREADS: ReadonlyArray<{ table: string; children: ReadonlyArray<string>; key: string }> = [
  { table: 'pain_reports', children: ['pain_report_messages', 'pain_report_followups', 'pain_checkins'], key: 'report_id' },
  { table: 'workout_feedback', children: ['workout_feedback_messages'], key: 'feedback_id' },
];

/** Not the chats: lib/account/chat-erase. Rows that are nothing but what they said, how they feel, or what a coach wrote about them. All have `athlete_id`. */
const ROWS: readonly string[] = [
  'academy_trainee_reports', 'academy_workout_feedback', 'athlete_wellness', 'athlete_coach_notes', 'academy_goals', 'academy_online_goals',
  'season_answers', 'survey_responses', 'event_answers', 'athlete_races',
];

/** Rows that stay, without the words in them. `key` = the column that is the person who wrote them. */
const WORDS: ReadonlyArray<[table: string, key: string, patch: Row]> = [
  // `availability` says "injured".
  ['athletes', 'id', { academy_pause_reason: null, availability: 'active', availability_since: null, availability_set_by: null }],
  ['group_change_requests', 'athlete_id', { note: null }],
  ['store_orders', 'athlete_id', { notes: null }],
  ['academy_test_invitations', 'athlete_id', { requested_note: null }],
  ['story_instances', 'athlete_id', { custom_text: null }],
  ['academy_candidates', 'athlete_id', { goal: null, archived_reason: null }],
  ['content_reports', 'reporter_athlete_id', { note: null }],
  // What staff wrote about them.
  ['academy_coach_decisions', 'athlete_id', { reason: null, evidence: {} }],
  ['athlete_group_moves', 'athlete_id', { reason: null }],
  ['pack_attendance', 'athlete_id', { watch_note: null }],
  ['academy_tests', 'athlete_id', { notes: null }],
  ['academy_coach_history', 'athlete_id', { reason: null }],
];

/** The report list's own line about a request to delete an account (the website, lib/account/request-line). Staff work from it. */
const REQUEST_LINE = 'בקשה למחיקת חשבון';

/** What they reported. The line about the deletion request itself stays as it is; where it still holds a name (`… — name`), only that goes. */
async function eraseReports(e: Eraser): Promise<void> {
  // The picture is kept on the row itself.
  const patch: Row = { message: '', image_url: null, context: null, group_name: null, admin_notes: null, triage_note: null };
  const marked = await e.has('feedback', 'context');
  if (marked === null) return;
  const all = marked ? await e.rows<{ id: string; message: string | null; context: { kind?: unknown } | null }>('feedback', 'athlete_id', 'id, message, context') : [];
  if (!all) return;
  const lines = all.filter((r) => r.context?.kind === 'delete-account' && r.message?.startsWith(REQUEST_LINE));
  await e.write('feedback', patch, (q) => (lines.length ? q.eq('athlete_id', e.id).not('id', 'in', `(${lines.map((r) => r.id).join(',')})`) : q.eq('athlete_id', e.id)));
  for (const r of lines) if (r.message!.startsWith(`${REQUEST_LINE} — `)) await e.write('feedback', { message: REQUEST_LINE }, (q) => q.eq('id', r.id).eq('athlete_id', e.id));
}

/** Why they asked to be deleted, in their words. Our own marks on that list stay: a second try reads them. Only their words beside a mark go. */
async function eraseWhy(e: Eraser): Promise<void> {
  const asked = await e.rows<{ id: string; reason: string | null }>('account_deletion_requests', 'athlete_id', 'id, reason');
  const said = (asked ?? []).filter((r) => r.reason && !ourReason(r.reason)).map((r) => r.id);
  for (const part of chunks(said)) await e.write('account_deletion_requests', { reason: null }, (q) => q.in('id', part).eq('athlete_id', e.id));
  for (const r of asked ?? []) {
    const ours = ourReason(r.reason);
    if (ours && ours !== r.reason) await e.write('account_deletion_requests', { reason: ours }, (q) => q.eq('id', r.id).eq('athlete_id', e.id));
  }
}

/** The staff's sentence after each call, on the steps of their academy card. */
async function eraseCallNotes(e: Eraser): Promise<void> {
  const cards = await e.rows('academy_candidates', 'athlete_id');
  for (const part of chunks((cards ?? []).map((r) => r.id))) await e.write('academy_candidate_events', { note: null }, (q) => q.in('candidate_id', part));
}

/** Why a test of theirs does not count. An empty reason means that it counts, so there a neutral text takes its place; a test that counts stays as it is. */
async function eraseExcluded(e: Eraser): Promise<void> {
  await e.write('academy_tests', { excluded_reason: FORMER_MEMBER }, (q) => q.eq('athlete_id', e.id).not('excluded_reason', 'is', null).neq('excluded_reason', ''));
}

/** 2. Pain, health and everything they wrote. */
export async function eraseWords(e: Eraser): Promise<void> {
  for (const { table, children, key } of THREADS) {
    const found = await e.rows(table, 'athlete_id');
    if (!found?.length) continue;
    let ok = true;
    for (const child of children) {
      for (const part of chunks(found.map((r) => r.id))) ok = (await e.run(child, () => e.db.from(child).delete().in(key, part))) && ok;
    }
    // A line that stayed is found again only by the report it belongs to, so that stays with it.
    if (ok) await e.drop(table);
  }
  for (const table of ROWS) await e.drop(table);
  for (const [table, key, patch] of WORDS) await e.blank(table, key, patch);
  await eraseReports(e);
  await eraseWhy(e);
  await eraseCallNotes(e);
  await eraseExcluded(e);
  // `anonymise_athlete` only hides their posts. First out of the feed, so nobody sees an empty one.
  const hidden = await e.run('feed_items', () => e.db.from('feed_items').update({ deleted_at: new Date().toISOString() }).eq('author_athlete_id', e.id).is('deleted_at', null));
  if (hidden) await e.blank('feed_items', 'author_athlete_id', { body: null, media: null, payload: null });
}
