import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { groupDisplayName } from '@/lib/utils';
import { paceLevelFromOffset } from '@/lib/groups/pace-level';
import { authError, requireSession } from '@/lib/auth-session';
import { hiddenTestAccountsFor, testAccountIds } from '@/lib/athletes/test-accounts';
import { applyView, neverLetIn, OPEN, waitingGuarded, waitingView, type WaitingView } from '@/lib/admin/not-let-in';
import type { SessionUser } from '@/lib/auth-session';
import { forYouthWorld, youthAthleteIds } from '@/lib/youth/world';
import { feedLevelsFor } from '@/lib/academy/feed-levels';
import { errorCode } from '@/lib/errors/swallowed';
import { GOAL_LINE_MAX, goalLine, packManageOn, refuseClubOnly, refusePackEdit, storedGoalLine } from '@/lib/groups/pack-manage-right';

const DEMO_COACH_ID = COACH_ID;

export const dynamic = 'force-dynamic';

// ── Why this is memoised, and why the window is so short ─────────────────────
// Half the app reads this on every page (Header, tab bar, profile, onboarding,
// leaderboards) and it was still ~390 ms warm even after the auth-blob fix
// below — three queries and a nested join, of which nearly all the wall clock
// is the Supabase round trip.
//
// The TTL is 10 s rather than the 30 s used for the tab matrix, because unlike
// that matrix this response is NOT only written by the handlers in this file.
// An athlete's group_id moves in a dozen other routes (athletes/update-group,
// admin/users, admin/registrations/approve, onboarding, public/signup, …), and
// the roster is part of what this returns. Rather than thread an invalidator
// through all of them and get it wrong the next time one is added, the window
// is kept short enough that a stale roster heals before anyone reads it twice.
// The writers in THIS file do clear it, since those are the edits somebody is
// watching the result of.
const MEMO_TTL_MS = 10_000;
type GroupsBody = { groups: Array<{ athletes: Array<{ id?: string; email: string | null }> }>; academyCount: number | null; garminUnread?: true };
const memo = new Map<string, { body: GroupsBody; testIds: Set<string>; waiting: Set<string>; goals: Map<string, string>; expires: number }>();

/** Called by this file's own POST/PUT/DELETE. */
function clearGroupsMemo(): void {
  memo.clear();
}

/**
 * Staff gate for the write handlers. GET needs a session but not staff — half the
 * app reads the group list (Header, tab bar, profile, leaderboards) and every one
 * of those callers is signed in.
 */
async function requireStaff(request: Request): Promise<{ denied: Response; user: null } | { denied: null; user: SessionUser }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth), user: null };
  if (!auth.user.isStaff) {
    return { denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }), user: null };
  }
  return { denied: null, user: auth.user };
}

/**
 * The response for THIS caller. The memo below is keyed by coach only, and used to
 * hold whichever caller's response came first: a staff read put every member's email
 * in it, and a runner reading within the TTL was served the address book; a runner
 * first and staff got blank emails. The memo now always holds the full body, and the
 * staff-only field is taken out here, on both the fresh and the cached path.
 */
type CallerView = { isStaff: boolean; athleteId?: string | null };

/**
 * Test accounts (migration 201 — the App Review account) are taken out of every roster for a
 * non-staff caller other than themselves, and a group whose every member is a test account
 * (the reviewer's private demo group) is not listed to anyone outside it. Staff see it all.
 */
