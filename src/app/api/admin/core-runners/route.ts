import { isAdminCaller, requireAdminCaller } from '@/lib/auth/require-admin';
import { NextResponse } from 'next/server';
import { notifyAthlete } from '@/lib/push';
import { openCoreRound, welcomeCopy } from '@/lib/core-runner-add';
import { openCopy, openPushCopy, PODIUM_URL } from '@/lib/podium/notify';
import { createServerClient } from '@/lib/supabase/server';
import { hideWaiting } from '@/lib/admin/not-let-in';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { CORE_RUNNER_ROLE, isCoreRunner, isLegacyCoreRunner } from '@/lib/core-runner';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * הגרעין — the club's core squad, as a managed list.
 *
 * GET  → every club member, with whether they are in and how it is recorded.
 * PUT  → { athleteId, isCoreRunner } toggles one person.
 *
 * WHY ITS OWN ROUTE rather than a field on /api/admin/users: that route's PUT
 * writes `role`, and the whole point of migration 091 is that גרעין membership is
 * NOT a role. Folding it in would have re-created the coupling in the API layer
 * one migration after removing it from the schema.
 *
 * Staff-gated, matching /api/admin/users. It reveals the club's member list and
 * who holds sponsor entitlements worth real money (a free annual gym membership,
 * a shoe allocation), so it is not a read for the whole club.
 */

/** Postgres "column does not exist" — migration 091 not pasted in yet. */
const UNDEFINED_COLUMN = '42703';

async function requireStaff(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!caller.isSuperUser && !caller.isStaff) {
    return { denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }), caller };
  }
  return { denied: null, caller };
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaff(request);
    if (denied) return denied;
    // ROLE-AUDIT S8: every athlete's address is the admin's, not every staff account's. A club
    // coach still opens this list (Coach Tools → הגרעין) to see who is in, by name and role chip;
    // changing membership (PUT) is already admin-only. So the list stays staff-wide and the email
    // goes only to the primary admin, an extra-role admin and the super user (same rule as S6,
    // /api/admin/users). The role stays: the role chip is what the screen is for.
    const seesEmail = isAdminCaller(caller);
    const shapeFor = (a: Parameters<typeof shape>[0]) => {
      const row = shape(a);
      return seesEmail ? row : { ...row, email: null };
    };

    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('athletes')
      .select('id, name, email, role, group_id, status, is_core_runner')
      .order('name');

    if (error) {
      // Migrations here are applied by hand, so "the column isn't there yet" is a
      // state a reader can hit. Say it plainly, the way /api/admin/registrations
      // does for its table, instead of 500ing a screen that could still explain
      // itself. The legacy role is readable without the column, so the list is
      // still correct — it just cannot be edited.
      if (error.code === UNDEFINED_COLUMN) {
        const legacy = await supabase
          .from('athletes')
          .select('id, name, email, role, group_id, status')
          .order('name');
        return NextResponse.json({
          migrated: false,
          athletes: (await hideWaiting(supabase, caller, legacy.data || [], (a) => a.id, 'by-name')).map(shapeFor),
        });
      }
      throw error;
    }

    return NextResponse.json({ migrated: true, athletes: (await hideWaiting(supabase, caller, data || [], (a) => a.id, 'by-name')).map(shapeFor) });
  } catch (error) {
    console.error('Failed to load core runners:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load core runners' }, { status: 500 });
  }
}

function shape(a: {
  id: string; name: string | null; email: string | null; role: string | null;
  group_id?: string | null; status?: string | null; is_core_runner?: boolean | null;
}) {
  return {
    id: a.id,
    name: a.name || '',
    email: a.email || '',
    role: a.role || 'runner',
    groupId: a.group_id || null,
    status: a.status || null,
    isCoreRunner: isCoreRunner(a),
    /** In via the old role value only. Those rows cannot also hold a staff role
     *  until they are converted — which the toggle does on the way out. */
    isLegacy: isLegacyCoreRunner(a),
  };
}

