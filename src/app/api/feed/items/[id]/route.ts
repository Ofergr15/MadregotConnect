import { routeForViewer } from '@/lib/privacy/route-trim';
import { loadPictureLine } from '@/lib/share/picture-route';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { strengthForFeed } from '@/lib/activities/strength-feed';
import { NextResponse } from 'next/server';
import { apiError, errorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthlete, requireSession, authError } from '@/lib/auth-session';
import { FEED_SELECT, projectFeedItem, toRoute } from '@/lib/feed/project';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { isTestCaller } from '@/lib/athletes/test-caller-scope';
import { loadFeedContext } from '@/lib/feed/context';
import { sanitizeMediaList, storedMediaEntry } from '@/lib/feed/media';
import { internalErrorBody } from '@/lib/api-error';
import { visibleToViewer } from '@/lib/feed/audience';
import { onlyMeOn, withoutOnlyMeCards, type CardRow } from '@/lib/feed/only-me';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';
import { forgetEveningRun } from '@/lib/evening-map/store';

export const dynamic = 'force-dynamic';

/**
 * Who sees this post, told to its author only: the editor must show it and not reset it. `hiddenChangeKnown`: this server takes
 * `hiddenChange` (PATCH below), so a client reads it here before it sends one. `visibilityEnforced` beside it while
 * `only_me_everywhere` is on (lib/feed/only-me); absent while it is off.
 */
const withVisibility = async <T extends object>(db: ReturnType<typeof createServerClient>, item: T, row: unknown, viewerId: string | null | undefined) => {
  const r = row as { author_athlete_id?: string | null; visibility?: string };
  if (!viewerId || r.author_athlete_id !== viewerId) return item;
  return { ...item, visibility: r.visibility, hiddenChangeKnown: true as const, ...((await onlyMeOn(db)) && { visibilityEnforced: true as const }) };
};

/** The run's whole stored track. */
async function readTrack(supabase: ReturnType<typeof createServerClient>, activityId: string): Promise<Array<{ lat: number; lng: number }>> {
  const { data: gps } = await supabase.from('athlete_activities').select('gps_points').eq('id', activityId).maybeSingle();
  const pts = Array.isArray(gps?.gps_points) ? (gps.gps_points as Array<{ lat?: unknown; lng?: unknown }>) : [];
  return pts.filter((p): p is { lat: number; lng: number } => typeof p?.lat === 'number' && typeof p?.lng === 'number')
    .map(p => ({ lat: p.lat, lng: p.lng }));
}

const ItemPatchBody = z.looseObject({ body: z.string().nullish() });

const MAX_BODY_LENGTH = 5000;
const MAX_IMAGES = 4;

// What the "Hidden Details" chips in the activity sync editor can toggle. Stored
// as payload.hiddenFields and enforced in lib/feed/project.ts's maskHiddenStats,
// which blanks the matching FeedActivity fields so a hidden stat never leaves the
// server. Keep this list and that one identical.
const HIDDEN_FIELDS = ['calories', 'heart_rate', 'pace', 'power', 'weights'] as const;
type HiddenField = (typeof HIDDEN_FIELDS)[number];
function isHiddenField(v: unknown): v is HiddenField {
  return typeof v === 'string' && (HIDDEN_FIELDS as readonly string[]).includes(v);
}