function forCaller<B extends { groups: Array<{ athletes: Array<{ id?: string; email: string | null }> }> }>(
  body: B,
  caller: CallerView,
  testIds: Set<string> = new Set(),
): B {
  // Staff see the demo group, marked, so the planner's "packs 1-3" rule can leave it out
  // (lib/plans/pace-group `testOnly`). Same members rule as testOnlyGroupIds: removed don't count.
  if (caller.isStaff) {
    if (testIds.size === 0) return body;
    return {
      ...body,
      groups: body.groups.map((g) => {
        const members = (g.athletes as Array<{ id?: string; email: string | null; status?: string | null }>).filter((a) => a.status !== 'removed');
        return members.length > 0 && members.every((a) => !!a.id && testIds.has(a.id)) ? { ...g, testOnly: true } : g;
      }),
    };
  }
  const hidden = hiddenTestAccountsFor(testIds, caller);
  // A test-account caller (App Review, 01.12) sees only the demo group(s): groups whose every
  // member is a test account. No real group, no real member's name or avatar.
  const testCaller = !!caller.athleteId && testIds.has(caller.athleteId);
  const groups = body.groups.flatMap((g) => {
    const all = g.athletes;
    if (testCaller) {
      const demo = all.length > 0 && all.every((a) => !!a.id && testIds.has(a.id));
      return demo ? [{ ...g, athletes: all.map((a) => ({ ...a, email: null })) }] : [];
    }
    const athletes = all.filter((a) => !a.id || !hidden.has(a.id)).map((a) => ({ ...a, email: null }));
    const testOnly = all.length > 0 && all.every((a) => !!a.id && testIds.has(a.id));
    if (testOnly && !all.some((a) => a.id === caller.athleteId)) return [];
    if (athletes.length === all.length) return [{ ...g, athletes }];
    return [{ ...g, athletes, athleteCount: athletes.length, athlete_count: athletes.length }];
  });
  return { ...body, groups };
}

/**
 * Whoever was never let in, for THIS caller (lib/admin/not-let-in.ts; behind `waiting_names_guarded`, off = as it was).
 * Staff: that rule. A member, who does not see them on any other list: they are not there. Always on the copy that goes
 * out, last: the memo holds the full body, so one caller's answer is never another's. Nobody waits = nothing is read.
 */
async function forWaiting<B extends { groups: Array<{ athletes: Array<{ id?: string; email: string | null }> }> }>(
  db: ReturnType<typeof createServerClient>,
  body: B,
  caller: SessionUser,
  waiting: Set<string>,
): Promise<B> {
  if (![...waiting].some((id) => id !== caller.athleteId)) return body;
  let view: (id: string) => WaitingView = OPEN;
  if (caller.isStaff || caller.isSuperUser) view = await waitingView(db, caller);
  else if (await waitingGuarded(db)) view = (id) => (waiting.has(id) && id !== caller.athleteId ? 'gone' : 'open');
  if (view === OPEN) return body;
  return {
    ...body,
    groups: body.groups.map((g) => {
      const athletes = applyView(view, g.athletes, (a) => a.id ?? null);
      return athletes.length === g.athletes.length ? { ...g, athletes } : { ...g, athletes, athleteCount: athletes.length, athlete_count: athletes.length };
    }),
  };
}

/** The packs' goal lines, for the staff alone and while `pack_manage_right` is on. Never in the kept body. No line written = nothing is read. */
async function withGoalLines<B extends { groups: Array<object> }>(db: ReturnType<typeof createServerClient>, body: B, caller: CallerView, goals: Map<string, string>): Promise<B> {
  if (!goals.size || !caller.isStaff || !(await packManageOn(db).catch(() => false))) return body;
  return { ...body, groups: body.groups.map((g) => { const line = goals.get((g as { id?: string }).id ?? ''); return line ? { ...g, description: line } : g; }) };
}

