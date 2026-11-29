import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { SPECIAL_DAYS_KEY, loadQualitySession, loadSpecialDays, qualityPush } from '@/lib/quality-session/server';
import { parseAt } from '@/lib/quality-session/model';
import { notifyAthlete } from '@/lib/push';
import { isStoryEditor } from '@/lib/quality-session/access';
import { isCalendarDate } from '@/lib/calendar-date';

export const dynamic = 'force-dynamic';


// GET /api/quality-session?date=YYYY-MM-DD
//   -> { date, label, workout, runs } — is it a quality day (workout null when
//      not), and every run of that day with its pack and its reps.
//
// The super user, and whoever has the "אינסטגרם" switch on the roles screen
// (lib/quality-session/access.ts), decided on the VERIFIED session, like
// /api/pack-stories: it lists every runner's name and laps for the day.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser && !(await isStoryEditor(createServerClient(), auth.user.athleteId))) {
    return NextResponse.json({ error: 'Forbidden', code: 'forbidden' }, { status: 403 });
  }

  const date = new URL(request.url).searchParams.get('date') || '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });

  try {
    return NextResponse.json(await loadQualitySession(createServerClient(), date));
  } catch (err) {
    console.error('[quality-session] GET failed:', err);
    return NextResponse.json({ error: 'Failed to load the session', code: 'internal' }, { status: 500 });
  }
}

// POST /api/quality-session { date, at? } -> { ok }
//   The 7:30 push for that date, now, to the CALLER's own devices only, sent
//   with the server's keys so it is the real thing to try the flow from. `at`
//   (?at= time travel) rides along in the link, so the screen opens at that
//   moment. Super user only, as GET.
export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.athleteId) return NextResponse.json({ error: 'Forbidden', code: 'forbidden' }, { status: 403 });
  if (!auth.user.isSuperUser && !(await isStoryEditor(createServerClient(), auth.user.athleteId))) {
    return NextResponse.json({ error: 'Forbidden', code: 'forbidden' }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
  const at = typeof body?.at === 'string' && parseAt(body.at)?.date === date ? body.at : null;

  try {
    const push = await qualityPush(createServerClient(), date);
    if (!push) return NextResponse.json({ error: 'Not a quality day', code: 'not_found' }, { status: 404 });
    await notifyAthlete({
      athleteId: auth.user.athleteId,
      kind: 'quality_session',
      url: `/dashboard/quality-session?date=${date}${at ? `&at=${at}` : ''}`,
      // A fresh tag per try, so a second one is not folded into the first.
      tag: `qualitySession:try:${Date.now()}`,
      ...push,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[quality-session] POST failed:', err);
    return NextResponse.json({ error: 'Failed to send', code: 'internal' }, { status: 500 });
  }
}

// PUT /api/quality-session { date, special } -> { ok, special }
//   Marks the date special (a quality day whatever the plan says) or unmarks it.
//   Super user only: the mark is the club's, it shows the row to every story
//   editor. Kept to the last 60 days.
export async function PUT(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser) return NextResponse.json({ error: 'Forbidden', code: 'forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
  const special = body?.special === true;

  try {
    const supabase = createServerClient();
    const floor = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
    const days = (await loadSpecialDays(supabase)).filter(d => d !== date && d >= floor);
    if (special) days.push(date);
    const { error } = await supabase.from('app_settings').upsert(
      { key: SPECIAL_DAYS_KEY, value: JSON.stringify(days.sort()), updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
    if (error) throw error;
    return NextResponse.json({ ok: true, special });
  } catch (err) {
    console.error('[quality-session] PUT failed:', err);
    return NextResponse.json({ error: 'Failed to save', code: 'internal' }, { status: 500 });
  }
}
