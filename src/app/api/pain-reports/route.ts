import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { isFeatureEnabled } from '@/lib/features/server';
import { parsePainInput } from '@/lib/feedback/pain';
import { PAIN_SELECT, callerMaySeePain, runnersCallerSeesAsStaff, sendPainAlert, shapePain, type PainRow } from '@/lib/feedback/pain-server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { internalErrorBody } from '@/lib/api-error';
import { logCode } from '@/lib/log-code';
import { notifyStaff } from '@/lib/notifications/staff';
import { availabilityChangeCopy } from '@/lib/notifications/copy';
import { neutralAvailabilityCopy } from '@/lib/notifications/neutral-push';
import { teammateHref } from '@/lib/athletes/profile-link';
import { INJURY_WORDS } from '@/lib/athletes/away';
import { injuryAccess } from '@/lib/athletes/injury-right';
import { injuryStaffOnly } from '@/lib/athletes/away-server';

export const dynamic = 'force-dynamic';

const STAFF_STATUSES = ['open', 'withdrawn'];
const STAFF_LIST_LIMIT = 200;

// Pain reports — NAMED HEALTH DATA WITH A BODY LOCATION (lib/feedback/pain.ts).
//
// GET  /api/pain-reports                    → the caller's own history (feature-gated)
// GET  /api/pain-reports?athleteId=…        → that runner's history, for scoped staff only
// GET  /api/pain-reports?staff=1            → open reports of runners in the caller's scope
// POST /api/pain-reports {area, side, …}    → file one as YOURSELF; feature must be on for you
//
// Never member-visible: a teammate gets 403. Never in the feed. Skipped by swr-persist.
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const { searchParams } = new URL(request.url);
  try {
    if (searchParams.get('staff') === '1') {
      if (!caller.isStaff && !caller.isSuperUser) return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
      // T112: the scope filter runs BEFORE the 200-row cap. It used to read the newest 200
      // open reports and then drop the ones outside the caller's scope (one or two queries
      // per report), so a coach whose runners' reports sat below 200 newer out-of-scope
      // ones saw an empty list. Now: which runners have an open report (ids only, every
      // page), which of them the caller sees (one batched read), and only their reports
      // are paged — a constant number of queries, whatever the count.
      let open: Array<{ id: string; athlete_id: string }>;
      try {
        open = await fetchAllRows<{ id: string; athlete_id: string }>((from, to) =>
          db.from('pain_reports').select('id, athlete_id').in('status', STAFF_STATUSES).order('id').range(from, to));
      } catch (err) {
        if (isMissingTable(err)) return NextResponse.json({ items: [], migrationPending: true });
        throw err;
      }
      const runners = [...new Set(open.map((r) => r.athlete_id))];
      const visible = await runnersCallerSeesAsStaff(db, caller, runners);
      if (!visible.size) return NextResponse.json({ items: [] });
      let q = db.from('pain_reports').select(`${PAIN_SELECT}, athletes!athlete_id(name, avatar_url)`).in('status', STAFF_STATUSES);
      // The shorter list goes on the URL: none for a whole scope (admin), else the runners
      // in scope or the ones out of it. Either way the filter is in the query, before the cap.
      const hidden = runners.filter((id) => !visible.has(id));
      if (hidden.length && hidden.length < visible.size) q = q.not('athlete_id', 'in', `(${hidden.join(',')})`);
      else if (hidden.length) q = q.in('athlete_id', [...visible]);
      const { data, error } = await q.order('created_at', { ascending: false }).order('id').limit(STAFF_LIST_LIMIT);
      if (error) {
        if (isMissingTable(error)) return NextResponse.json({ items: [], migrationPending: true });
        console.error('[pain-reports] staff list failed:', logCode(error));
        return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
      }
      // A report filed after the id read, by a runner not checked above, stays out (fail closed).
      const items = ((data || []) as Array<PainRow & { athletes?: { name?: string; avatar_url?: string } | null }>)
        .filter((r) => visible.has(r.athlete_id))
        .map((r) => ({ ...shapePain(r), athleteName: r.athletes?.name ?? null, avatarUrl: r.athletes?.avatar_url ?? null }));
      return NextResponse.json({ items });
    }

    const target = searchParams.get('athleteId') || caller.athleteId;
    if (!target) return NextResponse.json({ error: 'athleteId required' }, { status: 400 });
    // "View as": the same answer as for somebody who has no pain screen.
    if (viewingOwnOf(caller, target)) return NextResponse.json({ enabled: false, items: [] });
    const access = await callerMaySeePain(db, caller, target);
    if (!access) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (access === 'owner' && !(await isFeatureEnabled('feedback_pain', target, db))) {
      return NextResponse.json({ enabled: false, items: [] });
    }
    const { data, error } = await db.from('pain_reports').select(PAIN_SELECT).eq('athlete_id', target)
      .order('created_at', { ascending: false }).limit(100);
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ enabled: true, items: [], migrationPending: true });
      return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
    }
    return NextResponse.json({ enabled: true, items: ((data || []) as PainRow[]).map(shapePain) });
  } catch (error: unknown) {
    console.error('[pain-reports] GET failed:', logCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'athlete account required' }, { status: 403 });
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
  const db = createServerClient();
  try {
    const body = await request.json().catch(() => ({}));
    // A body athleteId naming someone else is refused, not ignored: pain is filed by its owner.
    if (body?.athleteId && body.athleteId !== caller.athleteId) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (!(await isFeatureEnabled('feedback_pain', caller.athleteId, db))) {
      return NextResponse.json({ error: 'feature_disabled' }, { status: 403 });
    }
    const parsed = parsePainInput(body || {});
    if (!parsed.ok) return NextResponse.json({ error: `invalid ${parsed.field}` }, { status: 400 });
    const v = parsed.value;
    const { data, error } = await db.from('pain_reports').insert({
      athlete_id: caller.athleteId, area: v.area, side: v.side, severity: v.severity, since: v.since,
      effect: v.effect, note: v.note, activity_id: v.activityId,
    }).select(PAIN_SELECT).single();
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ error: 'migration_pending', details: 'migration 191 not applied' }, { status: 503 });
      return NextResponse.json(internalErrorBody('Failed to save'), { status: 500 });
    }
    const row = data as PainRow;
    const recipients = await sendPainAlert(db, row);

    let availability: string | null = null;
    // Only staff mark an injury (`injury_staff_only`). The report is saved and staff are told of it as always, whatever
    // an older app ticked; the answer says that the mark was left out. Not known whether the switch is on: the same.
    const staff = caller.isStaff || caller.isSuperUser;
    const staffOnly = v.markInjured ? await injuryStaffOnly(db, caller.athleteId) : false;
    // A trainee who is on staff, and an under-21, do not mark their own (lib/athletes/injury-right).
    const mayMark = staff && (staffOnly === false || (staffOnly === true && (await injuryAccess(db, caller, caller.athleteId))?.right === 'may'));
    if (v.markInjured && staffOnly !== false && !mayMark) {
      return NextResponse.json({ report: shapePain(row), recipients, availability, markInjuredIgnored: true, message: INJURY_WORDS.notMarked });
    }
    if (v.markInjured) {
      const { data: a, error: aErr } = await db.from('athletes')
        .update({ availability: 'injured', availability_set_by: staffOnly && staff ? 'coach' : 'self', availability_since: new Date().toISOString() })
        .eq('id', caller.athleteId).select('name, avatar_url, availability').maybeSingle();
      if (!aErr && a) {
        availability = a.availability;
        await notifyStaff({
          kind: 'availability_change', url: teammateHref(caller.athleteId) ?? '/dashboard', tag: `availability-${caller.athleteId}`,
          category: 'management', actorAthleteId: caller.athleteId, icon: a.avatar_url?.trim() || undefined,
          copy: (locale) => availabilityChangeCopy(locale, { athleteName: a.name || '', availability: 'injured' }),
          pushCopy: (locale) => neutralAvailabilityCopy(locale, { name: a.name || '' }),
        });
      }
    }
    return NextResponse.json({ report: shapePain(row), recipients, availability });
  } catch (error: any) {
    console.error('[pain-reports] POST failed:', logCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
