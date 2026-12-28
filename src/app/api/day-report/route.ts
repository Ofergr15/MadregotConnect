import { NextResponse } from 'next/server';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { readJsonObject } from '@/lib/api/parse-body';
import { authError, requireAthlete, type SessionUser } from '@/lib/auth-session';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { DAY_REPORT_BACK, DAY_REPORT_FEATURE, DID_NOT_RUN } from '@/lib/feedback/day-report';
import { ledgerId } from '@/lib/feedback/pain-alert-ledger';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;
// One row per person and day.
const dayReportId = (athleteId: string, date: string) => ledgerId(`day-report:${athleteId}:${date}`);
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const refuse = (status: number, code: string) => NextResponse.json({ error: code, code }, { status, headers: NO_STORE });

/**
 * "I did not run today" (lib/feedback/day-report): the caller's own day, today by Israel's clock, and nobody is notified. Switch `day_report` off: 404.
 *
 * GET    -> { date, notRun, ran }: does the report stand, and is there a run of today (then the report is no longer so: take it back).
 * POST   { date } -> the same. Twice is one report; after it was taken back it stands again. 409 `day_closed`: `date` is not today any more.
 *        409 `ran`: a run of today is here.
 * DELETE ?date= -> the same. The staff see that it was taken back. With no report nothing is written.
 * No reason is taken: a `reason` in the body is 400 `no_reason`, so that nobody thinks it was kept. Not read or not written: 503.
 */
async function own(request: Request): Promise<{ denied: Response } | { denied: null; db: Db; me: string }> {
  const auth = await requireAthlete(request);
  if (!auth.ok) return { denied: authError(auth) };
  const user: SessionUser & { athleteId: string } = auth.user;
  if (user.viewingAsBy) return { denied: refuse(403, 'view_as_read_only') };
  const db = createServerClient();
  if (!(await isFeatureEnabled(DAY_REPORT_FEATURE, user.athleteId, db))) return { denied: refuse(404, 'not_enabled') };
  return { denied: null, db, me: user.athleteId };
}

async function state(db: Db, me: string, date: string) {
  const [report, runs] = await Promise.all([
    db.from('workout_feedback').select('comment, withdrawn_at').eq('id', dayReportId(me, date)).eq('athlete_id', me).maybeSingle(),
    // start_time is the runner's own clock in a UTC-shaped column.
    db.from('athlete_activities').select('id').eq('athlete_id', me).gte('start_time', `${date}T00:00:00Z`).lt('start_time', `${addDaysToDateStr(date, 1)}T00:00:00Z`).or(RUNS_ONLY_OR).limit(1),
  ]);
  if (report.error || runs.error) throw report.error ?? runs.error;
  const row = report.data as { comment: string | null; withdrawn_at: string | null } | null;
  return { date, notRun: !!row && !row.withdrawn_at, ran: !!runs.data?.length, stored: !!row };
}
const said = ({ date, notRun, ran }: Awaited<ReturnType<typeof state>>) => NextResponse.json({ date, notRun, ran }, { headers: NO_STORE });

export async function GET(request: Request) {
  const who = await own(request);
  if (who.denied) return who.denied;
  try { return said(await state(who.db, who.me, israelToday())); } catch (err) {
    console.error('[day-report] not read:', errorCode(err));
    return refuse(503, 'not_read');
  }
}

export async function POST(request: Request) {
  const who = await own(request);
  if (who.denied) return who.denied;
  const body = await readJsonObject(request) as { date?: unknown; reason?: unknown };
  if (body.reason != null) return refuse(400, 'no_reason');
  const today = israelToday(), { db, me } = who;
  if (typeof body.date !== 'string') return refuse(400, 'bad_date');
  if (body.date !== today) return refuse(409, 'day_closed');
  try {
    const now = await state(db, me, today);
    if (now.ran) return refuse(409, 'ran');
    if (now.notRun) return said(now);
    const id = dayReportId(me, today);
    const again = () => db.from('workout_feedback').update({ comment: DID_NOT_RUN, withdrawn_at: null, edited_at: new Date().toISOString() }).eq('id', id).eq('athlete_id', me);
    const { error } = now.stored ? await again() : await db.from('workout_feedback').insert({ id, athlete_id: me, comment: DID_NOT_RUN });
    if (error && error.code !== '23505') throw error; // 23505: the same press, twice at once
    return said({ ...now, notRun: true });
  } catch (err) {
    console.error('[day-report] not saved:', errorCode(err));
    return refuse(503, 'not_saved');
  }
}

export async function DELETE(request: Request) {
  const who = await own(request);
  if (who.denied) return who.denied;
  const today = israelToday(), date = new URL(request.url).searchParams.get('date'), { db, me } = who;
  if (!date) return refuse(400, 'bad_date');
  if (date !== today) return refuse(409, 'day_closed');
  try {
    const now = await state(db, me, today);
    if (now.notRun) {
      const at = new Date().toISOString();
      const { error } = await db.from('workout_feedback').update({ comment: DAY_REPORT_BACK, withdrawn_at: at, edited_at: at }).eq('id', dayReportId(me, today)).eq('athlete_id', me);
      if (error) throw error;
    }
    return said({ ...now, notRun: false });
  } catch (err) {
    console.error('[day-report] not taken back:', errorCode(err));
    return refuse(503, 'not_saved');
  }
}
