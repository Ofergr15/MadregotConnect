import { NextResponse } from 'next/server';
import { injuryAccess } from '@/lib/athletes/injury-right';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { MOST_WEEKS, readDays } from '@/lib/plans/easy-week';
import { EasyWeekRefused, easyWeekState, extendEasyWeek, returnToPack, sendEasyWeeks, startEasyWeek, type WatchSaid } from '@/lib/plans/easy-week-server';
import { createServerClient } from '@/lib/supabase/server';
import { EASY_SWITCH, EasyNotRead, onEasyWeek } from '@/lib/watch/easy-hold';

/**
 * An easy week of one club runner (question 28): staff choose easy runs, which take the place of the pack's workouts on the watch until staff
 * return the runner. For whoever may mark this runner's injury (injuryAccess): club coaches and admins, never a pack leader who is not staff.
 *
 * Behind `easy_week_club`, asked for the RUNNER, so that it can begin with named test accounts. Off = 404, but for somebody who is on one
 * already: they can be seen and returned.
 *
 * Not offered: an academy trainee (they have their coach's week), nobody's pack, under 21, and somebody with no birth date.
 *
 * GET ?athleteId= -> { offered, on, from, checkOn, due, days, runs: { done, planned }, countedTo, attended, notSent }
 * POST { athleteId, action: 'start', days: { "1": 30, … }, start: 'tomorrow' | 'next_week', weeks: 1..4 }
 *      { athleteId, action: 'extend', weeks } · { athleteId, action: 'return' } · { athleteId, action: 'send' }
 *   -> the same, and `watch`: 'sent' | 'none' | 'failed'. 500 'done_not_read' = it was done, and what is there now could not be read.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const say = (status: number, body: object): Response => NextResponse.json(body, { status, headers: NO_STORE });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Db = ReturnType<typeof createServerClient>;

const REFUSED: Record<EasyWeekRefused['code'], [number, string]> = {
  already_on: [409, 'כבר יש שבוע קל.'],
  not_on: [409, 'אין עכשיו שבוע קל.'],
  has_personal: [409, 'כבר כתוב שם אימון אישי, והוא לא נמחק מכאן. אפשר לבחור התחלה אחרת או מספר שבועות אחר.'],
  watch_busy: [409, 'שליחה אחרת לשעון עוד לא הסתיימה. אפשר לנסות שוב בעוד רגע.'],
  busy: [409, 'פעולה אחרת על השבוע הקל עוד לא הסתיימה. אפשר לנסות שוב בעוד רגע.'],
  watch_not_cleared: [502, 'הריצות הקלות עוד בשעון, כי Garmin לא ענה. החזרה לא נעשתה, ואפשר לנסות שוב.'],
};

async function open(request: Request, athleteId: string): Promise<{ stop: Response } | { stop?: undefined; db: Db; caller: VerifiedCaller; offered: boolean }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { stop: denied };
  if (!UUID.test(athleteId)) return { stop: say(400, { error: 'athleteId required' }) };
  if (!caller.isStaff && !caller.isSuperUser) return { stop: say(403, { error: 'Staff access required', code: 'not_staff' }) };
  const db = createServerClient();
  const [on, held] = await Promise.all([isFeatureEnabled(EASY_SWITCH, athleteId, db), onEasyWeek(db, [athleteId])]);
  if (!on && !held.size) return { stop: say(404, { error: 'not found', code: 'feature_off' }) };
  const access = await injuryAccess(db, caller, athleteId);
  if (!access) return { stop: say(503, { error: 'Failed to read', code: 'not_read' }) };
  if (access.right === 'not_theirs' || access.right === 'not_staff') return { stop: say(403, { error: 'Not yours', code: access.right }) };
  if (access.right === 'under_21') return { db, caller, offered: false };
  const { data, error } = await db.from('athletes').select('is_academy, group_id, birth_date, status').eq('id', athleteId).maybeSingle();
  if (error || !data) return { stop: say(503, { error: 'Failed to read', code: 'not_read' }) };
  return { db, caller, offered: on && data.is_academy !== true && !!data.group_id && !!data.birth_date && data.status === 'active' };
}

const failed = (what: string, err: unknown): Response => {
  if (err instanceof EasyWeekRefused) return say(REFUSED[err.code][0], { error: err.code, message: REFUSED[err.code][1] });
  console.error(`[staff/easy-week] ${what} failed:`, errorCode(err));
  return err instanceof EasyNotRead ? say(503, { error: 'Failed to read', code: 'not_read' }) : say(500, { error: 'failed', code: 'internal' });
};

export async function GET(request: Request) {
  const athleteId = new URL(request.url).searchParams.get('athleteId') || '';
  try {
    const o = await open(request, athleteId);
    if (o.stop) return o.stop;
    return say(200, { offered: o.offered, ...(await easyWeekState(o.db, athleteId)) });
  } catch (err) {
    return failed('GET', err);
  }
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const athleteId = typeof body?.athleteId === 'string' ? body.athleteId : '';
  try {
    const o = await open(request, athleteId);
    if (o.stop) return o.stop;
    const { db, caller, offered } = o;
    if (caller.viewingAsBy) return say(403, { error: 'read-only while viewing as', code: 'view_as_read_only' });
    const by = caller.athleteId ?? caller.email ?? null;
    const weeks = Number.isInteger(body?.weeks) && (body!.weeks as number) >= 1 && (body!.weeks as number) <= MOST_WEEKS ? body!.weeks as number : null;
    const days = body?.days === undefined ? undefined : readDays(body.days);
    let watch: WatchSaid;
    switch (body?.action) {
      case 'start': {
        if (!offered) return say(409, { error: 'not_offered', message: 'אי אפשר להכין כאן שבוע קל.' });
        const start = body.start === 'tomorrow' || body.start === 'next_week' ? body.start : null;
        if (!days || !start || !weeks) return say(400, { error: 'bad_input', message: 'צריך לבחור 3 עד 5 ימים, ודקות לכל יום.' });
        watch = await startEasyWeek(db, { athleteId, days, start, weeks, by });
        break;
      }
      case 'extend': {
        if (!offered) return say(409, { error: 'not_offered', message: 'אי אפשר להכין כאן שבוע קל.' });
        if (!weeks || days === null) return say(400, { error: 'bad_input' });
        watch = await extendEasyWeek(db, { athleteId, weeks, days });
        break;
      }
      case 'send': watch = await sendEasyWeeks(db, athleteId, offered); break;
      // Never closed: the way back has to be there also after the switch was turned off.
      case 'return': watch = await returnToPack(db, { athleteId, by }); break;
      default: return say(400, { error: 'unknown action' });
    }
    // Done by now, whatever this read says: never the 503 of "nothing was done". The app reads again after a 500 with no words.
    const state = await easyWeekState(db, athleteId).catch((err) => { console.error('[staff/easy-week] done, and not read after it:', errorCode(err)); return null; });
    return state ? say(200, { offered, ...state, watch }) : say(500, { error: 'failed', code: 'done_not_read' });
  } catch (err) {
    return failed('POST', err);
  }
}