// GET - List all groups for the coach with athlete details
export async function GET(request: Request) {
  try {
    // Was fully open, and the response embeds every athlete's name, email and
    // status — so the whole club roster was readable by anybody who knew the URL.
    // The one session-less caller (/join/onboard) reads /api/public/groups now.
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);

    const { searchParams } = new URL(request.url);
    const coachId = searchParams.get('coach_id') || DEMO_COACH_ID;

    // Keyed by coach: the id is caller-supplied, so one coach's roster must not
    // be served from another's entry. (In practice it is always the default.)
    const hit = memo.get(coachId);
    const supabase = createServerClient();
    // R5: `academyBands`, the feed's levels, for staff while the switch is on (never rejects). Asked beside the list, and added to
    // the copy that goes out, never to the memo.
    const levelsRead = feedLevelsFor(supabase, auth.user);
    const withLevels = async <B extends object>(out: B): Promise<B> => {
      const academyBands = await levelsRead;
      return academyBands ? { ...out, academyBands } : out;
    };
    if (hit && hit.expires > Date.now()) {
      const youth = auth.user.isStaff ? { ids: new Set<string>(), failed: false } : await youthAthleteIds(supabase);
      const out = await forWaiting(supabase, forYouthWorld(forCaller(hit.body, auth.user, hit.testIds), auth.user, youth), auth.user, hit.waiting);
      return NextResponse.json(await withLevels(await withGoalLines(supabase, out, auth.user, hit.goals)));
    }

    // `garmin_auth` / `strava_auth` are deliberately NOT selected here even
    // though the response needs their nullness. They are ~4 KB and ~0.25 KB of
    // encrypted text per athlete, so joining them made this one query 63.6 KB
    // and ~1040 ms against production — versus 3.7 KB and ~381 ms without them
    // (measured, warm, 3 runs each). All of it was thrown away one map() later
    // to produce two booleans. Since half the app reads this route on every
    // page (Header, tab bar, profile, onboarding, leaderboards), that was ~660
    // ms of dead latency on every screen in the app.
    //
    // The nullness comes from two id-only lookups instead, run in the same
    // Promise.all as the main query, so they cost no extra wall clock (~22 ids
    // each). PostgREST can't express `garmin_auth IS NOT NULL` as a projected
    // column, and the columns are encrypted TEXT rather than jsonb, so there is
    // no cheap sub-path to select either — a filtered id list is the whole
    // trick. The response shape is unchanged.
    //
    // The two lookups are club-wide rather than scoped to this coach's groups,
    // because scoping them would mean waiting for the group ids and giving up
    // the parallelism that makes them free. Only ids already present in the
    // response are ever looked up, so the extra rows are inert — but note that
    // PostgREST caps an unpaginated select at 1000 rows, so if the roster ever
    // passes ~1000 connected athletes these need scoping (or pagination).
    //
    // `!group_id` names the join: migration 125 adds athletes.pending_group_id,
    // a second FK into groups, and a bare `athletes(...)` embed is then ambiguous
    // (PostgREST PGRST201 → this route 500s, the whole group list gone).
    const testRead = testAccountIds(supabase);
    const [groupsRes, garminRes, stravaRes, academyRes] = await Promise.all([
      supabase
        .from('groups')
        .select(`
          id,
          name,
          pace_profile,
          created_at,
          athletes:athletes!group_id(id, name, email, status, approved, role, extra_roles, is_super_user, data_source, avatar_url)
        `)
        .eq('coach_id', coachId)
        .order('created_at', { ascending: true }),
      supabase.from('athletes').select('id').not('garmin_auth', 'is', null),
      supabase.from('athletes').select('id').not('strava_auth', 'is', null),
      // aae77577: "filtering the Feed to the academy shows Ofer even though he is
      // Group C". The filter was right — academy membership is the `is_academy`
      // flag, not a group — but exactly one athlete carried the flag, so the chip
      // meant "one person" and read as broken. The feed hides the chip until the
      // academy has members, and this is the count it hides on.
      //
      // It rides this route rather than /api/academy/* because the feed already
      // loads this one on every render and the extra lookup is id-only, inside the
      // same Promise.all — so it costs no wall clock (same trick as the two auth
      // lookups above). Ids and not a name: the response must not start listing
      // who is in the academy to a caller who only asked for the group list.
      supabase.from('athletes').select('id').eq('is_academy', true),
    ]);

    const { data: groups, error } = groupsRes;
    if (error) throw error;

    // A failure on either connection lookup does not fail the whole group list —
    // the badges it drives are advisory. `garminUnread` says that `hasGarmin: false`
    // is then "not known", not "not connected"; readers that don't know it are as before.
    const garminIds = new Set((garminRes.data || []).map((a: { id: string }) => a.id));
    const stravaIds = new Set((stravaRes.data || []).map((a: { id: string }) => a.id));

    const transformedGroups = groups?.map(group => {
      const paceProfile = group.pace_profile as any;
      const paceOffsetSeconds = typeof paceProfile === 'object' && paceProfile !== null
        ? (paceProfile.offsetSeconds ?? 0)
        : 0;

      // PUT keeps the stored level in sync with the offset whenever the
      // offset changes without an explicit override, so trusting the stored
      // value here is safe (and lets a deliberate override — same offset
      // bucket, different label — stick).
      const level: 'fast' | 'medium' | 'slow' = paceProfile?.level || paceLevelFromOffset(paceOffsetSeconds);

      const marathonGoal = paceProfile?.marathonGoal || '';

      // Booleans, so we never leak encrypted auth tokens to the client — and
      // now the tokens never leave the database either.
      const athletes = (Array.isArray(group.athletes) ? group.athletes : []).map((a: any) => ({
        id: a.id,
        name: a.name,
        // Staff only — removed for everyone else by forCaller() on the way out.
        // The screens that show an address (settings, the athletes list) are staff
        // screens; a runner's Header and tab bar want the group names, and were
        // being handed the club's whole address book to get them.
        email: a.email ?? null,
        status: a.status,
        hasGarmin: garminIds.has(a.id),
        hasStrava: stravaIds.has(a.id),
        dataSource: a.data_source || 'garmin',
      }));

      const displayName = groupDisplayName(group.name);

      return {
        id: group.id,
        name: displayName,
        paceOffsetSeconds,
        level,
        marathonGoal,
        athleteCount: athletes.length,
        athlete_count: athletes.length,
        athletes,
        createdAt: group.created_at,
      };
    });

    // `null`, not 0, when the lookup itself failed: the feed treats null as "show
    // the chip", i.e. the behaviour before aae77577. A failed count must not make a
    // working filter vanish — only a real, confident "nobody is in the academy"
    // should do that.
    const academyCount = academyRes.error ? null : (academyRes.data || []).length;

    const body: GroupsBody = { groups: transformedGroups || [], academyCount, ...(garminRes.error ? { garminUnread: true as const } : {}) };
    // Only a read that answered — the catch below is a 500, so there is no
    // empty-club response to memoise.
    const testIds = await testRead;
    // Who was never let in (never somebody on the staff): asked about per caller, never part of the kept body.
    const waiting = new Set((groups ?? []).flatMap((g) => (Array.isArray(g.athletes) ? g.athletes : []) as Array<{ id: string } & Parameters<typeof neverLetIn>[0]>)
      .filter(neverLetIn).map((a) => a.id));
    const goals = new Map((groups ?? []).flatMap((g) => { const line = storedGoalLine(g.pace_profile); return line ? [[g.id as string, line] as const] : []; }));
    // Nor one with a connection lookup that failed: the next reader asks again.
    if (!garminRes.error && !stravaRes.error) memo.set(coachId, { body, testIds, waiting, goals, expires: Date.now() + MEMO_TTL_MS });

    const youth = auth.user.isStaff ? { ids: new Set<string>(), failed: false } : await youthAthleteIds(supabase);
    const out = await forWaiting(supabase, forYouthWorld(forCaller(body, auth.user, testIds), auth.user, youth), auth.user, waiting);
    return NextResponse.json(await withLevels(await withGoalLines(supabase, out, auth.user, goals)));
  } catch (error) {
    console.error('Failed to fetch groups:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to fetch groups' },
      { status: 500 }
    );
  }
}