type HiddenChange = { hide: HiddenField[]; show: HiddenField[] };
/** `hiddenChange` as it was sent: lists of the values above, at least one of them, none both hidden and shown. Null = not that. */
function readHiddenChange(raw: unknown): HiddenChange | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { hide = [], show = [] } = raw as { hide?: unknown; show?: unknown };
  if (!Array.isArray(hide) || !Array.isArray(show) || !hide.every(isHiddenField) || !show.every(isHiddenField)) return null;
  return hide.length + show.length > 0 && !hide.some((v) => show.includes(v)) ? { hide, show } : null;
}
type Payload = Record<string, unknown> | null;
const storedHidden = (payload: Payload): unknown[] => (Array.isArray(payload?.hiddenFields) ? payload.hiddenFields : []);
/** The change on the list as it is stored. A value this server does not know stays. */
// Pace is no longer hideable (31.12.2026): a request to hide or show it changes nothing. A 'pace' already stored stays: it is the pack's
// "hide my result" mark (lib/packs/run-pace), which the pack view and the records still read; the feed ignores it.
const changedHidden = (payload: Payload, { hide, show }: HiddenChange): unknown[] =>
  [...new Set([...storedHidden(payload).filter((v) => v === 'pace' || !(show as unknown[]).includes(v)), ...hide.filter((v) => v !== 'pace')])];

const MAX_ACTIVITY_NAME_LENGTH = 80;
const MAX_TAG_LENGTH = 24;

