import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { canEdit } from '@/lib/week-setup/model';
import { loadOwners, whoOf } from '@/lib/week-setup/server';
import { readPollReminders, removePoll, upsertPoll, validPoll, type PlannedPoll } from '@/lib/week-setup/planned-polls';
import { ChangedMeanwhile } from '@/lib/app-setting';
import { changePlannedPolls, loadPlannedPolls, pollWentOut, publishPoll } from '@/lib/week-setup/planned-polls-server';
import { SurveyExists } from '@/lib/surveys';
import { errorCode } from '@/lib/errors/swallowed';
import { isCalendarDate } from '@/lib/calendar-date';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;
/** An id that can be a new poll's own (the surveys table takes nothing else). */
const NEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLL_UNSURE = { code: 'poll_unsure', error: 'לא ידוע אם הסקר הזה כבר נשלח, ולכן לא נשלח עכשיו כלום. כדאי לבדוק לפני ששולחים שוב.' } as const;
const ALREADY_SENT = { error: 'already sent', code: 'poll_already_sent', message: 'הסקר הזה כבר נשלח, ולכן השינויים לא נשמרו.' } as const;
/** The same poll come again, not an edit of one that went: every word and setting but its time to go. */
const whatOf = (p: PlannedPoll) => JSON.stringify([p.question, p.options, p.closesAt, p.multi, p.anonymous, p.audienceType, p.audienceId, p.feed, p.push !== false, !!p.pinned, p.reminders ?? null]);
const samePoll = (a: PlannedPoll, b: PlannedPoll) => whatOf(a) === whatOf(b);

/** The polls' owner who may also publish (a poll goes out to members as the club). */
async function gate(request: Request): Promise<{ denied: Response } | { caller: VerifiedCaller }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied } as const;
  const roles = caller.roles ?? [caller.role];
  const owners = await loadOwners(createServerClient()).catch(() => null);
  if (!owners) return { denied: NextResponse.json({ error: 'Failed to load' }, { status: 500 }) } as const;
  if (!canEdit('polls', owners, { admin: caller.isSuperUser || roles.includes('admin'), coach: caller.isStaff }) || !(caller.isSuperUser || caller.canApprove)) {
    return { denied: NextResponse.json({ error: 'Not yours to publish' }, { status: 403 }) } as const;
  }
  return { caller } as const;
}

