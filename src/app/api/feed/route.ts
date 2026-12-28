import { NextResponse } from 'next/server';
import { withServerTiming } from '@/lib/perf/server-timing';
import { createServerClient } from '@/lib/supabase/server';
import { requireSession, authError } from '@/lib/auth-session';
import { FEED_SELECT, projectFeedItem, type FeedItem } from '@/lib/feed/project';
import { applyStrength, loadStrength, strengthActivityIds } from '@/lib/activities/strength-feed';
import { clampFeedLimit, encodeFeedCursor, feedCursorOrFilter, parseFeedCursor } from '@/lib/feed/pagination';
import { pendingAthleteIds, withoutPendingAuthors } from '@/lib/auth/pending-athletes';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { loadFeedContext } from '@/lib/feed/context';
import { blockedAuthorIds } from '@/lib/moderation/blocks';
import { packListFilter, parseSquadParam } from '@/lib/feed/squad-filter';
import { athletesInLevel, mayFilterByLevel } from '@/lib/academy/feed-levels';
import { internalErrorBody } from '@/lib/api-error';
import { oncePerMessage, visibleToViewer } from '@/lib/feed/audience';
import { withoutOnlyMeCards, type CardRow } from '@/lib/feed/only-me';
import { withRanTogether } from '@/lib/feed/group-runs';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** The feed item types a caller may ask for via `?types=`. Whitelisted rather
 *  than passed through, so the param can't be used to probe for other values. */
