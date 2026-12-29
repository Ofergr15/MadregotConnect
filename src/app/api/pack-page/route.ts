import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { internalErrorBody } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { secondsOfPack } from '@/lib/day-session/second';
import { israelToday, planWeekStartOf, addDaysToDateStr } from '@/lib/utils';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { readClubRecords } from '@/lib/prs/club-records-store';
import { boardForViewer, marksUnread, readBoardMarks } from '@/lib/prs/only-me-board';
import { readHiddenPaceRuns, withoutHiddenPace } from '@/lib/prs/hidden-pace-board';
import { readRoster } from '@/lib/records/server';
import { isOnTimeTable } from '@/lib/records/board';
import { packWorkouts, PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { PACK_PAGE_FEATURE, findPackBySlug, memberPb, packSlug, weekDays, type DaySessionLite } from '@/lib/packs/pack-page';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const notFound = (code: 'feature_off' | 'not_found') => NextResponse.json({ error: 'not found', code }, { status: 404 });

/**
 * GET /api/pack-page?slug=sub3 — Roi 12.12 item 17 (native r-sub3-page): one pack's page — name,
 * coach, this plan week (Sunday) day by day, members and each one's best time. Any verified member
 * (no public read). Flag `native_pack_page` (default off → 404 feature_off), resolved for the caller.
 * `slug` = the group's uuid or its name lowercased to letters + digits ("SUB 3" → "sub3").
 * Best times come from the club records snapshot and follow the boards' privacy: opted out or
 * hiding pace → `pb: null`. Contract: docs/native-contracts/pack-page.md.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const on = caller.athleteId
      ? await isFeatureEnabled(PACK_PAGE_FEATURE, caller.athleteId, db)
      : resolveClubScope(PACK_PAGE_FEATURE, (await enablementRows(PACK_PAGE_FEATURE, db)) ?? []);
    if (!on) return notFound('feature_off');

    const slug = new URL(request.url).searchParams.get('slug') || '';
    if (!slug.trim() || slug.length > 100) return NextResponse.json({ error: 'slug is required', code: 'bad_request' }, { status: 400 });
    const { data: groups, error: gErr } = await db.from('groups').select('id, name').eq('coach_id', COACH_ID);
    if (gErr) throw new Error(gErr.message);
    const pack = findPackBySlug((groups || []) as Array<{ id: string; name: string | null }>, slug);
    if (!pack) return notFound('not_found');

    const today = israelToday();
    const weekStart = planWeekStartOf(today);
    const [coachRes, planRes, daysRes, roster, whole, marks, seconds, hiddenRuns] = await Promise.all([
      db.from('coaches').select('name').eq('id', COACH_ID).maybeSingle(),
      db.from('weekly_plans').select('parsed_workouts, created_at')
        .is('athlete_id', null).eq('week_start_date', weekStart).in('status', [...PLAN_STATUSES])
        .order('created_at', { ascending: false }).limit(1),
      db.from('day_sessions').select('session_date, title, published_at')
        .gte('session_date', weekStart).lte('session_date', addDaysToDateStr(weekStart, 6)),
      readRoster(db, today, { keepId: caller.athleteId, viewer: caller }),
      readClubRecords(db).catch(() => null),
      readBoardMarks(db, caller), // `only_me_everywhere` (off)
      secondsOfPack(db, pack.id, weekStart, addDaysToDateStr(weekStart, 6)), // `day_session_second` (off)
      readHiddenPaceRuns(db, caller),
    ]);

    // Not read is not "no plan": an error keeps the page the app has, with its retry.
    if (planRes.error) throw new Error(planRes.error.message);
    if (daysRes.error && !isSchemaMissing(daysRes.error)) throw new Error(daysRes.error.message);
    const plan = (planRes.data as Array<{ parsed_workouts: unknown }> | null)?.[0];
    // 'unknown' = nobody can say which week is this pack's: no days, and no claim that there is no plan.
    let laneUnknown = false;
    const workouts = await packWorkouts(db, plan?.parsed_workouts, pack.id).catch((err: unknown) => {
      if (!(err instanceof PackLaneUnknownError)) throw err;
      laneUnknown = true;
      return null;
    });
    // day_sessions is optional (migration 150): no table = no one-day sessions.
    const daySessions = [
      ...((daysRes.error ? [] : (daysRes.data || [])) as DaySessionLite[]).filter((d) => seconds.get(d.session_date)?.also !== false),
      ...[...seconds.values()].map((s): DaySessionLite => ({ session_date: s.date, title: s.title, published_at: s.publishedAt })),
    ];
    // No week for this pack = null, and the app leaves the card out. Seven empty days would read as a week of rest.
    const weekState = laneUnknown ? 'unknown' : workouts || daySessions.some((d) => d.published_at) ? 'known' : 'none';
    const coachName = (coachRes.data as { name?: string | null } | null)?.name?.trim();

    const inPack = roster.filter((p) => p.groupId === pack.id);
    const snapshot = whole && await boardForViewer(db, whole, marks, inPack.map((p) => p.id));
    // A best whose run hides its pace is no `pb`, and an older time is not said to be the best. Not read = only the caller's own.
    const open = snapshot && hiddenRuns && withoutHiddenPace(snapshot, hiddenRuns, caller.athleteId);
    const pbOf = (id: string) => {
      const best = memberPb(id, snapshot?.breaks);
      return id === caller.athleteId || (open && JSON.stringify(memberPb(id, open.breaks)) === JSON.stringify(best)) ? best : null;
    };
    const members = inPack
      .sort((a, b) => a.name.localeCompare(b.name, 'he'))
      .map((p) => ({
        athleteId: p.id,
        name: p.name,
        avatarUrl: p.avatarUrl ?? null,
        pb: isOnTimeTable(p) ? pbOf(p.id) : null,
      }));

    return NextResponse.json({
      pack: { slug: packSlug(pack.name) || pack.id, name: pack.name || '', subtitle: null },
      coach: coachName ? { name: coachName, avatarUrl: null } : null,
      weekState,
      week: weekState === 'known' ? { weekStart, days: weekDays(weekStart, workouts ?? [], daySessions) } : null,
      members,
      ...((marksUnread(marks) || !hiddenRuns) && { missing: ['marks'] }), // other members' `pb` was not read
    });
  } catch (err: unknown) {
    console.error('GET /api/pack-page error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the pack page'), { status: 500 });
  }
}
