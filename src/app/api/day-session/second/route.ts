import { NextResponse } from 'next/server';
import { lineReader } from '@/lib/academy/one-line-reader';
import { authError, requireSession } from '@/lib/auth-session';
import { isCalendarDate } from '@/lib/calendar-date';
import { mayEditDaySession, readInput, resolveWorkout } from '@/lib/day-session/model';
import {
  clubPacks, deleteSecond, haveSecond, readPacks, readSecond, saveSecond, secondHolds, secondOn, type SecondRow, type SecondSession,
} from '@/lib/day-session/second';
import { readDaySession } from '@/lib/day-session/server';
import { watchHolders } from '@/lib/day-session/watch';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';

export const dynamic = 'force-dynamic';

/**
 * R56: the second one-day session of a date, for some of the packs. 404 { code: 'feature_off' } while
 * `day_session_second` is off for the club. The gate is the form's (mayEditDaySession).
 *
 * GET    ?date=  -> { setup, session, first, packs, firstOnWatch }
 *        `packs`: [{ id, name, has: 'first' | 'second' }]. `first`: { title, startTime, place, published } or null.
 *        `firstOnWatch`: [{ athleteId, name }] of the second's packs, whose watch still has the FIRST session. Null: not read.
 * PUT    PUT /api/day-session's body + `packIds`, `also?` (these packs have both; then all of them may be picked) -> { session, firstOnWatch, onWatch: false, notified: false, unknown, noLength, looks, ask }
 *        It is never sent to a watch and nobody gets a push: `onWatch` and `notified` are always false.
 *        400 { code: 'packs_required' | 'pack_unknown' | 'all_packs' }, 409 { code: 'no_first' } (the date has no session yet),
 *        409 { code: 'session_changed', session } (saved by somebody else since `updatedAt`), 503 { error: 'not_set_up' }.
 * DELETE ?date=  -> { deleted }  this one only: the date's own session stays, and its packs see that one again.
 */
type Db = ReturnType<typeof createServerClient>;
const refuse = (status: number, code: string, more: object = {}) => NextResponse.json({ error: code, code, ...more }, { status });

async function opened(request: Request, write: boolean): Promise<{ no: Response } | { db: Db; me: string | null }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { no: authError(auth) };
  if (!mayEditDaySession(auth.user)) return { no: refuse(403, 'forbidden') };
  if (write && auth.user.viewingAsBy) return { no: refuse(403, 'viewing_as') };
  const db = createServerClient();
  if (!(await secondOn(db))) return { no: refuse(404, 'feature_off') };
  return { db, me: auth.user.athleteId ?? null };
}

const dateOf = (request: Request) => new URL(request.url).searchParams.get('date') || '';

/** Who of the second's packs has the date's own session on their watch. Null: not read. */
async function firstOnWatch(db: Db, s: SecondSession | null, date: string): Promise<Array<{ athleteId: string; name: string }> | null> {
  if (!s?.publishedAt) return [];
  try {
    const holders = await watchHolders(date);
    const theirs = await haveSecond(db, holders.map((h) => h.athleteId), date);
    return holders.filter((h) => theirs.has(h.athleteId)).map(({ athleteId, name }) => ({ athleteId, name }));
  } catch (err) {
    console.error('[day-session/second] whose watch has the first was not read:', errorCode(err));
    return null;
  }
}

export async function GET(request: Request) {
  const o = await opened(request, false);
  if ('no' in o) return o.no;
  const date = dateOf(request);
  if (!isCalendarDate(date)) return refuse(400, 'bad_date');
  try {
    const [{ setup, session }, first, packs] = await Promise.all([readSecond(o.db, date), readDaySession(date), clubPacks(o.db)]);
    return NextResponse.json({
      setup, session,
      first: first.session && { title: first.session.title, startTime: first.session.startTime, place: first.session.place, published: !!first.session.publishedAt },
      packs: packs.map((p) => ({ ...p, has: session?.packIds.includes(p.id) ? 'second' : 'first' })),
      firstOnWatch: await firstOnWatch(o.db, session, date),
    });
  } catch (err) {
    console.error('[day-session/second] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read', code: 'internal' }, { status: 500 });
  }
}