const FILTERABLE_TYPES = ['activity', 'post', 'achievement', 'announcement', 'new_plan'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** T106: a page the server-side filters emptied, with more behind it, is re-read from its own end at most
 *  this many times, so the client never gets `items: []` with a nextCursor (which read as "the feed is empty"). */
export const MAX_EXTRA_FEED_READS = 2;

/**
 * GET /api/feed?cursor=<occurredAt>,<id>&limit=20&types=announcement,post&squad=<groupId|academy|band:id|favorites|mine>
 *
 * The club feed: runs and member posts interleaved, newest first.
 *
 * Keyset (not offset) pagination on (occurred_at DESC, id DESC) — matching
 * idx_feed_items_occurred. Offset pagination would skip or duplicate items whenever a
 * new run syncs mid-scroll, which on an active club feed is constantly.
 *
 * `types` is an optional comma-separated filter. It exists for the Profile
 * screen's עידכונים deck, which needs the latest *announcements* only — reading
 * the first page of the whole feed and filtering client-side would silently show
 * nothing whenever the newest 20 items happen to be runs, which on an active
 * club is most of the time. Unknown values are dropped; a `types` that names
 * nothing valid is treated as absent rather than as "match none", so a typo
 * degrades to the full feed instead of an unexplained empty screen.
 */
async function handleGET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);

  try {
    const { searchParams } = new URL(request.url);
    const limit = clampFeedLimit(searchParams.get('limit'));

    const types = (searchParams.get('types') || '')
      .split(',')
      .map((t) => t.trim())
      .filter((t) => FILTERABLE_TYPES.includes(t));

    let parsedCursor;
    try {
      parsedCursor = parseFeedCursor(searchParams.get('cursor'));
    } catch {
      return NextResponse.json({ error: 'Invalid cursor' }, { status: 400 });
    }

    const supabase = createServerClient();
    // Who is still waiting for approval, and who is a test account, depend on
    // neither the squad nor the page — so both go out now, overlapping the squad
    // lookup AND the page read instead of only the latter. Neither ever rejects
    // (a failed read is an empty set), so an early return below leaves nothing dangling.
    const pendingRead = pendingAthleteIds(supabase);
    const testRead = testAccountIds(supabase);
    const blockedRead = blockedAuthorIds(supabase, auth.user.athleteId);

    // Squad narrowing (373ebe89). Server-side for the same reason `types` is: a
    // page of 20 that happens to be all Group A runs would come back empty after
    // client-side filtering, and on this club's feed that is most mornings.
    //
    // Resolved to a list of athlete ids rather than joined through
    // `athletes.group_id` in the select, because PostgREST cannot filter the
    // OUTER rows on an embedded resource without turning the embed into an inner
    // join — which would also drop every announcement and every post whose author
    // row is missing, silently changing what "the feed" means for the unfiltered
    // case. Two dozen ids is a cheap `in`.
    const squad = parseSquadParam(searchParams.get('squad'));
    // One athlete's own items — the profile's Activity tab, on your profile and on
    // a teammate's. Takes precedence over `squad`. No extra gate: it can only
    // NARROW what the club feed already shows this caller, and the pending-author
    // filter below still applies, so a runner the club hasn't approved yet stays
    // invisible here exactly as they are on the feed.
    const athleteParam = searchParams.get('athlete');
    if (athleteParam && !UUID_RE.test(athleteParam)) {
      return NextResponse.json({ error: 'Invalid athlete' }, { status: 400 });
    }
    let squadAuthorIds: string[] | null = athleteParam ? [athleteParam] : null;
    // `?squad=<pack>`: the messages sent to that pack belong to its list too (packListFilter).
    const packId = !athleteParam && squad?.kind === 'group' ? squad.groupId : null;
    if (athleteParam) {
      // handled above
    } else if (squad?.kind === 'mine') {
      // From the session, like favourites: only ever the caller themselves.
      if (!auth.user.athleteId) return NextResponse.json({ items: [], nextCursor: null });
      squadAuthorIds = [auth.user.athleteId];
    } else if (squad?.kind === 'favorites') {
      // ff8d932e. Resolved from the SESSION, never from the query string: the
      // same `?squad=favorites` means a different set of athletes for every
      // caller, and the list is private to its owner. A caller with no athlete
      // row has no list, which is the same answer as an empty list.
      const { data: favorites, error: favoritesError } = auth.user.athleteId
        ? await supabase
            .from('athlete_favorites')
            .select('favorite_athlete_id')
            .eq('athlete_id', auth.user.athleteId)
        : { data: [], error: null };
      if (favoritesError) throw favoritesError;
      squadAuthorIds = (favorites || []).map((f: { favorite_athlete_id: string }) => f.favorite_athlete_id);
      if (squadAuthorIds.length === 0) return NextResponse.json({ items: [], nextCursor: null });
    } else if (squad?.kind === 'band') {
      // R5: one academy level, for staff while the switch is on. Anybody else is refused, never handed the whole club under
      // a level's name. Only the authors are picked here: every visibility rule below runs as on any page.
      if (!(await mayFilterByLevel(supabase, auth.user))) return NextResponse.json({ error: 'Staff access required', code: 'forbidden' }, { status: 403 });
      squadAuthorIds = await athletesInLevel(supabase, squad.bandId);
      if (squadAuthorIds.length === 0) return NextResponse.json({ items: [], nextCursor: null });
    } else if (squad) {
      const scope = supabase.from('athletes').select('id');
      const { data: members, error: membersError } =
        squad.kind === 'academy' ? await scope.eq('is_academy', true) : await scope.eq('group_id', squad.groupId);
      if (membersError) throw membersError;
      squadAuthorIds = (members || []).map((m: { id: string }) => m.id);
      // A real squad that nobody is in: "nobody there has posted" is the true
      // answer, and an empty `in()` is not something to hand PostgREST. A pack with
      // no runners can still have been written to, so it is asked.
      if (squadAuthorIds.length === 0 && !packId) return NextResponse.json({ items: [], nextCursor: null });
    }

    // App Review (01.12): a test-account caller reads only itself + its demo group. Known only once
    // the test ids are in, so it doesn't hold up a real member's page: their query goes out now and
    // a test caller's is re-asked below, narrowed IN the query (a page of 20 real runs filtered to
    // nothing would read as an empty club), and without author-less club posts.
    // Handed the two reads already on their way, so neither is made twice and the youth read doesn't wait for them.
    const visRead = callerVisibility(supabase, auth.user, testRead, pendingRead);
    visRead.catch(() => {});
    const pageQuery = (authors: string[] | null, cursor: typeof parsedCursor = parsedCursor, pack: string | null = null) => {
      let q = supabase
        .from('feed_items')
        .select(FEED_SELECT)
        .is('deleted_at', null)
        .order('occurred_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit + 1); // one extra row tells us whether more pages exist

      if (types.length > 0) q = q.in('type', types);
      // A second `or` (the cursor's, below) is a condition of its own: PostgREST ANDs them.
      if (pack) q = q.or(packListFilter(pack, authors ?? []));
      else if (authors) q = q.in('author_athlete_id', authors);

      // Cursor is "<iso timestamp>,<uuid>": strictly-after in the composite sort order.
      // Both parts are validated by parseFeedCursor before they reach this filter string.
      if (cursor) {
        const orFilter = feedCursorOrFilter(cursor);
        q = orFilter ? q.or(orFilter) : q.lt('occurred_at', cursor.time);
      }
      return q;
    };
    // Sent now (a builder only runs when awaited), so the test-id read overlaps it.
    const firstRead = Promise.resolve(pageQuery(squadAuthorIds, parsedCursor, packId));
    firstRead.catch(() => {});
    let pageRead = firstRead;
    let pageAuthors = squadAuthorIds;
    let pagePack = packId;
    const vis = await visRead;
    // Who this caller may see was not read. A page with only their own runs would say that the club did nothing, and the app
    // saves it over the last good one. Their own list (the profile, the week) is whole either way.
    const onlyOwn = !!squadAuthorIds && !packId && squadAuthorIds.every((id) => id === auth.user.athleteId);
    if (vis.unread && !onlyOwn) throw new Error('feed: who the caller may see was not read');
    if (vis.scope) {
      const allowed = vis.scope.athleteIds;
      const narrowed = (squadAuthorIds ?? [...allowed]).filter((id) => allowed.has(id));
      if (narrowed.length === 0) return NextResponse.json({ items: [], nextCursor: null });
      pageAuthors = narrowed;
      pagePack = null; // a closed world reads no author-less post, here as in the club feed
      pageRead = Promise.resolve(pageQuery(narrowed));
    }

    // Who is still waiting for approval doesn't depend on the page, so it is asked
    // alongside it rather than after it: one function↔DB round trip (~225 ms to
    // Tokyo) less on the request the first card waits for. pendingAthleteIds never
    // rejects (a failed read is an empty set).
    let hidden: Set<string> | null = null;
    let raw: Record<string, unknown>[] = [];
    let hasMore = false;
    let page: typeof raw = [];
    for (let extraReads = 0; ; extraReads++) {
      const { data: rows, error } = await pageRead;
      if (error) throw error;

      raw = ((rows || []) as unknown as Record<string, unknown>[]).slice(0, limit);
      hasMore = (rows || []).length > limit;
      if (!hidden) {
        // A runner the club hasn't approved yet stays out of everyone's feed but
        // their own (#77). Filtered after the slice so the cursor still walks the
        // raw order — a page may come back short, never skipped.
        // A copy: the read is shared with the visibility gate above.
        const pending = new Set(await pendingRead);
        if (auth.user.athleteId) pending.delete(auth.user.athleteId);
        // Test accounts (migration 201): hidden from other members, visible to
        // themselves and staff — dropped through the same filter as pending authors.
        // A test-account caller: everyone outside its demo group (already narrowed in the query).
        for (const id of vis.hidden) pending.add(id);
        // Members this viewer blocked (migration 203) — fails open to nobody.
        for (const id of await blockedRead) pending.add(id);
        hidden = pending;
      }
      // A birthday set to "circle only" (story_instances.placement, 162) lives on the circles, not in the list.
      page = (withoutPendingAuthors(raw as { author_athlete_id?: string | null }[], hidden) as typeof raw)
        .filter((r) => !((r as { payload?: { circleOnly?: unknown } | null }).payload?.circleOnly))
        // T121: a pack's post (payload.audienceGroupId) only for that pack, staff and its author (lib/feed/audience.ts).
        .filter((r) => visibleToViewer(r as { payload?: unknown; author_athlete_id?: string | null }, auth.user));
      // FU1: staff read every pack's copy of a message sent to several packs — show it once.
      page = oncePerMessage(page as Array<{ payload?: unknown; body?: unknown; occurred_at?: unknown }>, auth.user) as typeof raw;
      page = (await withoutOnlyMeCards(supabase, auth.user, page as CardRow[])) as typeof raw; // `only_me_everywhere` (off)

      // T106: every row of this page was filtered out but more exist — an empty page with a nextCursor reads
      // as "nothing here" on the client. Re-read from this page's end, at most MAX_EXTRA_FEED_READS times;
      // past that the client gets the empty page and its cursor, and keeps paging as before.
      const end = raw[raw.length - 1] as { occurred_at: string; id: string } | undefined;
      if (page.length > 0 || !hasMore || !end || extraReads >= MAX_EXTRA_FEED_READS) break;
      pageRead = Promise.resolve(pageQuery(pageAuthors, parseFeedCursor(encodeFeedCursor(end)), pagePack));
    }
    // Strength cards' reads (the viewer's strength_training flag, then the cards' columns) need
    // only the page's activity ids, so they start now and run beside loadFeedContext below
    // instead of after it. Awaited (errors and all) where the cards are applied; the no-op
    // catch only keeps a rejection from being "unhandled" while loadFeedContext runs.
    const strengthReads = loadStrength(supabase, strengthActivityIds(page), auth.user.athleteId ?? null);
    strengthReads.catch(() => {});

    // Likes, comment previews and plan verdicts for the whole page — see
    // lib/feed/context.ts, which the single-item route uses too so a card opened
    // from a notification carries the same state as the same card in the feed.
    // The hidden interactors are this request's own gate (`vis`, same function and viewer as
    // hiddenInteractorsFor; empty for staff either way): passed in rather than read again.
    const ctx = await loadFeedContext(supabase, page, {
      athleteId: auth.user.athleteId,
      isStaff: auth.user.isStaff,
    }, { hidden: auth.user.isStaff ? new Set<string>() : vis.hidden, blocked: blockedRead });

    // Strength cards (flag strength_training): dropped for a viewer without it, counts only for one with it.
    const strength = await strengthReads;
    const shown: FeedItem[] = applyStrength(page.map((row) => projectFeedItem(row, ctx)), strength.viewerHasFlag, strength.setsById, strength.extrasById);
    // #236: who else ran each run, from this page's own cards only (lib/feed/group-runs.ts).
    const items = withRanTogether(shown, auth.user.athleteId ?? null);

    const last = raw[raw.length - 1] as { occurred_at: string; id: string } | undefined;
    const nextCursor = hasMore && last ? encodeFeedCursor(last) : null;

    // `routesCut`: made with `route_area_cut` on. The browser keeps it with the page it saves (lib/feed/feed-cache.ts). Off: not sent.
    return NextResponse.json({ items, nextCursor, ...(ctx.routeAreas?.on ? { routesCut: true } : {}) });
  } catch (err: unknown) {
    console.error('Feed fetch error:', errorCode(err));
    // Fixed body: the raw error (a PostgREST message, a column name) never reaches the client.
    return NextResponse.json(internalErrorBody('Failed to load feed'), { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
