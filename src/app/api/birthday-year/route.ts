import { routeForViewer, seesFullRoute } from '@/lib/privacy/route-trim';
import { loadRouteAreas } from '@/lib/privacy/hidden-areas';
import { youthAthleteIds } from '@/lib/youth/world';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { israelToday } from '@/lib/utils';
import { legacyClosed, loadStory } from '@/lib/birthday-year/server';
import { defaultAccessDeps, storyAccess } from '@/lib/stories/access';
import { recentBirthday } from '@/lib/stories/schedule';
import { COACH_ID } from '@/lib/constants';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { readYearShareHidden } from '@/lib/share/mask-server';
import { pictureMoment } from '@/lib/share/picture-route';
import { publicYear } from '@/lib/result-approval/readers';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/birthday-year[?athleteId=][&preview=1]
 *
 * A birthday story, through THE STORIES GATE (lib/stories/access.ts): the caller's own
 * (the feed's entry card) or another member's (the club post's "צפו בשנה של…"), only
 * while storyGate('birthday') is open to the owner — and to the viewer — and inside the
 * person's display window. `{ story: null }` otherwise. An admin's `preview=1` (the prep
 * screen) looks outside the window, but never while the feature is 'off'. The old
 * `birthday_year_send` switch and per-story `published:true` open nothing any more.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const supabase = createServerClient();
  const isAdmin = caller.isSuperUser || hasRole(caller, 'admin');
  const params = new URL(request.url).searchParams;
  const asked = params.get('athleteId');
  const athleteId = asked || caller.athleteId;
  if (!athleteId) return NextResponse.json({ story: null });
  const forcePreview = isAdmin && !!asked && params.get('preview') === '1';
  try {
    const now = new Date();
    const today = israelToday(now);
    // Same as every per-athlete read: a pending or test account reads as not there, and a
    // test-account caller (App Review) sees no real member's story (name, birthday, route).
    if (await hiddenFromCaller(supabase, caller, athleteId)) return NextResponse.json({ story: null });
    const { data: a } = await supabase.from('athletes').select('birth_date').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
    const period = recentBirthday((a as { birth_date?: string | null } | null)?.birth_date, today, 31);
    const access = await storyAccess('birthday', { viewerId: caller.athleteId, ownerId: athleteId, isAdmin, period, now, forcePreview },
      defaultAccessDeps(supabase));
    if (!access.allowed) return NextResponse.json({ story: null });
    const story = await loadStory(supabase, athleteId, today, {
      preview: access.preview, lookbackDays: 31,
      viewer: { athleteId: caller.athleteId, isStaff: caller.isStaff || isAdmin, isSuperUser: caller.isSuperUser },
    });
    if (!story || (!access.preview && legacyClosed(story.config))) return NextResponse.json({ story: null });
    // `club_result_approval` (off = the same numbers): a teammate is not shown a best that waits for an admin.
    if (story.stats && !mayActFor(caller, athleteId)) {
      const shown = await publicYear(supabase, athleteId, story.stats);
      // The admin typed the run of the year's official time and name: without that run they go too.
      if (shown !== story.stats && !shown.moment) story.config = { ...story.config, momentSeconds: null, momentTitle: null };
      story.stats = shown;
      // A record and the run of the year are a time over a distance: without the pace they go, in the form above.
      if ((shown.bests?.length || shown.moment) && (await readYearShareHidden(supabase, athleteId, shown)).includes('pace')) {
        story.stats = { ...shown, bests: [], moment: null };
        story.config = { ...story.config, momentSeconds: null, momentTitle: null };
      }
    }
    // Start/finish privacy zone (lib/privacy/route-trim.ts): a teammate opening someone's
    // birthday story gets the run of the year minus its first/last 200 m.
    if (story.stats?.moment?.route) {
      const viewer = { athleteId: caller.athleteId, isStaff: caller.isStaff, isSuperUser: caller.isSuperUser };
      const runId = story.stats.moment.activityId;
      const [youth, areas] = await Promise.all([youthAthleteIds(supabase), loadRouteAreas(supabase, viewer, [{ id: runId, athleteId }])]);
      const shown = routeForViewer(story.stats.moment.route, viewer, athleteId, youth, areas.of(runId));
      const moment = shown ? { ...story.stats.moment, route: shown, ...(areas.on && !seesFullRoute(viewer, athleteId) ? { areaCut: true as const } : {}) } : null;
      // The runner and staff share its slides as pictures: with the switch on, the line is the picture's (lib/share/picture-route.ts).
      // A copy: the year's numbers are kept in memory (lib/birthday-year/server.ts), and one reader's line must not become the next one's.
      story.stats = { ...story.stats, moment: moment && seesFullRoute(viewer, athleteId) ? await pictureMoment(supabase, athleteId, moment) : moment };
    }
    const headline = access.instance?.custom_text?.headline || null;
    // The list is for the runner's own share sheet, and for an admin's. Without it the page leaves all of it off a picture.
    const forShare = isAdmin || caller.athleteId === athleteId ? { shareHidden: await readYearShareHidden(supabase, athleteId, story.stats) } : {};
    return NextResponse.json({ story: { ...story, ...forShare }, preview: access.preview, tester: access.tester, headline, viewingAs: !!caller.viewingAsBy });
  } catch (err) {
    console.error('birthday-year read failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read the year' }, { status: 500 });
  }
}
