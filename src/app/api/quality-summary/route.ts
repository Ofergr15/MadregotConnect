import { NextResponse } from 'next/server';
import { isCalendarDate } from '@/lib/calendar-date';
import { mayWriteClubPlan } from '@/lib/auth/roles';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { MIN_PEOPLE, teamSummary } from '@/lib/quality-session/team-summary';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, getPlanWeekStart, israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** A page of earlier days looks this far back for marked ones, and never further than `OLDEST` before today. */
const WINDOW = 28, OLDEST = 182, PAGE = 5, PAGE_MAX = 10;

/**
 * Item 161, lib/quality-session/team-summary.ts. Groups only: no names, no ids, and `withheld` with a reason instead of a
 * number that rests on fewer than `minPeople` people.
 *
 * GET ?date=YYYY-MM-DD (none = today) → { updatedAt, minPeople, date, weekMarked: [dates], day }
 *   `day.state`: 'marked' | 'no_runs_yet' (today, before the first run) | 'upcoming' | 'not_marked' (these two: only `date` and `state`).
 *   Until 08:00 the next morning a group's `answers`, `vsPlan.distance` and `vsPlan.fastPace` are { withheld: 'not_yet' }.
 *   `weekMarked`: the marked days of that week, also those still to come.
 * GET ?before=YYYY-MM-DD[&limit=1..10] → { updatedAt, minPeople, days: [{ date, state, workouts, total }], next }
 *   marked days only, newest first; `next` = the `before` of the next page, null = no more. A page may be empty and go on.
 *
 * A club coach, an admin or the super user, with `quality_summary_page` on for them; while viewing as somebody, what that
 * person may see. A read that failed = 500, never zeros.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!mayWriteClubPlan(caller)) return NextResponse.json({ error: 'A club coach or an admin only', code: 'forbidden' }, { status: 403 });
  const db = createServerClient();
  if (!(await isFeatureEnabled('quality_summary_page', caller.athleteId, db))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

  const q = new URL(request.url).searchParams;
  const now = new Date(), today = israelToday(now);
  const before = q.get('before'), date = q.get('date') ?? today, limit = Number(q.get('limit') ?? PAGE);
  const oldest = addDaysToDateStr(today, -OLDEST);
  const day = before ?? date;
  if (!isCalendarDate(day) || day < oldest || day > addDaysToDateStr(today, before === null ? 7 : 1) || !Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) {
    return NextResponse.json({ error: `date or before: a day of the last ${OLDEST} days; limit: 1 to ${PAGE_MAX}`, code: 'bad_request' }, { status: 400 });
  }
  const answer = (body: Record<string, unknown>) =>
    NextResponse.json({ updatedAt: now.toISOString(), minPeople: MIN_PEOPLE, ...body }, { headers: { 'Cache-Control': 'private, no-store' } });
  try {
    if (before === null) {
      const week = getPlanWeekStart(new Date(`${date}T12:00:00`));
      const { marked, days } = await teamSummary(db, week, addDaysToDateStr(week, 6), { now, pick: (all) => all.filter((d) => d === date) });
      return answer({ date, weekMarked: marked, day: days[0] ?? { date, state: marked.includes(date) ? 'upcoming' : 'not_marked' } });
    }
    const start = [addDaysToDateStr(before, -WINDOW), oldest].sort()[1];
    let more = false;
    const { days } = await teamSummary(db, start, addDaysToDateStr(before, -1), { now, pick: (all) => { more = all.length > limit; return all.slice(0, limit); } });
    return answer({
      days: days.map(({ date: d, state, workouts, total }) => ({ date: d, state, workouts, total })),
      next: more ? days[days.length - 1].date : start > oldest ? start : null,
    });
  } catch (err) {
    console.error('quality summary: not read:', (err as { code?: string })?.code ?? (err as Error)?.name);
    return NextResponse.json({ error: 'Could not read the summary', code: 'internal' }, { status: 500 });
  }
}