const sameMoment = (a: string | null, b: string | null) => (a && b ? Date.parse(a) === Date.parse(b) : a === b);

export async function PUT(request: Request) {
  const o = await opened(request, true);
  if ('no' in o) return o.no;
  const body = await request.json().catch(() => null);
  const input = readInput(body);
  if (typeof input === 'string') return NextResponse.json({ error: input, code: 'bad_request' }, { status: 400 });
  if (!isCalendarDate(input.date)) return refuse(400, 'bad_date');
  // A day that passed is read by the weeks and the names of the runs: it stays as people saw it.
  if (input.date < israelToday()) return refuse(400, 'past_date');
  const { steps, title, unknown, noLength, looks, ask } = resolveWorkout(input, input.steps ? undefined : await lineReader(createServerClient));
  if (!steps.length) return NextResponse.json({ error: 'workout not understood', code: 'bad_request', unknown, noLength, looks, ask }, { status: 400 });
  try {
    const [stored, first, packs] = await Promise.all([readSecond(o.db, input.date), readDaySession(input.date), clubPacks(o.db)]);
    if (!stored.setup || !first.setup) return NextResponse.json({ error: 'not_set_up', code: 'not_set_up' }, { status: 503 });
    const was = stored.session;
    // An app that does not know `also` keeps what is saved.
    const sent = (body as { also?: unknown }).also;
    const also = typeof sent === 'boolean' ? sent : was?.also === true;
    const picked = readPacks((body as { packIds?: unknown }).packIds, packs, also);
    if ('code' in picked) return refuse(400, picked.code);
    if (!was && !first.session) return refuse(409, 'no_first');
    const row: SecondRow = {
      session_date: input.date, pack_ids: picked.packIds, also, start_time: input.startTime, place: input.place, title, quick_text: input.quickText, steps,
      description: input.description, quality: input.quality, nutrition: input.nutrition,
      published_at: input.publish ? was?.publishedAt ?? new Date().toISOString() : null,
      updated_by: o.me, ...(was ? {} : { created_by: o.me }),
    };
    const changed = async () => refuse(409, 'session_changed', { session: (await readSecond(o.db, input.date)).session });
    const now = was?.updatedAt ?? null;
    // The same save sent again (its first answer was lost) is not somebody else's change.
    if (input.seen !== undefined && !sameMoment(input.seen, now) && !secondHolds(was, row)) return await changed();
    const saved = await saveSecond(o.db, row, now);
    if (saved === 'changed') return await changed();
    if (input.publish) {
      const written = { dayOfWeek: 0, name: title, workoutName: title, ...(input.description ? { description: input.description } : {}), steps };
      try {
        await saveWorkoutsToLibrary(o.db, { planId: null, parsed: { workouts: [written] }, by: o.me, personal: false });
      } catch (err) {
        console.warn('[day-session/second] workout library:', errorCode(err));
      }
    }
    return NextResponse.json({
      session: saved, firstOnWatch: await firstOnWatch(o.db, saved, input.date), onWatch: false, notified: false, unknown, noLength, looks, ask,
    });
  } catch (err) {
    console.error('[day-session/second] PUT failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save', code: 'internal' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const o = await opened(request, true);
  if ('no' in o) return o.no;
  const date = dateOf(request);
  if (!isCalendarDate(date)) return refuse(400, 'bad_date');
  try {
    if (!(await deleteSecond(o.db, date))) return refuse(404, 'no_second');
    return NextResponse.json({ deleted: true });
  } catch (err) {
    console.error('[day-session/second] DELETE failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to delete', code: 'internal' }, { status: 500 });
  }
}
