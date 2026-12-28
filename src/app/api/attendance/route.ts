import { onlineApart } from '@/lib/academy/online-apart';
import { isClosedAthlete } from '@/lib/auth/closed-row';
import { accountNotActiveResponse } from '@/lib/auth/account-inactive';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import { inIsrael } from '@/lib/events/schedule';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { ACTION_TOKEN_HEADER, rsvpScope, verifyActionToken } from '@/lib/auth/action-token';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isCalendarDate } from '@/lib/calendar-date';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

interface RsvpDbRow {
  athlete_id: string;
  attending: boolean | null;
  group_label?: string | null;
}

interface RosterAthleteDbRow {
  id: string;
  name?: string | null;
  avatar_url?: string | null;
  groups?: { name?: string | null } | null;
  onboarding_status?: string | null;
  approved?: boolean | null;
  status?: string | null;
}

export const dynamic = 'force-dynamic';

const RsvpBody = z.looseObject({
  athleteId: z.string().optional(),
  weekStart: z.string().optional(),
  day: z.union([z.string(), z.number()]).optional(),
  attending: z.boolean().optional(),
  groupLabel: z.string().nullish(),
});

// GET /api/attendance?weekStart=YYYY-MM-DD&day=N
//   &athleteId=…    -> that athlete's own RSVP for the day (or null)
//   &roster=1       -> coach view: everyone who RSVP'd that day (name/avatar)
//   &roster=full    -> admin view: EVERY active athlete with their RSVP or null
//                      (so non-responders are surfaced), incl. their squad and
//                      a same-day-activity "confirmed" signal (roadmap #14).
// GET /api/attendance?calendar=1&from=YYYY-MM-DD&to=YYYY-MM-DD
//   -> admin calendar: per-practice-day attendance counts across a range, so a
//      month grid can show who was/ is in each practice at a glance.
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const weekStart = searchParams.get('weekStart');
    const day = searchParams.get('day');
    const athleteId = searchParams.get('athleteId');
    const roster = searchParams.get('roster');

    // Verified session. The roster and calendar views below list every
    // athlete's name, avatar and attendance, and used to be reachable with a
    // forged `x-user-email: <some coach>` header.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const callerIsStaff = caller.isSuperUser || caller.isStaff;

    const supabase = createServerClient();

    // Calendar aggregate and both roster views are staff-only — they expose
    // every athlete's name/avatar/attendance, not just the caller's own.
    if (searchParams.get('calendar') || roster) {
      if (!callerIsStaff) {
        return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
      }
    } else if (athleteId && !mayActFor(caller, athleteId)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // Calendar aggregate: group all RSVPs in [from,to] by their actual date
    // (week_start_date + day_of_week) into per-day going/not-going counts.
    if (searchParams.get('calendar')) {
      const from = searchParams.get('from');
      const to = searchParams.get('to');
      if (!from || !to) {
        return NextResponse.json({ error: 'from and to required' }, { status: 400 });
      }
      // week_start_date is the Sunday; a day up to +6 later can fall in-range, so
      // widen the lower bound by a week and filter by the computed real date.
      const lowerWeek = new Date(from + 'T12:00:00');
      lowerWeek.setDate(lowerWeek.getDate() - 6);
      const lowerStr = lowerWeek.toISOString().split('T')[0];

      // Paged: a month view is ~5 weeks × practices × the roster, past Supabase's
      // 1000-row cap, and a capped read silently undercounted the last days.
      const data = await fetchAllRows<{ week_start_date: string; day_of_week: number; attending: boolean; athletes?: { status?: string | null } | null }>((pFrom, pTo) => supabase
        .from('workout_attendance')
        .select('week_start_date, day_of_week, attending, athletes(status)')
        .gte('week_start_date', lowerStr)
        .lte('week_start_date', to)
        .order('id')
        .range(pFrom, pTo) as never);

      // Fold into a map keyed by the practice's real ISO date.
      const days: Record<string, { going: number; notGoing: number; total: number }> = {};
      for (const r of data || []) {
        if (r.athletes?.status === 'removed') continue; // the same people as the day's own roster
        const d = new Date(r.week_start_date + 'T12:00:00');
        d.setDate(d.getDate() + Number(r.day_of_week));
        const iso = d.toISOString().split('T')[0];
        if (iso < from || iso > to) continue; // trim the widened lower bound
        const bucket = (days[iso] ||= { going: 0, notGoing: 0, total: 0 });
        bucket.total += 1;
        if (r.attending) bucket.going += 1;
        else bucket.notGoing += 1;
      }
      return NextResponse.json({ days });
    }

    if (!weekStart || day == null) {
      return NextResponse.json({ error: 'weekStart and day required' }, { status: 400 });
    }

    // Admin roster: start from ALL athletes, then attach each one's RSVP (if any)
    // so the view can show "לא ענו" (no-response) as a first-class bucket.
    if (roster === 'full') {
      const [{ data: athletes, error: aErr }, { data: rsvps, error: rErr }, online] = await Promise.all([
        supabase
          .from('athletes')
          .select('id, name, avatar_url, group_id, groups!group_id(name), onboarding_status, approved, status')
          .order('name'),
        supabase
          .from('workout_attendance')
          .select('athlete_id, attending, group_label')
          .eq('week_start_date', weekStart)
          .eq('day_of_week', Number(day)),
        onlineApart(supabase),
      ]);
      if (aErr) throw aErr;
      if (rErr) throw rErr;
      const byAthlete = new Map(
        ((rsvps || []) as RsvpDbRow[]).map(r => [r.athlete_id, r] as const),
      );

      // Attendance verification (roadmap #14) — an athlete who RSVP'd
      // "attending" is "confirmed" if they have at least one Garmin-synced
      // running activity on the practice's real calendar date. No clock-time
      // window against the practice's actual start time (there's no stored
      // practice schedule to check against — product decision: skip the time
      // window, just require the activity to actually be a run), no separate
      // no-show/walk-in state — just this boolean, computed at read time
      // (never persisted).
      const goingIds = ((rsvps || []) as RsvpDbRow[])
        .filter(r => r.attending)
        .map(r => r.athlete_id);
      const confirmedIds = new Set<string>();
      if (goingIds.length > 0) {
        const practiceDate = new Date(`${weekStart}T12:00:00`);
        practiceDate.setDate(practiceDate.getDate() + Number(day));
        const dateStr = practiceDate.toISOString().split('T')[0];
        const nextDate = new Date(practiceDate);
        nextDate.setDate(nextDate.getDate() + 1);
        const nextDateStr = nextDate.toISOString().split('T')[0];

        const { data: acts, error: actErr } = await supabase
          .from('athlete_activities')
          .select('athlete_id, start_lat, start_lng')
          .in('athlete_id', goingIds)
          .in('activity_type', PR_RUN_TYPES)
          .gte('start_time', `${dateStr}T00:00:00`)
          .lt('start_time', `${nextDateStr}T00:00:00`);
        if (actErr) throw actErr;
        // A run that began abroad is not the practice. With no start point (a treadmill, a youth) it counts, as before.
        for (const a of (acts || []) as Array<{ athlete_id: string; start_lat: number | string | null; start_lng: number | string | null }>) {
          if (a.start_lat == null || a.start_lng == null || inIsrael(Number(a.start_lat), Number(a.start_lng))) confirmedIds.add(a.athlete_id);
        }
      }

      const rows = ((athletes || []) as unknown as RosterAthleteDbRow[])
        // active members only (skip pending invites / unapproved / removed; an empty status is a member)
        .filter(a => a.approved !== false && a.onboarding_status !== 'pending' && a.status !== 'removed')
        .map(a => {
          const r = byAthlete.get(a.id);
          return {
            athleteId: a.id,
            name: a.name || '',
            avatarUrl: a.avatar_url || null,
            squad: a.groups?.name || null, // permanent squad (athletes.group_id → groups.name)
            responded: !!r,
            attending: r ? r.attending : null,
            // Chosen דבוקה for the day; fall back to their permanent squad name.
            groupLabel: r?.group_label || a.groups?.name || null,
            // Only meaningful when attending === true; null otherwise.
            confirmed: r?.attending === true ? confirmedIds.has(a.id) : null,
            // Online, and not expected at the club's sessions (`academy_online_apart`).
            ...(online.has(a.id) ? { online: true as const } : {}),
          };
        });
      return NextResponse.json({
        roster: rows,
        goingCount: rows.filter((r) => r.attending === true).length,
        notGoingCount: rows.filter((r) => r.attending === false).length,
        noResponseCount: rows.filter((r) => !r.responded && !online.has(r.athleteId)).length,
        confirmedCount: rows.filter((r) => r.confirmed === true).length,
        total: rows.length,
      });
    }

    if (roster) {
      const { data, error } = await supabase
        .from('workout_attendance')
        .select('athlete_id, attending, group_label, athletes(name, avatar_url, group_id, status)')
        .eq('week_start_date', weekStart)
        .eq('day_of_week', Number(day));
      if (error) throw error;
      const rows = ((data || []) as unknown as Array<RsvpDbRow & { athletes?: { name?: string | null; avatar_url?: string | null; status?: string | null } | null }>)
        .filter(r => r.athletes?.status !== 'removed') // an old answer of someone who left is not "coming"
        .map(r => ({
        athleteId: r.athlete_id,
        attending: r.attending,
        groupLabel: r.group_label,
        name: r.athletes?.name || '',
        avatarUrl: r.athletes?.avatar_url || null,
      }));
      return NextResponse.json({
        attendance: rows,
        goingCount: rows.filter((r) => r.attending).length,
      });
    }

    if (athleteId) {
      const { data, error } = await supabase
        .from('workout_attendance')
        .select('attending, group_label')
        .eq('week_start_date', weekStart)
        .eq('day_of_week', Number(day))
        .eq('athlete_id', athleteId)
        .maybeSingle();
      // Not read is not "has not answered".
      if (error) throw error;
      return NextResponse.json({
        rsvp: data ? { attending: data.attending, groupLabel: data.group_label } : null,
      });
    }

    return NextResponse.json({ error: 'athleteId or roster required' }, { status: 400 });
  } catch (err: unknown) {
    console.error('GET /api/attendance error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** 0 (Sunday) … 6 (Saturday), as an integer or its decimal string; anything else is null. */
function parseDayOfWeek(day: unknown): number | null {
  const n = typeof day === 'number' ? day : typeof day === 'string' && /^\s*\d+\s*$/.test(day) ? Number(day) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 6 ? n : null;
}

// POST /api/attendance  { athleteId, weekStart, day, attending, groupLabel }
export async function POST(request: Request) {
  try {
    const parsed = await parseJsonBody(request, RsvpBody);
    if (!parsed.ok) return parsed.response;
    const { athleteId, weekStart, day, attending, groupLabel } = parsed.data;
    if (!athleteId || !weekStart || day == null || attending == null) {
      return NextResponse.json({ error: 'athleteId, weekStart, day, attending required' }, { status: 400 });
    }
    // A bad date or day used to reach Postgres: "2026-02-30" failed the DATE cast and
    // day 9 / 1.5 / "x" either broke the upsert or wrote a row no week view ever reads —
    // all of it surfacing as a 500 with the raw database message (Q30-5).
    if (!isCalendarDate(weekStart)) {
      return NextResponse.json({ error: 'weekStart must be a YYYY-MM-DD calendar date', code: 'invalid_week_start' }, { status: 400 });
    }
    const dayOfWeek = parseDayOfWeek(day);
    if (dayOfWeek == null) {
      return NextResponse.json({ error: 'day must be an integer 0-6', code: 'invalid_day' }, { status: 400 });
    }
    // Two ways to be authorized here, because two very different callers post
    // to this route:
    //
    //  1. The app, with a verified Supabase session (the normal path).
    //  2. The RSVP buttons on a push notification, which run in the service
    //     worker — no page, no localStorage, so no session to read and no bearer
    //     token to send. Those carry a server-signed token instead, scoped to
    //     this athlete and this exact practice day, so it can't be replayed as a
    //     different athlete, a different day, or a different kind of action.
    //
    // Checking the token first keeps the notification path off the session
    // lookup entirely; a request with no token behaves exactly as before.
    const token = request.headers.get(ACTION_TOKEN_HEADER);
    if (!verifyActionToken(token, athleteId, rsvpScope(weekStart, day))) {
      const { denied, caller } = await resolveVerifiedCaller(request);
      if (denied) return denied;
      if (!mayActFor(caller, athleteId)) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
    } else if (await isClosedAthlete(createServerClient(), athleteId)) {
      return accountNotActiveResponse(); // the button outlived the membership
    }

    // A "going" with no group keeps the group already saved for that day (Q-114): the
    // native inbox RSVP and a push-button RSVP do not know the group and sent null,
    // which wiped the saved group and moved the athlete out of their group's arrivals.
    // Leaving group_label out of the upsert keeps it on update and is null on insert.
    // "Not going" still clears it, as before.
    const keepSavedGroup = !!attending && !groupLabel;
    const row: Record<string, unknown> = {
      athlete_id: athleteId,
      week_start_date: weekStart,
      day_of_week: dayOfWeek,
      attending: !!attending,
      updated_at: new Date().toISOString(),
    };
    if (!keepSavedGroup) row.group_label = groupLabel || null;
    const supabase = createServerClient();
    const { error } = await supabase
      .from('workout_attendance')
      .upsert(row, { onConflict: 'athlete_id,week_start_date,day_of_week' });
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('POST /api/attendance error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
