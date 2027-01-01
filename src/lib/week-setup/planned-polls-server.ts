import type { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';
import { SurveyExists, createAndSendSurvey, dayBeforePushSoon, scheduleSurveyReminders, surveyAudienceIds } from '@/lib/surveys';
import { planReminders } from '@/lib/survey-reminders';
import { pinUntil } from '@/lib/publish/pin';
import { ASK_AHEAD_MS, askTimed, asksAhead } from '@/lib/notifications/send-approval';
import { SURVEY_PROMPT_BODY } from '@/lib/notifications/copy';
import { pinPost, publishClubPost } from '@/lib/publish/server';
import { PLANNED_POLLS_KEY, POLL_MAY_BE_OUT, duePolls, upsertPoll, type PlannedPoll, type PlannedPollStore } from './planned-polls';
import { changeSetting } from '@/lib/app-setting';
import { logWeek, readSetting } from './server';
import { errorCode, swallowAs } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

export const loadPlannedPolls = (supabase: Db) => readSetting<PlannedPollStore>(supabase, PLANNED_POLLS_KEY, {});
/** Every week's polls are one row: a change is made on what stands, so a poll somebody else wrote meanwhile stays. */
export const changePlannedPolls = (supabase: Db, change: (store: PlannedPollStore) => PlannedPollStore) =>
  changeSetting<PlannedPollStore>(supabase, PLANNED_POLLS_KEY, {}, change);

/**
 * Publish one poll — the screen's "now" and the tick's due ones — exactly as the publish
 * screen does (api/admin/surveys): createAndSendSurvey, riding inside the day-before push when
 * that is soon and the poll is the club's (dayBeforePushSoon), and a feed card when asked.
 * `id`: the poll's own, so the same request twice throws SurveyExists and sends nothing.
 */
export async function publishPoll(supabase: Db, week: string, p: PlannedPoll, id?: string): Promise<string> {
  const joinAt = p.push !== false && p.audienceType === 'all' ? await dayBeforePushSoon(supabase).catch(() => null) : null;
  const { survey } = await createAndSendSurvey({
    ...(id ? { id } : {}),
    questionHe: p.question.trim(),
    optionsHe: p.options.map((o) => o.trim()).filter(Boolean),
    audienceType: p.audienceType,
    audienceId: p.audienceType === 'group' ? p.audienceId : null,
    createdBy: p.email || null,
    closesAt: p.closesAt,
    push: p.push !== false,
    multi: p.multi,
    anonymous: p.anonymous,
    joinAt,
  });
  // The poll is out: nothing below may say that it is not.
  if (p.reminders) {
    const { picked, custom, who, text } = p.reminders;
    await scheduleSurveyReminders(supabase, { id: survey.id, question_he: p.question.trim(), audience_type: p.audienceType, audience_id: p.audienceType === 'group' ? p.audienceId : null },
      planReminders(p.closesAt, picked, custom), p.email || null, { who, text }).catch(swallowAs('week-setup.planned-poll.reminders', 0));
  }
  const card = p.feed ? await publishClubPost(supabase, { body: p.question.trim(), payload: { surveyId: survey.id } }).catch(swallowAs('week-setup.planned-poll.feed', null)) : null;
  const pin = card && p.pinned ? pinUntil('close', new Date(), { closesAt: p.closesAt }) : null;
  if (card && pin) await pinPost(supabase, card, pin).catch(swallowAs('week-setup.planned-poll.pin', undefined));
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
  // Item 142: with the owner's approval on, asked an hour ahead; one that waits stays planned, one that was not approved is not published.
  const hourAhead = duePolls(store, new Date(now.getTime() + ASK_AHEAD_MS).toISOString());
  const gated = !!hourAhead.length && await asksAhead();
  const soon = gated ? hourAhead : duePolls(store, now.toISOString());
  const said = new Map<string, Awaited<ReturnType<typeof askTimed>>>();
  if (soon.length) {
    for (const { poll } of soon) said.set(poll.id, await askTimed(supabase, {
      group: `poll:${poll.id}`, kind: 'survey', dueAt: Date.parse(poll.sendAt), rule: [poll.audienceType ?? 'all', poll.audienceId ?? null, poll.options, !!poll.anonymous],
      texts: [{ title: poll.question, body: SURVEY_PROMPT_BODY.he, ids: gated ? await surveyAudienceIds(supabase, poll.audienceType || 'all', poll.audienceId, { orThrow: true }) : [] }],
    }, now.getTime()));
  }
  const asked = new Map(soon.filter(({ poll }) => said.get(poll.id) !== 'wait').map(({ poll }) => [poll.id, JSON.stringify(poll)]));
  if (!asked.size) return 0;
  let due: ReturnType<typeof duePolls> = [];
  // Marked BEFORE sending: a tick that dies halfway must not send it again five minutes later.
  await changePlannedPolls(supabase, (store) => {
    // By the list as it is now. One that was changed since it was asked about waits for the next run, which asks about it as it is.
    due = duePolls(store, new Date(now.getTime() + (gated ? ASK_AHEAD_MS : 0)).toISOString()).filter(({ poll }) => asked.get(poll.id) === JSON.stringify(poll));
    return due.reduce((next, { week, poll }) => upsertPoll(next, week, { ...poll, publishedAt: now.toISOString() }, israelToday()), store);
  });
  const ended: typeof due = [];
  let sent = 0;
  for (const { week, poll } of due) {
    try {
      // Under its own id: a "send now" that went out and could not be written on the list is not sent again here.
      const say = said.get(poll.id);
      if (say === 'drop') throw new Error('not approved, not sent');
      const surveyId = typeof say === 'function' ? await say(() => publishPoll(supabase, week, poll, poll.id), () => null) : await publishPoll(supabase, week, poll, poll.id);
      if (!surveyId) throw new Error('not approved, not sent');
      ended.push({ week, poll: { ...poll, publishedAt: now.toISOString(), surveyId } });
      sent++;
    } catch (err) {
      if (err instanceof SurveyExists && (await pollWentOut(supabase, poll).catch(() => 'unknown')) !== 'unknown') {
        ended.push({ week, poll: { ...poll, publishedAt: now.toISOString(), surveyId: poll.id } });
        continue;
      }
      console.error('[week-setup] planned poll failed', poll.id, errorCode(err));
      ended.push({ week, poll: { ...poll, publishedAt: now.toISOString(), error: err instanceof SurveyExists ? POLL_MAY_BE_OUT : String((err as Error)?.message || err).slice(0, 140) } });
    }
  }
  // The sends took their time: written on the list as it is now, not as it was before them.
  await changePlannedPolls(supabase, (store) => ended.reduce((next, { week, poll }) => upsertPoll(next, week, poll, israelToday()), store));
  return sent;
}