// POST /api/week-setup/polls { week, poll, now? } — a poll written on the Saturday screen: kept to
// go out at poll.sendAt (the tick sends it, lib/week-setup/planned-polls), or out now with `now`.
// From the app also: push (false = none when it goes up), pinned (first on the feed until it closes), reminders { picked, custom, who, text }.
// An existing id changes a poll that hasn't gone yet. A new one is the new poll's own: the same request again (a double tap,
// an answer that got lost) answers with the first one's poll and sends nothing; not known if it went = 409 `poll_unsure`.
export async function POST(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const body = await request.json().catch(() => null);
  const week = typeof body?.week === 'string' && isCalendarDate(body.week) ? body.week : null;
  const x = (body?.poll ?? {}) as Partial<PlannedPoll>;
  if (!week) return NextResponse.json({ error: 'week is required' }, { status: 400 });
  const now = new Date().toISOString();
  const sendAt = body?.now ? now : x.sendAt;
  const bad = validPoll({ ...x, sendAt }, now);
  if (bad) return NextResponse.json({ error: `bad ${bad}` }, { status: 400 });
  if (!body?.now && Date.parse(sendAt!) < Date.now() - 60_000) return NextResponse.json({ error: 'sendAt is in the past' }, { status: 400 });
  const reminders = readPollReminders(x.reminders);
  if (reminders === 'text') return NextResponse.json({ error: 'bad reminders', code: 'reminder_text_required' }, { status: 400 });
  const supabase = createServerClient();
  // Before anything goes out: a list that was not read must not be written back without the other polls.
  const store = await loadPlannedPolls(supabase).catch(() => null);
  if (!store) return NextResponse.json({ error: 'Failed to save the poll' }, { status: 500 });
  const asked = typeof x.id === 'string' && UUID.test(x.id) ? x.id.toLowerCase() : null;
  const existing = asked ? (store[week] || []).find((p) => p.id === asked) : undefined;
  const who = await whoOf(supabase, g.caller.athleteId);
  // The app's own three. The Saturday screen doesn't know them: what it doesn't name stays as it was.
  const push = 'push' in x ? x.push !== false : existing?.push !== false;
  const pinned = 'pinned' in x ? x.pinned === true : existing?.pinned === true;
  const extra = 'reminders' in x ? reminders : existing?.reminders;
  const audience = x.audienceType === 'group' && typeof x.audienceId === 'string' && UUID.test(x.audienceId) ? 'group' as const : x.audienceType === 'academy' ? 'academy' as const : 'all' as const;
  const poll: PlannedPoll = {
    id: existing?.id ?? (asked && NEW_ID.test(asked) ? asked : randomUUID()),
    question: x.question!.trim().slice(0, 300),
    options: (x.options || []).map((o) => String(o).trim().slice(0, 80)).filter(Boolean).slice(0, 8),
    closesAt: x.closesAt && Number.isFinite(Date.parse(x.closesAt)) ? new Date(x.closesAt).toISOString() : null,
    multi: x.multi === true,
    anonymous: x.anonymous === true,
    audienceType: audience,
    audienceId: audience === 'group' ? x.audienceId! : null,
    sendAt: new Date(sendAt!).toISOString(),
    ...(typeof x.rides === 'string' && /^dayBefore:\d$/.test(x.rides) ? { rides: x.rides } : {}),
    feed: x.feed !== false,
    ...(push ? {} : { push: false as const }),
    ...(pinned ? { pinned: true as const } : {}),
    ...(extra ? { reminders: extra } : {}),
    by: who.name,
    byId: g.caller.athleteId,
    email: emailOf(g.caller),
    createdAt: existing?.createdAt ?? now,
  };
  if (existing?.publishedAt) {
    // Marked by the timed job with no poll written: it is being sent now, or its send failed.
    if (!existing.surveyId) return NextResponse.json(POLL_UNSURE, { status: 409 });
    return samePoll(existing, poll) ? NextResponse.json({ ok: true, surveyId: existing.surveyId })
      : NextResponse.json(ALREADY_SENT, { status: 409 });
  }
  try {
    if (body?.now) {
      // Out now — and kept on the week's list, as sent, so the screen shows it went.
      const out = await publishPoll(supabase, week, poll, poll.id).catch(async (err: unknown) => {
        if (!(err instanceof SurveyExists)) throw err;
        return { went: await pollWentOut(supabase, poll) };
      });
      if (typeof out !== 'string' && out.went !== 'same') return NextResponse.json(out.went === 'other' ? ALREADY_SENT : POLL_UNSURE, { status: 409 });
      const surveyId = poll.id;
      await changePlannedPolls(supabase, (s) => upsertPoll(s, week, { ...poll, publishedAt: now, surveyId }, israelToday()));
      return NextResponse.json({ ok: true, surveyId });
    }
    await changePlannedPolls(supabase, (s) => {
      // It went, or is on its way, since the read above: an edit must not make it wait again.
      if ((s[week] || []).find((p) => p.id === poll.id)?.publishedAt) throw new ChangedMeanwhile();
      return upsertPoll(s, week, poll, israelToday());
    });
    return NextResponse.json({ ok: true, id: poll.id });
  } catch (err) {
    if (err instanceof ChangedMeanwhile) return NextResponse.json(POLL_UNSURE, { status: 409 });
    console.error('[week-setup/polls] failed', errorCode(err));
    return NextResponse.json({ error: 'Failed to save the poll' }, { status: 500 });
  }
}

// DELETE /api/week-setup/polls { week, id } — take back a poll that hasn't gone yet.
export async function DELETE(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const body = await request.json().catch(() => null);
  const week = typeof body?.week === 'string' && isCalendarDate(body.week) ? body.week : null;
  const id = typeof body?.id === 'string' && UUID.test(body.id) ? body.id : null;
  if (!week || !id) return NextResponse.json({ error: 'week and id are required' }, { status: 400 });
  const supabase = createServerClient();
  const store = await loadPlannedPolls(supabase).catch(() => null);
  if (!store) return NextResponse.json({ error: 'Failed to save the poll' }, { status: 500 });
  if ((store[week] || []).find((p) => p.id === id)?.publishedAt) return NextResponse.json({ error: 'already sent' }, { status: 409 });
  try {
    await changePlannedPolls(supabase, (s) => {
      if ((s[week] || []).find((p) => p.id === id)?.publishedAt) throw new ChangedMeanwhile();
      return removePoll(s, week, id, israelToday());
    });
  } catch (err) {
    if (err instanceof ChangedMeanwhile) return NextResponse.json({ error: 'already sent' }, { status: 409 });
    console.error('[week-setup/polls] failed', errorCode(err));
    return NextResponse.json({ error: 'Failed to save the poll' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

const emailOf = (c: VerifiedCaller) => c.email || '';
