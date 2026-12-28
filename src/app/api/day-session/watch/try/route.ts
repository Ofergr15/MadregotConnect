import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { authError, requireSession } from '@/lib/auth-session';
import { isCalendarDate } from '@/lib/calendar-date';
import { mayEditDaySession } from '@/lib/day-session/model';
import { readDaySession } from '@/lib/day-session/server';
import { ownTrial, removeOwnTrial, tryOnOwnWatch, TryRefused } from '@/lib/day-session/try-own';
import { reasonText } from '@/lib/day-session/watch-status';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { firstOpenDay } from '@/lib/watch/local-day';
import { EASY_WEEK_MESSAGE, MONITOR_NOT_READ_MESSAGE, MONITOR_ONLY_MESSAGE } from '@/lib/watch/send-words';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const say = (status: number, error: string, code: string): Response => NextResponse.json({ error, code }, { status, headers: NO_STORE });

const REFUSED: Record<TryRefused['code'], [number, string]> = {
  no_watch: [409, 'אין שעון גרמין מחובר לחשבון שלך'],
  apple_watch: [409, 'ניסיון על השעון אפשרי כרגע רק עם שעון גרמין'],
  not_approved: [409, 'אי אפשר לשלוח לשעון שלך: החשבון עוד לא אושר'],
  monitor_only: [409, MONITOR_ONLY_MESSAGE],
  own_week: [409, EASY_WEEK_MESSAGE],
  monitor_unread: [503, MONITOR_NOT_READ_MESSAGE],
  busy: [409, 'שליחה קודמת של הניסיון עוד לא הסתיימה. אפשר לנסות שוב בעוד רגע.'],
};

/** The person asking, always: no id of anybody is taken from the request, and not while viewing as somebody. */
async function open(request: Request, opts: { alsoOff?: boolean } = {}): Promise<{ stop: Response } | { stop?: undefined; me: string }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { stop: authError(auth) };
  if (!mayEditDaySession(auth.user)) return { stop: say(403, 'Forbidden', 'forbidden') };
  if (auth.user.viewingAsBy) return { stop: say(403, 'Not while viewing as somebody', 'view_as_read_only') };
  const me = auth.user.athleteId;
  if (!me || !(opts.alsoOff || await isFeatureEnabled('native_watch_try_own', me).catch(() => false))) return { stop: say(404, 'Not found', 'not_found') };
  return { me };
}

function failed(what: string, err: unknown): Response {
  if (err instanceof TryRefused) return say(REFUSED[err.code][0], REFUSED[err.code][1], err.code);
  console.error(`[day-session/watch/try] ${what} failed:`, errorCode(err));
  return say(502, `הניסיון לא נשלח לשעון: ${reasonText(err instanceof Error ? err.message : String(err))}`, 'not_sent');
}

/** GET -> { trial: { date, title, at } | null, watch: 'garmin' | 'apple' | 'none' }: what is on my own watch now. */
export async function GET(request: Request) {
  const o = await open(request);
  if (o.stop) return o.stop;
  try {
    return NextResponse.json(await ownTrial(createServerClient(), o.me), { headers: NO_STORE });
  } catch (err) {
    console.error('[day-session/watch/try] GET failed:', errorCode(err));
    return say(500, 'Failed to read', 'internal');
  }
}

/** POST { date } -> { trial }: that date's session as it is saved now, published or not, on to my own watch. Nobody is told. */
export async function POST(request: Request) {
  const o = await open(request);
  if (o.stop) return o.stop;
  const body = (await request.json().catch(() => null)) as { date?: unknown } | null;
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return say(400, 'date must be YYYY-MM-DD', 'bad_request');
  if (date < firstOpenDay()) return say(409, 'היום הזה כבר עבר', 'day_passed');
  try {
    const { setup, session } = await readDaySession(date);
    if (!setup) return say(503, 'not_set_up', 'unavailable');
    if (!session?.steps.length) return say(404, 'no session for that date', 'not_found');
    return NextResponse.json({ trial: await tryOnOwnWatch(createServerClient(), session, o.me) }, { headers: NO_STORE });
  } catch (err) { return failed('POST', err); }
}

/** DELETE -> { trial: null }: off my watch, also when the switch was turned off meanwhile. 502 `still_there`: Garmin still shows it, or did not answer. */
export async function DELETE(request: Request) {
  const o = await open(request, { alsoOff: true });
  if (o.stop) return o.stop;
  try {
    if (await removeOwnTrial(createServerClient(), o.me)) return NextResponse.json({ trial: null }, { headers: NO_STORE });
    return say(502, 'גרמין עדיין מראה את הניסיון. אפשר לנסות שוב.', 'still_there');
  } catch (err) {
    if (err instanceof TryRefused) return failed('DELETE', err);
    console.error('[day-session/watch/try] DELETE failed:', errorCode(err));
    return say(500, 'הניסיון לא הוסר מהשעון. אפשר לנסות שוב.', 'internal');
  }
}
