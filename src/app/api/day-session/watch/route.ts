import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse, after } from 'next/server';
import { authError, requireSession } from '@/lib/auth-session';
import { mayEditDaySession } from '@/lib/day-session/model';
import { readDaySession } from '@/lib/day-session/server';
import { RunnersNotRead, startDaySessionSend, watchStatus } from '@/lib/day-session/watch';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { isCalendarDate } from '@/lib/calendar-date';
import { NOTHING_LEFT_TO_SEND } from '@/lib/plans/pack-copies';
import { firstOpenDay } from '@/lib/watch/local-day';
import { PacksNotRead } from '@/lib/plans/pack-key';
import { apiError } from '@/lib/api-error';

export const dynamic = 'force-dynamic';
// The delivery runs on after the answer: each watch is a few serial Garmin calls, three at a time.
export const maxDuration = 300;

/** One send queues at most this many runners. */
const MOST_PER_SEND = 300;
// How long the answer waits to know what became of the runners' message: another send of the same day may hold them.
const ASKED_WITHIN_MS = 8_000;


// "לשלוח לשעונים" for a one-day session (mockup watch-send-v3, lib/day-session/watch.ts).
//
// GET  ?date=YYYY-MM-DD        -> { sentAt, runners, counts, noWatch, oldCopies }  the tracking screen
// POST { date, athleteIds }    -> { queued, skipped, keptOwn? }         start a send
//
// `oldCopies`: [{ athleteId, name }], whose watch may still hold an earlier version of the session. Always there, empty
// when nobody; an answer without it is an older server's, which does not know.
// A runner's `unconfirmed: true`: the day passed and the iPhone never confirmed. `state` stays 'waiting'; absent otherwise.
// `keptOwn`: of the queued, whose day their own coach filled. Their watch keeps it and they get nothing;
// null = could not be checked, absent = nobody.
// `otherSession`: how many of the picked have the date's second session (`day_session_second`), so this one was not sent to them. Absent: nobody.
//
// Switch `send_approval_gate`: GET has `messageApproval` ('needed' | 'unread', not there = off), as GET /api/day-session. The POST, to more than
// one runner, answers `messageWaits: true` = their message goes out only after an approval, or `messageLost: true` = it could not be put to
// the owner and is not sent. Neither = nothing waits: the switch is off, it went before, or "tell everybody" is off for this session.
//
// 400 { reason: 'too-many', most } from the POST: more than 300 runners, and nothing was sent to anybody.
// 503 { error, code: 'unavailable' } from the POST: the packs or the runners could not be read and nothing was sent.
// The POST queues every runner it can write to and answers at once; the delivery itself runs
// in the background and the tracking screen polls GET. Staff send to watches from the planner
// the same way, so the gate is the form's.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!mayEditDaySession(auth.user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const date = new URL(request.url).searchParams.get('date') || '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  try {
    const [status, approval] = await Promise.all([watchStatus(date), messageApproval(false)]);
    return NextResponse.json({ ...status, ...approval });
  } catch (err) {
    console.error('[day-session/watch] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read' }, { status: 500 });
  }
}

async function askedInTime<T>(asked: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => { timer = setTimeout(() => { console.warn('[day-session/watch] answered before the message was put to the owner'); done(undefined); }, ASKED_WITHIN_MS); });
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!mayEditDaySession(auth.user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (auth.user.viewingAsBy) return NextResponse.json({ error: 'Not while viewing as somebody' }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { date?: unknown; athleteIds?: unknown } | null;
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  const ids = Array.isArray(body?.athleteIds)
    ? [...new Set(body.athleteIds.filter((x): x is string => typeof x === 'string' && x.length <= 64))]
    : [];
  if (!ids.length) return NextResponse.json({ error: 'nobody picked' }, { status: 400 });
  // Refused whole, not cut: `skipped` is read as "no watch", so the rest would be named with a wrong reason.
  if (ids.length > MOST_PER_SEND) {
    return apiError(400, `האימון לא נשלח לאף אחד: אפשר לשלוח לעד ${MOST_PER_SEND} רצים בכל פעם, וסומנו ${ids.length}.`, undefined, { reason: 'too-many', most: MOST_PER_SEND });
  }
  if (date < firstOpenDay()) return NextResponse.json(NOTHING_LEFT_TO_SEND, { status: 409 });
  try {
    const { setup, session } = await readDaySession(date);
    if (!setup) return NextResponse.json({ error: 'not_set_up' }, { status: 503 });
    if (!session || !session.steps.length) return NextResponse.json({ error: 'no session for that date' }, { status: 404 });
    const { queued, skipped, keptOwn, otherSession, asked, work } = await startDaySessionSend(session, ids, auth.user.athleteId);
    after(work.catch((err) => console.error('[day-session/watch] delivery failed:', errorCode(err))));
    const said = asked && await askedInTime(asked);
    return NextResponse.json({ queued, skipped, ...(said?.waits ? { messageWaits: true } : said?.lost ? { messageLost: true } : {}), ...(keptOwn === undefined ? {} : { keptOwn }), ...(otherSession ? { otherSession } : {}) });
  } catch (err) {
    console.error('[day-session/watch] failed:', errorCode(err));
    // Read before the queue, so nothing went out. 503 is "not now" to the app; a 500 is "nobody knows if it was sent".
    if (err instanceof PacksNotRead) return apiError(503, 'האימון לא נשלח לאף אחד: לא הצלחנו לקרוא את הדבוקות. אפשר לנסות שוב.');
    if (err instanceof RunnersNotRead) return apiError(503, 'האימון לא נשלח לאף אחד: לא הצלחנו לקרוא את רשימת הרצים. אפשר לנסות שוב.');
    return NextResponse.json({ error: 'Failed to send' }, { status: 500 });
  }
}
