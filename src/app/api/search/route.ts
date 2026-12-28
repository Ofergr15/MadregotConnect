import { hiddenEventIds } from '@/lib/events/server';
import { cancelledEvents, cancelledForShow } from '@/lib/events/cancelled';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isCoreRunner } from '@/lib/core-runner';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { containsPattern, quoteFilterValue } from '@/lib/db/like';
import { textMatches } from '@/lib/search/match';
import { quoteSearch } from '@/lib/search/quotes';
import { findByName } from '@/lib/search/roster';
import { unlistedFor } from '@/lib/search/unlisted';
import { STORE_OPEN } from '@/lib/nav-items';
import { listPhotoFolders, signedImageUrl, THUMB, type PhotoFolder } from '@/lib/photos/drive-browse';
import { mirroredUrls } from '@/lib/photos/mirror';
import { withoutYouthTagged, youthTaggedPhotoIds } from '@/lib/photos/youth-guard';
import { israelToday } from '@/lib/utils';
import { EMPTY_RUNS, searchRuns } from '@/lib/search/runs';

import { runsToLeaveOut } from '@/lib/feed/private-run';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { errorCode } from '@/lib/errors/swallowed';
export const dynamic = 'force-dynamic';

const MIN_QUERY_LENGTH = 2;
const RESULT_LIMIT = 8;
const MAX_NAME_QUERY = 100;

// GET /api/search?q=<query>
// Roadmap #17 — In-App Global Search. Members, events, plus the actual
// content inside Store and Benefits (product/perk names) — not just the
// section names, which the client-side "sections" category already covers.
//
// The old note here said feed posts were excluded because they "require a real
// Supabase JWT the way member/event/store/perk data doesn't". That was the bug,
// not the design: the members category is a name-prefix lookup over the whole
// active roster, which made this the easiest way to enumerate the club without
// an account. It's session-gated now, so adding feed posts is no longer a
// different auth model — just more categories.
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim();
    const supabase = createServerClient();
    // Who this caller may see: test accounts hidden from members; for a test-account caller (App
    // Review, 01.12) everyone outside its demo group, and no photo albums (real faces).
    const visRead = callerVisibility(supabase, caller);
    visRead.catch(() => {});
    // `?start=1`: what the screen shows before anything is typed (mockup search-mockup.html,
    // Ofer 2026-10-19) — the caller's pack, the next races, the newest photo albums.
    if (searchParams.get('start')) return NextResponse.json(await startOf(supabase, caller, (await visRead).hidden, !!(await visRead).scope));
    if (q.length < MIN_QUERY_LENGTH) {
      return NextResponse.json({ members: [], events: [], products: [], perks: [], albums: [], runs: EMPTY_RUNS });
    }

    // `?part=people`: the names alone, so they don't wait for the photo albums (Drive, up to 2.5s)
    // and the runs. `part` in the answer tells the app that this is not the whole search.
    const membersP = findMembers(supabase, q, caller, visRead);
    if (searchParams.get('part') === 'people') return NextResponse.json({ part: 'people', members: await membersP });
    membersP.catch(() => {});

    // `pattern` for the single-column helpers, `filterPattern` for the `.or()`
    // strings — see src/lib/db/like.ts for why they differ. Typing a comma used
    // to 400 the whole request; typing `_` used to match any character.
    const pattern = containsPattern(q);
    const filterPattern = quoteFilterValue(pattern);

    // Mirrors GET /api/perks's tier gate exactly — a core_runner-tier perk must
    // stay invisible to everyone else, including via search. Same fix, too: the
    // tier is the CALLER's own, not that of whatever id they sent. Reads the
    // גרעין FLAG (migration 091), so it agrees with /api/perks for a coach who is
    // also a core runner; if you change one of these gates, change both.
    // isCoreRunner(caller) rather than caller.isCoreRunner: the predicate also
    // reads the legacy `role = 'core_runner'`, so the entitlement survives any
    // caller shape that carries the role but not the flag.
    const seesCoreTier = isCoreRunner(caller) || caller.isStaff || caller.isSuperUser;

    let perksQuery = supabase
      .from('club_perks')
      .select('id, sponsor_name, title_he, title_en, image_url')
      .eq('active', true)
      .or(`title_he.ilike.${filterPattern},title_en.ilike.${filterPattern},sponsor_name.ilike.${filterPattern}`)
      .limit(RESULT_LIMIT);
    if (!seesCoreTier) perksQuery = perksQuery.eq('tier', 'all');

    // Everything at once: the photo folders (Drive, up to 2.5s cold), the runs and the
    // packs don't wait for the roster, and the roster doesn't wait for them.
    const albumsP = foldersInTime().then((list) => albumRows(supabase, caller, list
      .filter((f) => hasMedia(f) && textMatches(q, f.title, f.name))
      .slice(0, RESULT_LIMIT)));
    const runsP = searchRuns(supabase, q, caller);
    // The hidden events depend on nothing either: they go out with the batch below (R22 G2).
    const hiddenEventsP = hiddenEventIds(supabase);
    hiddenEventsP.catch(() => {});
    const offP = cancelledForShow(() => cancelledEvents(supabase));
    const eventText = quoteSearch(q);
    const eventPattern = quoteFilterValue(eventText.pattern);
    const [eventsRes, productsRes, perksRes] = await Promise.all([
      supabase
        .from('events')
        .select('id, name, kind, date, location')
        .or(`name.ilike.${eventPattern},location.ilike.${eventPattern}`)
        .order('date', { ascending: false })
        .limit(eventText.marks ? RESULT_LIMIT * 5 : RESULT_LIMIT),
      // Products only while the store is offered (STORE_OPEN): hidden since 2026-10-19.
      !STORE_OPEN ? Promise.resolve({ data: [], error: null }) : supabase
        .from('store_products')
        .select('id, name_he, name_en, price, image_url')
        .eq('active', true)
        .or(`name_he.ilike.${filterPattern},name_en.ilike.${filterPattern}`)
        .limit(RESULT_LIMIT),
      perksQuery,
    ]);

    // events (migration 055) may not be applied in every environment —
    // degrade to no event results rather than failing the whole search.
    const [hiddenEvents, off] = await Promise.all([hiddenEventsP, offP]);
    const found = ((eventsRes.error ? [] : eventsRes.data) || []).filter((e: { name: string; location: string | null }) => eventText.keeps(e.name, e.location)).slice(0, RESULT_LIMIT);
    const events = found.filter((e: { id: string }) => !hiddenEvents.has(e.id)).map(
      (e: { id: string; name: string; kind: string; date: string; location: string }) => ({
        id: e.id,
        name: e.name,
        kind: e.kind,
        date: e.date,
        location: e.location,
        ...(off.has(e.id) && { cancelled: true }),
      }),
    );

    // store_products/club_perks (migrations 064/066) may not be applied in
    // every environment — degrade to no results rather than failing search.
    const products = (productsRes.error ? [] : productsRes.data || []).map(
      (p: { id: string; name_he: string; name_en: string; price: number; image_url: string | null }) => ({
        id: p.id,
        nameHe: p.name_he,
        nameEn: p.name_en,
        price: p.price,
        imageUrl: p.image_url,
      }),
    );

    const perks = (perksRes.error ? [] : perksRes.data || []).map(
      (p: { id: string; sponsor_name: string; title_he: string; title_en: string; image_url: string | null }) => ({
        id: p.id,
        sponsorName: p.sponsor_name,
        titleHe: p.title_he,
        titleEn: p.title_en,
        imageUrl: p.image_url,
      }),
    );

    const [members, albums, runs] = await Promise.all([membersP, albumsP, runsP]);
    return NextResponse.json({ members, events, products, perks, albums: (await visRead).scope ? [] : albums, runs });
  } catch (error) {
    console.error('Search failed:', errorCode(error));
    return NextResponse.json({ error: 'Search failed' }, { status: 500 });
  }
}

