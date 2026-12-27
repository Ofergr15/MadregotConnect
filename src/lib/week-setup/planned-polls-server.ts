import type { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';
import { SurveyExists, createAndSendSurvey, dayBeforePushSoon } from '@/lib/surveys';
import { publishClubPost } from '@/lib/publish/server';
import { PLANNED_POLLS_KEY, POLL_MAY_BE_OUT, duePolls, upsertPoll, type PlannedPoll, type PlannedPollStore } from './planned-polls';
import { logWeek, readSetting, writeSetting } from './server';
import { swallowAs } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

export const loadPlannedPolls = (supabase: Db) => readSetting<PlannedPollStore>(supabase, PLANNED_POLLS_KEY, {});
export const savePlannedPolls = (supabase: Db, store: PlannedPollStore) => writeSetting(supabase, PLANNED_POLLS_KEY, store);

/**
 * Publish one poll — the screen's "now" and the tick's due ones — exactly as the publish
 * screen does (api/admin/surveys): createAndSendSurvey, riding inside the day-before push when
 * that is soon and the poll is the club's (dayBeforePushSoon), and a feed card when asked.
 * `id`: the poll's own, so the same request twice throws SurveyExists and sends nothing.
 */
export async function publishPoll(supabase: Db, week: string, p: PlannedPoll, id?: string): Promise<string> {
  const joinAt = p.audienceType === 'all' ? await dayBeforePushSoon(supabase).catch(() => null) : null;
  const { survey } = await createAndSendSurvey({
    ...(id ? { id } : {}),
    questionHe: p.question.trim(),
    optionsHe: p.options.map((o) => o.trim()).filter(Boolean),
    audienceType: p.audienceType,
    audienceId: p.audienceType === 'group' ? p.audienceId : null,
    createdBy: p.email || null,
    closesAt: p.closesAt,
    push: true,
    multi: p.multi,
    anonymous: p.anonymous,
    joinAt,
  });
  if (p.feed) await publishClubPost(supabase, { body: p.question.trim(), payload: { surveyId: survey.id } }).catch(swallowAs('week-setup.planned-poll.feed', null));
  await logWeek(supabase, week, { athleteId: p.byId, name: p.by }, 'polls', 'poll_created', p.question.slice(0, 60));
  return survey.id;
}

type SurveyRow = { question_he: string; options_he: string[]; audience_type: string; audience_id: string | null; closes_at?: string | null; multi_answer?: boolean | null; anonymous?: boolean | null };
const instant = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null);

/**
 * The poll that has this poll's id already. 'same' and 'other' went out: 'other' with other words or settings (names shown,
 * and not hidden as asked now), so it is not the one asked for. 'unknown': still being sent, cut in the middle, or not read.
 */
export async function pollWentOut(supabase: Db, p: PlannedPoll): Promise<'same' | 'other' | 'unknown'> {
  const id = p.id;
  const { data: survey } = await supabase.from('surveys').select('*').eq('id', id).maybeSingle();
  if (!survey) return 'unknown';
  const { data } = await supabase.from('scheduled_notifications').select('status, next_run_at').eq('kind', 'survey').eq('survey_id', id).limit(1);
  const row = ((data || []) as Array<{ status: string; next_run_at: string | null }>)[0];
  // 'scheduled' with a time goes by itself (it rides in the day-before push, or was left for the scanner); without one it is
  // being sent right now, or its send broke off.
  if (!row || (row.status === 'scheduled' && !row.next_run_at)) return 'unknown';
  const s = survey as unknown as SurveyRow;
  const same = s.question_he === p.question.trim() && JSON.stringify(s.options_he) === JSON.stringify(p.options)
    && s.audience_type === p.audienceType && (s.audience_id ?? null) === p.audienceId
    && instant(s.closes_at) === instant(p.closesAt) && !!s.multi_answer === p.multi && !!s.anonymous === p.anonymous;
  return same ? 'same' : 'other';
}

/** The cron tick's stage: every planned poll whose moment came, out; each marked so it goes once. */
export async function sendDuePolls(supabase: Db, now: Date = new Date()): Promise<number> {
  const store = await loadPlannedPolls(supabase);
  const due = duePolls(store, now.toISOString());
  if (!due.length) return 0;
  let next = store;
  // Marked BEFORE sending: a tick that dies halfway must not send it again five minutes later.
  for (const { week, poll } of due) next = upsertPoll(next, week, { ...poll, publishedAt: now.toISOString() }, israelToday());
  await savePlannedPolls(supabase, next);
  let sent = 0;
  for (const { week, poll } of due) {
    try {
      // Under its own id: a "send now" that went out and could not be written on the list is not sent again here.
      const surveyId = await publishPoll(supabase, week, poll, poll.id);
      next = upsertPoll(next, week, { ...poll, publishedAt: now.toISOString(), surveyId }, israelToday());
      sent++;
    } catch (err) {
      if (err instanceof SurveyExists && (await pollWentOut(supabase, poll).catch(() => 'unknown')) !== 'unknown') {
        next = upsertPoll(next, week, { ...poll, publishedAt: now.toISOString(), surveyId: poll.id }, israelToday());
        continue;
      }
      console.error('[week-setup] planned poll failed', poll.id, err);
      next = upsertPoll(next, week, { ...poll, publishedAt: now.toISOString(), error: err instanceof SurveyExists ? POLL_MAY_BE_OUT : String((err as Error)?.message || err).slice(0, 140) }, israelToday());
    }
  }
  await savePlannedPolls(supabase, next);
  return sent;
}