/**
 * GET /api/feed/items/[id]?by=activity
 *
 * Fetch a single feed item. By default `id` is a feed_items.id. Pass
 * `?by=activity` to resolve it as an athlete_activities.id instead — the
 * activity-sync editor only has the freshly-synced activity's id (its
 * feed_item is auto-created by the trg_feed_item_for_activity trigger,
 * migration 047) and needs this to find that row.
 *
 * `?route=full` (the share card's track) and `?for=picture` ask for a picture that is shared. With the switch
 * `route_area_cut` on, both carry the lines cut for a picture (lib/share/picture-route.ts), also to the runner
 * and staff, marked `routeCut`. Off: `?for=picture` changes nothing.
 *
 * Read access matches every other feed route: any authenticated member may
 * read (requireSession), since the feed is club-wide.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);

  try {
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const by = searchParams.get('by');

    const supabase = createServerClient();
    let query = supabase.from('feed_items').select(FEED_SELECT).is('deleted_at', null);
    query = by === 'activity' ? query.eq('activity_id', id) : query.eq('id', id);

    const { data: found, error } = await query.maybeSingle();
    if (error) throw error;
    if (!found) return NextResponse.json({ error: 'Feed item not found' }, { status: 404 });
    // Same rule as the feed: a pending runner's post reads as not there (#77).
    const author = (found as { author_athlete_id?: string | null }).author_athlete_id;
    // App Review (01.12): a test-account caller sees only its demo group's items — a club post
    // (no author) included — and hiddenFromCaller hides every real author from it.
    if (author ? await hiddenFromCaller(supabase, auth.user, author) : await isTestCaller(supabase, auth.user)) {
      return NextResponse.json({ error: 'Feed item not found' }, { status: 404 });
    }
    // T121: another pack's post reads as not there (lib/feed/audience.ts).
    if (!visibleToViewer(found as { payload?: unknown; author_athlete_id?: string | null }, auth.user)) {
      return NextResponse.json(errorBody(404, 'Feed item not found'), { status: 404 });
    }
    // A card about a record follows its run's own mark (`only_me_everywhere`, off).
    const [shownRow] = await withoutOnlyMeCards(supabase, auth.user, [found as CardRow]);
    if (!shownRow) return NextResponse.json(errorBody(404, 'Feed item not found'), { status: 404 });
    const data = shownRow as unknown as typeof found;

    // The same likes/comments/plan-verdict context the club feed builds. This card
    // is usually reached from a push notification, and passing a bare
    // `likedItemIds: new Set()` here is what report 65b76956 was: a hollow heart on
    // a run the viewer had already liked, and a naked like COUNT where the feed
    // shows faces and names. See lib/feed/context.ts.
    const ctx = await loadFeedContext(supabase, [data], {
      athleteId: auth.user.athleteId,
      isStaff: auth.user.isStaff,
    });
    const projected = projectFeedItem(data, ctx);
    // Strength (flag strength_training): the same rule as the list — not there for a viewer without it.
    const [item] = await strengthForFeed(supabase, [projected], auth.user.athleteId ?? null);
    if (!item) return NextResponse.json({ error: 'Feed item not found' }, { status: 404 });

    const act = item.activity;
    const full = searchParams.get('route') === 'full';
    if (act && (full || searchParams.get('for') === 'picture')) {
      // By the areas of the runner, whoever asks. No line for this viewer stays no line.
      const line = await loadPictureLine(supabase, [{ id: act.id, athleteId: act.athleteId }]);
      if (line) {
        const row = (data as unknown as { athlete_activities?: { route_preview_hd?: unknown; route_preview?: unknown } | null }).athlete_activities;
        const preview = act.routePreview?.length ? line(act.id, toRoute(row?.route_preview_hd) ?? toRoute(row?.route_preview)) : null;
        const track = full && preview ? line(act.id, await readTrack(supabase, act.id)) : null;
        const activity = {
          ...act, routePreview: preview, hasRoute: !!preview, routeCut: true as const,
          ...(track && preview && track.length > preview.length ? { routeFull: track } : {}),
        };
        return NextResponse.json({ item: await withVisibility(supabase, { ...item, activity }, data, auth.user.athleteId) }, { headers: { 'Cache-Control': 'private, no-store' } });
      }
    }

    // The share card's track (see FeedActivity.routeFull). Only when the route
    // survived the item's own masking: a hidden map stays hidden here too.
    if (searchParams.get('route') === 'full' && item.activity?.routePreview?.length) {
      const track = await readTrack(supabase, item.activity.id);
      // The trimmed preview already went through the projection; the full track
      // gets the same start/finish rule for a viewer who isn't the runner or staff.
      const shown = routeForViewer(track, { athleteId: auth.user.athleteId, isStaff: auth.user.isStaff, isSuperUser: auth.user.isSuperUser }, item.activity.athleteId,
        ctx.youth, ctx.routeAreas ? ctx.routeAreas.of(item.activity.id) : null);
      if (shown && shown.length > item.activity.routePreview.length) item.activity.routeFull = shown;
    }

    return NextResponse.json({ item: await withVisibility(supabase, item, data, auth.user.athleteId) });
  } catch (err: unknown) {
    console.error('Feed item fetch error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

/**
 * PATCH /api/feed/items/[id]
 * Body (all optional): { body?: string, visibility?: 'club'|'group'|'private', visibilityChosen?: true,
 *                         media?: [{ path, url, w, h }], hiddenFields?: string[],
 *                         tag?: string | null, activityName?: string,
 *                         hiddenChange?: { hide?: string[], show?: string[] } }
 *
 * Updates an existing feed_item — e.g. the caption/audience/hidden-stats an
 * athlete sets on their auto-created activity post right after a sync, or an
 * edit to a free-form post's caption/media. Only the item's own author may
 * update it (verified via the caller's JWT — never a client-supplied id).
 *
 * `visibilityChosen: true` = the member tapped the control. Without it a private post stays private:
 * website tabs from before this rule send 'club' on every save (docs/native-contracts/run-post-visibility.md).
 *
 * `hiddenChange` hides and shows these stats on the list as it is stored now, so a list read earlier undoes nothing; `hiddenFields`
 * replaces the whole list, as before (docs/native-contracts/feed-hidden-change.md). The answer then has the final list beside the item.
 *
 * `hiddenFields`/`tag` merge into `payload` rather than replacing it outright,
 * so other payload keys (badge codes, plan weeks, …) added by other code
 * paths survive an edit made here. `activityName` is a second write to the
 * activity's own row (see below) since it's Garmin/Strava source data, not a
 * feed_items concern.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const { id } = await params;
    const parsed = await parseJsonBody(request, ItemPatchBody);
    if (!parsed.ok) return parsed.response;
    const payload = parsed.data;
    const supabase = createServerClient();

    const { data: existing, error: fetchError } = await supabase
      .from('feed_items')
      .select('id, author_athlete_id, deleted_at, payload, activity_id, visibility')
      .eq('id', id)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existing || existing.deleted_at) {
      return NextResponse.json({ error: 'Feed item not found' }, { status: 404 });
    }
    if (existing.author_athlete_id !== auth.user.athleteId) {
      return NextResponse.json({ error: 'Not allowed to edit this item' }, { status: 403 });
    }

    let change: HiddenChange | null = null;
    if (payload.hiddenChange !== undefined) {
      if (payload.hiddenFields !== undefined) return apiError(400, 'Send hiddenFields or hiddenChange, not both', 'hidden_both');
      change = readHiddenChange(payload.hiddenChange);
      if (!change) return apiError(400, 'hiddenChange is not valid', 'bad_request');
    }

    const update: Record<string, unknown> = {};
    let unchosenVisibility: string | null = null;

    if (typeof payload?.body === 'string') {
      const trimmed = payload.body.trim();
      if (trimmed.length > MAX_BODY_LENGTH) {
        return NextResponse.json(
          { error: `Caption is too long (max ${MAX_BODY_LENGTH})` },
          { status: 400 },
        );
      }
      update.body = trimmed || null;
    }

    if (typeof payload?.visibility === 'string') {
      if (!['club', 'group', 'private'].includes(payload.visibility)) {
        return NextResponse.json({ error: 'Invalid visibility' }, { status: 400 });
      }
      const chosen = payload.visibilityChosen === true || payload.visibility === 'private';
      if (chosen) {
        // The member chose: a Strava sync never opens this run again (migration 463, lib/strava/privacy.ts).
        update.visibility = payload.visibility;
        update.visibility_source = 'member';
      } else if (payload.visibility !== existing.visibility) unchosenVisibility = payload.visibility;
    }

    if (Array.isArray(payload?.media)) {
      const rawMedia: unknown[] = payload.media;
      if (rawMedia.length > MAX_IMAGES) {
        return NextResponse.json({ error: `Up to ${MAX_IMAGES} images per post` }, { status: 400 });
      }
      const media = sanitizeMediaList(rawMedia, auth.user.athleteId).map((m) => storedMediaEntry(m, supabase.storage.from('feed-media').getPublicUrl(m.path).data.publicUrl));
      update.media = media.length > 0 ? media : null;
    }

    let tag: string | null | undefined;
    if (typeof payload?.tag === 'string' || payload?.tag === null) {
      const trimmed = typeof payload.tag === 'string' ? payload.tag.trim() : '';
      if (trimmed.length > MAX_TAG_LENGTH) {
        return NextResponse.json({ error: `Tag is too long (max ${MAX_TAG_LENGTH})` }, { status: 400 });
      }
      tag = trimmed || null;
    }

    if (Array.isArray(payload?.hiddenFields) || tag !== undefined) {
      const existingPayload = (existing.payload as Record<string, unknown> | null) ?? {};
      const hiddenFields = Array.isArray(payload?.hiddenFields)
        ? [...(payload.hiddenFields as unknown[]).filter(isHiddenField).filter((v) => v !== 'pace'), ...(storedHidden(existingPayload).includes('pace') ? ['pace'] : [])]
        : existingPayload.hiddenFields;
      // A stored 'pace' (the pack's mark) is kept as it is, owner key too: the runner's list cannot carry pace any more.
      update.payload = { ...existingPayload, hiddenFields, ...(tag !== undefined ? { tag } : {}) };
    }
    const changedPayload = (stored: Payload, c: HiddenChange) => ({ ...(stored), hiddenFields: changedHidden(stored, c), ...(tag !== undefined ? { tag } : {}) });
    if (change) update.payload = changedPayload(existing.payload as Payload, change);

    // The activity's own name — lives on athlete_activities (Garmin/Strava's
    // source data), not feed_items, so this is a second, separate write
    // scoped to the item's own activity and the requesting athlete's own row
    // (never a client-supplied activity id) rather than folded into `update`.
    if (typeof payload?.activityName === 'string') {
      const trimmed = payload.activityName.trim();
      if (!trimmed) {
        return NextResponse.json({ error: 'Activity name cannot be empty' }, { status: 400 });
      }
      if (trimmed.length > MAX_ACTIVITY_NAME_LENGTH) {
        return NextResponse.json({ error: `Name is too long (max ${MAX_ACTIVITY_NAME_LENGTH})` }, { status: 400 });
      }
      if (existing.activity_id) {
        const { error: nameError } = await supabase
          .from('athlete_activities')
          .update({ activity_name: trimmed })
          .eq('id', existing.activity_id)
          .eq('athlete_id', auth.user.athleteId);
        if (nameError) throw nameError;
      }
    }

    if (unchosenVisibility) {
      // Not a choice: never opens a private post. The condition is in the write itself, because Strava
      // can hide the run between the read above and here.
      const { error: visError } = await supabase.from('feed_items').update({ visibility: unchosenVisibility }).eq('id', id).neq('visibility', 'private');
      if (visError) throw visError;
    }

    if (Object.keys(update).length === 0 && typeof payload?.activityName !== 'string' && typeof payload?.visibility !== 'string') {
      return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });
    }
    if (Object.keys(update).length === 0) {
      // Only activityName changed (or an unchosen visibility was ignored) — nothing on feed_items itself to write,
      // just re-fetch below so the response reflects the new name.
      const { data: refetched, error: refetchError } = await supabase
        .from('feed_items')
        .select(FEED_SELECT)
        .eq('id', id)
        .single();
      if (refetchError) throw refetchError;
      const item = projectFeedItem(
        refetched,
        await loadFeedContext(supabase, [refetched], {
          athleteId: auth.user.athleteId,
          isStaff: auth.user.isStaff,
        }),
      );
      return NextResponse.json({ item: await withVisibility(supabase, item, refetched, auth.user.athleteId) });
    }

    // With `hiddenChange` only over the payload it was worked out from: no row = somebody wrote it meanwhile.
    let from = existing.payload as Payload;
    const write = () => {
      const q = supabase.from('feed_items').update(update).eq('id', id);
      if (!change) return q.select(FEED_SELECT).single();
      return (from === null ? q.is('payload', null) : q.eq('payload', JSON.stringify(from))).is('deleted_at', null).select(FEED_SELECT).maybeSingle();
    };
    const save = async () => {
      const res = await write();
      if (!res.error || !isMissingColumn(res.error, 'visibility_source')) return res;
      delete update.visibility_source;
      return write();
    };
    let { data: updated, error } = await save();
    if (change && !error && !updated) {
      const { data: now, error: againError } = await supabase.from('feed_items').select('payload, deleted_at').eq('id', id).maybeSingle();
      if (againError) throw againError;
      if (!now || now.deleted_at) return apiError(404, 'Feed item not found');
      from = now.payload as Payload;
      update.payload = changedPayload(from, change);
      ({ data: updated, error } = await save());
      if (!error && !updated) return apiError(409, 'The post changed meanwhile', 'conflict');
    }
    if (error) throw error;
    // Its line leaves the pack's evening map now, not at the next look.
    if (update.visibility === 'private' && existing.activity_id) await forgetEveningRun(supabase, existing.activity_id);

    // Same context as the GET above: the sync editor re-renders the real card from
    // this response, so an edit must not blank the likes it already had.
    const item = projectFeedItem(
      updated,
      await loadFeedContext(supabase, [updated], {
        athleteId: auth.user.athleteId,
        isStaff: auth.user.isStaff,
      }),
    );

    return NextResponse.json({
      item: await withVisibility(supabase, item, updated, auth.user.athleteId),
      ...(change ? { hiddenFields: storedHidden((updated as unknown as { payload: Payload }).payload) } : {}),
    });
  } catch (err: unknown) {
    console.error('Feed item update error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