type Db = ReturnType<typeof createServerClient>;

// The members whose name answers, as far as this caller may see them.
async function findMembers(supabase: Db, q: string, caller: Parameters<typeof runsToLeaveOut>[1], visRead: ReturnType<typeof callerVisibility>) {
  // The pack names go out with the roster, not behind it (R22 G2). Promise.resolve starts the lazy query builder now; a
  // bare builder only runs when awaited.
  const groupsP = Promise.resolve(supabase.from('groups').select('id, name'));
  groupsP.catch(() => {});
  // No member's name is this long: a page of text is not compared with the whole club.
  if (q.length > MAX_NAME_QUERY) return [];
  // The names that answer, in Hebrew or in Latin letters, the closest first (lib/search/rank.ts), and only then the cut
  // to 8.
  // Whoever asked not to be found is taken out with the test accounts, before anybody is ranked or counted.
  const visible = Promise.all([visRead, unlistedFor(supabase, caller)]).then(([{ hidden }, unlisted]) => ({ hidden: { has: (id: string) => hidden.has(id) || unlisted.has(id) } }));
  const matched = await findByName(supabase, q, visible, RESULT_LIMIT);
  // What you can do with the person (mockup search-proposal, "אלון"): their pack and their
  // last run, for the top match's quick links.
  const [lastRuns, groupNames] = await Promise.all([
    matched.length ? supabase.from('athlete_activities').select('id, athlete_id, start_time').or(RUNS_ONLY_OR).in('athlete_id', matched.slice(0, 3).map((m) => m.id))
      .order('start_time', { ascending: false }).limit(30) : Promise.resolve({ data: [] }),
    groupsP,
  ]);
  const lastRunOf = new Map<string, string>();
  const recent = (lastRuns.data || []) as Array<{ id: string; athlete_id: string }>;
  // A teammate's run marked "רק אני" is not their "last run" here.
  const leftOut = await runsToLeaveOut(supabase, caller, recent);
  for (const r of recent) if (!leftOut.has(r.id) && !lastRunOf.has(r.athlete_id)) lastRunOf.set(r.athlete_id, r.id);
  const groupName = new Map(((groupNames.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
  return matched.map((a) => ({
    id: a.id,
    name: a.name,
    avatarUrl: a.avatar_url || null,
    pack: a.group_id ? groupName.get(a.group_id) ?? null : null,
    lastRunId: lastRunOf.get(a.id) ?? null,
  }));
}

/**
 * The photo folders, or none if Drive is slow: the listing is cached for ten minutes
 * (lib/photos/drive-browse.ts) but a cold one takes ~12s, and search must not wait on it.
 */
async function foldersInTime(ms = 2500): Promise<PhotoFolder[]> {
  const list = listPhotoFolders().catch(() => null);
  const late = new Promise<null>((r) => setTimeout(() => r(null), ms));
  return (await Promise.race([list, late])) ?? [];
}

/*
 * QA #6 ("13.11" read "0 תמונות"): that folder holds 60 videos and no photos. The library
 * keeps video-only folders (drive-browse assemble), so search keeps them too, as the
 * photos screen does, and sends `videos` so the row says "60 סרטונים", never "0 photos".
 * A folder with neither is left out.
 */
const hasMedia = (f: Pick<PhotoFolder, 'count' | 'videos'>) => f.count > 0 || (f.videos ?? 0) > 0;
type Viewer = { athleteId?: string | null; isStaff?: boolean };

// The cover is the album's first photo without a U21 runner tagged in it, as in photos/browse
// (lib/photos/youth-guard.ts). A failed check sends the album with no cover, never a minor's photo.
async function albumRows(supabase: Db, viewer: Viewer, folders: PhotoFolder[]) {
  const hidden = await youthTaggedPhotoIds(supabase as never, viewer, folders.flatMap((f) => f.covers)).catch(() => 'all' as const);
  const coverOf = new Map(folders.map((f) => [f.id, withoutYouthTagged(f.covers, (id) => id, hidden)[0]]));
  const m = await mirroredUrls([...coverOf.values()].filter(Boolean)).catch(() => null);
  return folders.map((f) => {
    const cover = coverOf.get(f.id);
    return {
      id: f.id,
      title: f.title || f.name,
      date: f.date,
      count: f.count,
      videos: f.videos ?? 0,
      cover: cover ? m?.thumb[cover] ?? signedImageUrl(cover, THUMB) : null,
    };
  });
}

/** Before typing: the caller's pack, the next three races, the three newest albums. */
async function startOf(supabase: Db, viewer: Viewer, hiddenTest: Set<string> = new Set(), noAlbums = false) {
  const today = israelToday();
  const athleteId = viewer.athleteId;
  const { data: me } = athleteId
    ? await supabase.from('athletes').select('group_id').eq('id', athleteId).maybeSingle()
    : { data: null };
  const groupId = (me as { group_id?: string | null } | null)?.group_id ?? null;
  const [packRes, groupRes, racesRes, folders] = await Promise.all([
    groupId
      ? supabase.from('athletes').select('id, name, avatar_url').eq('group_id', groupId).eq('status', 'active').neq('id', athleteId as string).order('name').limit(30)
      : Promise.resolve({ data: [], error: null }),
    groupId ? supabase.from('groups').select('name').eq('id', groupId).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('events').select('id, name, kind, date, location').eq('kind', 'race').gte('date', today).order('date').limit(3),
    foldersInTime(),
  ]);
  const [hiddenRaces, off] = await Promise.all([hiddenEventIds(supabase), cancelledForShow(() => cancelledEvents(supabase))]);
  return {
    pack: ((packRes.error ? [] : packRes.data) || []).filter((a: { id: string }) => !hiddenTest.has(a.id)).map((a: { id: string; name: string; avatar_url: string | null }) => ({ id: a.id, name: a.name, avatarUrl: a.avatar_url })),
    packName: (groupRes.data as { name?: string } | null)?.name ?? null,
    races: ((racesRes.error ? [] : racesRes.data) || []).filter((e: { id: string }) => !hiddenRaces.has(e.id) && !off.has(e.id)) as Array<{ id: string; name: string; kind: string; date: string; location: string }>,
    // The pinned folder leads the photos home; here it is the newest that matter.
    albums: noAlbums ? [] : await albumRows(supabase, viewer, folders.filter((f) => !f.pinned && hasMedia(f)).slice(0, 3)),
    today,
  };
}