export async function PUT(request: Request) {
  try {
    const { denied } = await requireAdminCaller(request);   // Q-187: changing גרעין membership (and the legacy role) is admin-only
    if (denied) return denied;

    const body = (await request.json().catch(() => ({}))) as {
      athleteId?: string;
      isCoreRunner?: boolean;
      /** false = add quietly, without the welcome push. */
      notify?: boolean;
      /** The sheet's own wording for the welcome push. */
      welcomeTitle?: string; welcomeBody?: string;
      /** Also send the open store order's push to this person (core-runner-add.ts). */
      podium?: boolean; podiumTitle?: string; podiumBody?: string;
    };
    if (!body.athleteId || typeof body.isCoreRunner !== 'boolean') {
      return NextResponse.json({ error: 'athleteId and isCoreRunner are required' }, { status: 400 });
    }

    const supabase = createServerClient();
    // One round trip, not three in a row (read the row, then write): the flag is written
    // directly, and turning it OFF also clears the legacy role in the same wave.
    //
    // ⚠️ TURNING IT OFF HAS TO CLEAR THE LEGACY ROLE TOO.
    //
    // isCoreRunner() is true on EITHER source, so on a row still carrying
    // role = 'core_runner' clearing only the flag leaves the person in the גרעין
    // — perks and badge unchanged — while the switch reads off. A control that
    // silently does nothing is worse than no control. 'runner' is the right landing
    // place: it is the default for a club member (see /api/admin/users), and only a
    // row that holds role='core_runner' is touched, so a staff role is never overwritten.
    // Switched on already: they were welcomed then. Not read = as a first time.
    const { data: was } = body.isCoreRunner
      ? await supabase.from('athletes').select('is_core_runner').eq('id', body.athleteId).maybeSingle() : { data: null };
    const already = (was as { is_core_runner?: boolean | null } | null)?.is_core_runner === true;
    const [flagRes, legacyRes] = await Promise.all([
      supabase.from('athletes').update({ is_core_runner: body.isCoreRunner }).eq('id', body.athleteId).select('id'),
      body.isCoreRunner
        ? Promise.resolve({ data: [] as Array<{ id: string }>, error: null })
        : supabase.from('athletes').update({ role: 'runner' }).eq('id', body.athleteId).eq('role', CORE_RUNNER_ROLE).select('id'),
    ]);
    const updateError = flagRes.error || legacyRes.error;
    if (updateError) {
      if (updateError.code === UNDEFINED_COLUMN) {
        return NextResponse.json(
          { error: 'migration-missing', detail: 'supabase/migrations/091_athlete_core_runner_flag.sql' },
          { status: 409 },
        );
      }
      throw updateError;
    }
    if (!flagRes.data?.length) return NextResponse.json({ error: 'not-found' }, { status: 404 });
    const clearingLegacy = (legacyRes.data?.length ?? 0) > 0;

    // NOT invalidating the session cache: this changes what the TARGET sees, not
    // the caller, and requireSession is memoised per token — so the athlete picks
    // it up within the cache TTL on their next request. Worth knowing when
    // testing on yourself: your own 🌰 will not appear on the very next tap.
    // Into the גרעין: one push, "ברוך/ה הבא/ה לגרעין", opening "הגרעין שלי" with the
    // welcome sheet (mockup core-perks, Ofer 10-21). Opt out per call with notify:false.
    let pushed = false;
    if (body.isCoreRunner && !already && body.notify !== false) {
      try {
        const [{ data: who }, { count }] = await Promise.all([
          supabase.from('athletes').select('name, gender').eq('id', body.athleteId).maybeSingle(),
          supabase.from('club_perks').select('id', { count: 'exact', head: true }).eq('active', true).eq('tier', 'core_runner'),
        ]);
        const w = who as { name?: string | null; gender?: string | null } | null;
        // The admin's own wording is sent as written; the default follows the runner's language.
        const r = await notifyAthlete({
          athleteId: body.athleteId, kind: 'core_welcome', url: '/dashboard/core?welcome=1', tag: 'core-welcome', category: 'achievements',
          copy: (locale) => {
            const def = welcomeCopy(w?.name, w?.gender, count ?? 0, locale);
            return { title: body.welcomeTitle?.trim().slice(0, 120) || def.title, body: body.welcomeBody?.trim().slice(0, 300) || def.body };
          },
        });
        pushed = (r.delivered ?? 0) > 0;
      } catch (err) {
        console.warn('core welcome push failed', errorCode(err));
      }
    }
    // The open store order, to this one person, when the sheet asked for it.
    let podiumSent = false;
    if (body.isCoreRunner && body.podium) {
      try {
        const open = await openCoreRound(supabase);
        const told = (open?.raw.notified_open_ids as string[] | null | undefined) ?? [];
        if (open && !(already && told.includes(body.athleteId))) {
          const r = await notifyAthlete({
            athleteId: body.athleteId, kind: 'podium_round', url: PODIUM_URL, tag: `podium-open-${open.round.id}`, category: 'news',
            copy: (locale) => {
              const def = openCopy(open.round, open.raw, locale);
              return { title: body.podiumTitle?.trim().slice(0, 120) || def.title, body: body.podiumBody?.trim().slice(0, 300) || def.body };
            },
            pushCopy: openPushCopy(open.round),
          });
          void r; podiumSent = true;
          if (!told.includes(body.athleteId)) await supabase.from('podium_rounds').update({ notified_open_ids: [...told, body.athleteId] }).eq('id', open.round.id);
        }
      } catch (err) { console.warn('core podium push failed', errorCode(err)); }
    }
    return NextResponse.json({ success: true, isCoreRunner: body.isCoreRunner, roleReset: clearingLegacy, pushed, podiumSent });
  } catch (error) {
    console.error('Failed to update core-runner flag:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
  }
}