// POST - Create a new group
export async function POST(request: Request) {
  try {
    const { denied, user } = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const refused = await refuseClubOnly(supabase, user);
    if (refused) return NextResponse.json(refused.body, { status: refused.status });
    const body = await request.json();
    const { name, paceOffsetSeconds, level, marathonGoal } = body;

    if (!name) {
      return NextResponse.json(
        { error: 'Group name is required' },
        { status: 400 }
      );
    }

    // Store pace offset, level, and marathon goal in pace_profile as JSONB
    const offsetSeconds = paceOffsetSeconds ?? 0;
    const paceProfile = {
      offsetSeconds,
      level: level ?? paceLevelFromOffset(offsetSeconds),
      marathonGoal: marathonGoal || '',
    };

    const { data: group, error } = await supabase
      .from('groups')
      .insert({
        coach_id: DEMO_COACH_ID,
        name,
        pace_profile: paceProfile,
      })
      .select()
      .single();

    if (error) throw error;

    clearGroupsMemo();

    return NextResponse.json({ group });
  } catch (error) {
    console.error('Failed to create group:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to create group' },
      { status: 500 }
    );
  }
}

// PUT - Update a group
export async function PUT(request: Request) {
  try {
    const { denied, user } = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const body = await request.json();
    const { id, name, paceOffsetSeconds, level, marathonGoal, description } = body;

    if (!id) {
      return NextResponse.json(
        { error: 'Group ID is required' },
        { status: 400 }
      );
    }

    const fields = Object.entries({ name, paceOffsetSeconds, level, marathonGoal, description }).filter(([, v]) => v !== undefined).map(([k]) => k);
    const refused = await refusePackEdit(supabase, user, String(id), fields);
    if (refused) return NextResponse.json(refused.body, { status: refused.status });
    // The goal line belongs to `pack_manage_right`: with it off the field is not read, as before.
    const line = description !== undefined && await packManageOn(supabase);
    if (line && description !== null && typeof description !== 'string') {
      return NextResponse.json({ error: `description must be a line of up to ${GOAL_LINE_MAX} characters, or null`, code: 'bad_request' }, { status: 400 });
    }

    const updates: any = {};
    if (name !== undefined) updates.name = name;

    // Update pace_profile if offset, level, or marathonGoal is provided
    const paces = paceOffsetSeconds !== undefined || level !== undefined || marathonGoal !== undefined;
    if (paces || line) {
      // The stored pace_profile, to keep what was not sent. Not read = not saved: the rest would become an empty goal and pace 0.
      const { data: existing, error: notRead } = await supabase
        .from('groups')
        .select('pace_profile')
        .eq('id', id)
        .single();
      if (notRead) throw notRead;

      const existingProfile = (existing?.pace_profile as any) || {};
      const kept = storedGoalLine(existingProfile);
      const goal = line ? goalLine(description) : kept;
      const nextOffsetSeconds = paceOffsetSeconds ?? existingProfile.offsetSeconds ?? 0;

      // The goal line alone changes no pace. An edit of the paces writes its three fields and keeps the line, whatever the switch says.
      const { description: _was, ...rest } = existingProfile;
      if (!paces) updates.pace_profile = { ...rest, ...(goal ? { description: goal } : {}) };
      else updates.pace_profile = {
        ...(goal ? { description: goal } : {}),
        offsetSeconds: nextOffsetSeconds,
        // An explicit `level` always wins (deliberate override). Otherwise,
        // if the offset itself changed, recompute from the new offset rather
        // than carrying over a now-stale stored value — that carry-over is
        // exactly what let a group's badge disagree with its own offset
        // indefinitely after an edit.
        level: level ?? (paceOffsetSeconds !== undefined ? paceLevelFromOffset(nextOffsetSeconds) : existingProfile.level ?? 'medium'),
        marathonGoal: marathonGoal !== undefined ? marathonGoal : (existingProfile.marathonGoal || ''),
      };
    }

    const { data: group, error } = await supabase
      .from('groups')
      .update(updates)
      .eq('id', id)
      .eq('coach_id', DEMO_COACH_ID)
      .select()
      .single();

    if (error) throw error;

    clearGroupsMemo();

    return NextResponse.json({ group });
  } catch (error) {
    console.error('Failed to update group:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to update group' },
      { status: 500 }
    );
  }
}

// DELETE - Delete a group
export async function DELETE(request: Request) {
  try {
    const { denied, user } = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const refused = await refuseClubOnly(supabase, user);
    if (refused) return NextResponse.json(refused.body, { status: refused.status });
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Group ID is required' },
        { status: 400 }
      );
    }

    const { error } = await supabase
      .from('groups')
      .delete()
      .eq('id', id)
      .eq('coach_id', DEMO_COACH_ID);

    if (error) throw error;

    clearGroupsMemo();

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete group:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to delete group' },
      { status: 500 }
    );
  }
}
