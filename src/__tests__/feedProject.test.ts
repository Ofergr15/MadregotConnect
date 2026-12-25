import { describe, expect, it } from 'vitest';
import { projectFeedItem, projectLike, toAchievementPayload, toLapBands, withoutHeartRate } from '@/lib/feed/project';

const baseRow = {
  id: 'feed-1',
  type: 'post',
  author_athlete_id: 'athlete-1',
  body: 'Hello',
  media: [],
  payload: null,
  occurred_at: '2026-08-09T12:00:00.000Z',
  like_count: 2,
  comment_count: 1,
  athletes: {
    id: 'athlete-1',
    name: 'Tal Boren',
    avatar_url: null,
    groups: { name: 'Madregot' },
  },
  athlete_activities: null,
};

const context = {
  viewerAthleteId: 'athlete-1',
  viewerIsStaff: false,
  likedItemIds: new Set(['feed-1']),
};

describe('feed projection', () => {
  it('projects viewer state and post deletion capability', () => {
    const item = projectFeedItem(baseRow, context);

    expect(item).toMatchObject({
      id: 'feed-1',
      type: 'post',
      likedByMe: true,
      canDelete: true,
      likeCount: 2,
      commentCount: 1,
    });
  });

  it('only exposes deletion for posts', () => {
    const item = projectFeedItem(
      { ...baseRow, type: 'activity' },
      { ...context, viewerIsStaff: true },
    );

    expect(item.canDelete).toBe(false);
  });

  it('rejects unknown item types', () => {
    expect(() => projectFeedItem({ ...baseRow, type: 'poll' }, context))
      .toThrow('Unsupported feed item type: poll');
  });

  it('projects joined liker rows', () => {
    expect(projectLike({
      feed_item_id: 'feed-1',
      created_at: '2026-08-09T12:00:00.000Z',
      athletes: { id: 'athlete-2', name: 'Ronit', avatar_url: null },
    })).toEqual({
      itemId: 'feed-1',
      liker: { athleteId: 'athlete-2', name: 'Ronit', avatarUrl: null },
    });
  });

  it('projectLike returns null when the joined athlete row is missing (deleted/orphaned athlete)', () => {
    expect(projectLike({ feed_item_id: 'feed-1', created_at: '2026-08-09T12:00:00.000Z', athletes: null })).toBeNull();
  });

  it('staff CAN delete another athlete\'s post (moderation) — the case the earlier test never actually exercised', () => {
    const item = projectFeedItem(
      { ...baseRow, author_athlete_id: 'someone-else', type: 'post' },
      { ...context, viewerIsStaff: true },
    );
    expect(item.canDelete).toBe(true);
  });

  it('a non-staff, non-author viewer cannot delete a post', () => {
    const item = projectFeedItem(
      { ...baseRow, author_athlete_id: 'someone-else', type: 'post' },
      context,
    );
    expect(item.canDelete).toBe(false);
  });

  it('falls back the author name to "Madregot" when no athlete row is joined (system-authored item)', () => {
    const item = projectFeedItem({ ...baseRow, athletes: null, author_athlete_id: null }, context);
    expect(item.author.name).toBe('Madregot');
  });

  it('likedByMe and likePreview default to false/empty when the context has no entries for this item', () => {
    const item = projectFeedItem(baseRow, { ...context, likedItemIds: new Set() });
    expect(item.likedByMe).toBe(false);
    expect(item.likePreview).toEqual([]);
  });

  it('projects a full activity row, coercing numeric-string DB fields and deriving hasRoute from a real route', () => {
    const item = projectFeedItem({
      ...baseRow,
      type: 'activity',
      athlete_activities: {
        id: 'act-1', athlete_id: 'athlete-1', garmin_activity_id: 12345,
        activity_name: 'Morning Run', activity_type: 'running', start_time: '2026-08-09T06:00:00.000Z',
        distance: '10000', duration: '3000', moving_duration: null,
        average_pace: '5.0', average_hr: '150', max_hr: '175', calories: '600',
        elevation_gain: '50', location_name: 'Tel Aviv', perceived_rpe: '7', perceived_feel: '3',
        route_preview: [{ lat: 32.0, lng: 34.0 }, { lat: 32.1, lng: 34.1 }],
        has_polyline: false,
      },
    }, context);
    expect(item.activity).toMatchObject({
      distance: 10000, averageHr: 150, hasRoute: true,
      routePreview: [{ lat: 32.0, lng: 34.0 }, { lat: 32.1, lng: 34.1 }],
    });
  });

  it('a malformed route (fewer than 2 valid points) is dropped, but hasRoute still true if has_polyline says so', () => {
    const item = projectFeedItem({
      ...baseRow, type: 'activity',
      athlete_activities: {
        id: 'act-1', athlete_id: 'athlete-1', garmin_activity_id: null,
        activity_name: null, activity_type: null, start_time: '2026-08-09T06:00:00.000Z',
        distance: 1000, duration: 300, moving_duration: null, average_pace: null, average_hr: null,
        max_hr: null, calories: null, elevation_gain: null, location_name: null,
        perceived_rpe: null, perceived_feel: null,
        route_preview: [{ lat: 32.0, lng: 34.0 }], // only one valid point
        has_polyline: true,
      },
    }, context);
    expect(item.activity?.routePreview).toBeNull();
    expect(item.activity?.hasRoute).toBe(true);
  });

  it('a route point missing lat/lng is filtered out rather than crashing the projection', () => {
    const item = projectFeedItem({
      ...baseRow, type: 'activity',
      athlete_activities: {
        id: 'act-1', athlete_id: 'athlete-1', garmin_activity_id: null,
        activity_name: null, activity_type: null, start_time: '2026-08-09T06:00:00.000Z',
        distance: 1000, duration: 300, moving_duration: null, average_pace: null, average_hr: null,
        max_hr: null, calories: null, elevation_gain: null, location_name: null,
        perceived_rpe: null, perceived_feel: null,
        route_preview: [{ lat: 32.0, lng: 34.0 }, { lat: null, lng: 34.1 }, { lat: 32.2, lng: 34.2 }],
        has_polyline: false,
      },
    }, context);
    expect(item.activity?.routePreview).toEqual([{ lat: 32.0, lng: 34.0 }, { lat: 32.2, lng: 34.2 }]);
  });

  it('malformed media entries (no url) are dropped; valid ones keep their path/url/dimensions', () => {
    const item = projectFeedItem({
      ...baseRow,
      media: [
        { path: 'a/1.jpg', url: 'https://x/1.jpg', w: 800, h: 600 },
        { path: 'a/2.jpg' }, // no url — invalid, must be dropped
        'not-even-an-object',
      ],
    }, context);
    expect(item.media).toEqual([{ path: 'a/1.jpg', url: 'https://x/1.jpg', w: 800, h: 600 }]);
  });

  it('activity is null when no athlete_activities row is joined', () => {
    expect(projectFeedItem(baseRow, context).activity).toBeNull();
  });
});

// The share sheet's "hidden details" toggles were written to
// payload.hiddenFields and then honoured nowhere, so a stat the athlete
// explicitly hid still went out on the card. These lock the masking to the
// projection, which is the only layer a client can't go around.
describe('feed projection — payload.hiddenFields', () => {
  const activityRow = {
    id: 'act-1',
    athlete_id: 'athlete-1',
    garmin_activity_id: 555,
    activity_name: 'Morning run',
    activity_type: 'running',
    start_time: '2026-08-09T06:00:00.000Z',
    distance: 10000,
    duration: 3000,
    moving_duration: 2980,
    average_pace: 300,
    average_hr: 152,
    max_hr: 178,
    calories: 640,
    elevation_gain: 40,
    location_name: 'Tel Aviv',
    perceived_rpe: 6,
    perceived_feel: 3,
    route_preview: null,
    has_polyline: true,
    splits: [{ averagePace: 280 }, { averagePace: 300 }, { averagePace: 330 }],
  };

  const project = (hiddenFields: unknown) =>
    projectFeedItem(
      { ...baseRow, type: 'activity', payload: { hiddenFields }, athlete_activities: activityRow },
      context,
    ).activity!;

  it('flags paceHidden on the item when pace is hidden (distance + time still ship, so clients must not derive pace)', () => {
    const item = (hiddenFields: unknown) => projectFeedItem(
      { ...baseRow, type: 'activity', payload: { hiddenFields }, athlete_activities: activityRow }, context);
    expect(item(['pace']).paceHidden).toBe(true);
    expect(item(['calories']).paceHidden).toBe(false);
    expect(item([]).paceHidden).toBe(false);
  });

  it('ships every stat when nothing is hidden', () => {
    const activity = project([]);
    expect(activity).toMatchObject({ calories: 640, averageHr: 152, maxHr: 178, averagePace: 300 });
  });

  it('blanks calories when hidden, leaving the others alone', () => {
    const activity = project(['calories']);
    expect(activity.calories).toBeNull();
    expect(activity).toMatchObject({ averageHr: 152, maxHr: 178, averagePace: 300 });
  });

  it('heart_rate hides BOTH average and max — a max HR alone still leaks the effort', () => {
    const activity = project(['heart_rate']);
    expect(activity.averageHr).toBeNull();
    expect(activity.maxHr).toBeNull();
  });

  it('blanks pace when hidden', () => {
    expect(project(['pace']).averagePace).toBeNull();
  });

  // The thumbnail's pace heat map is drawn from these. They are pace at a finer
  // grain than the average, so hiding "pace" and shipping them would hand back
  // the number the athlete just hid — visibly in the colours, exactly in the JSON.
  it('per-km paceBands ship with pace, and go when pace is hidden', () => {
    expect(project([]).paceBands).toEqual([280, 300, 330]);
    expect(project(['pace']).paceBands).toBeNull();
  });

  // The accuracy ring is a statement about pace among other things — "72%, slower
  // than the target band" is a pace disclosure, coarser but the same kind. An
  // athlete who hid their pace hid this too; their own score is still on the run's
  // detail page, where only they and staff can reach it.
  it('the plan verdict ships with pace, and goes when pace is hidden', () => {
    const withVerdict = (hiddenFields: unknown) =>
      projectFeedItem(
        { ...baseRow, type: 'activity', payload: { hiddenFields }, athlete_activities: activityRow },
        {
          ...context,
          planVerdictsByActivity: new Map([['act-1', {
            activityId: 'act-1',
            status: 'graded' as const,
            score: 72,
            direction: 'too_slow' as const,
            workoutName: '6x400',
            plannedKm: 6.4,
            plannedType: 'intervals' as const,
            mainBlock: { plannedKm: 2.4, ranKm: 2.4 },
            reps: { inBand: 5, total: 6 },
            blockPaceSec: 92,
            targetPaceSec: 90,
          }]]),
        },
      ).activity!;

    expect(withVerdict([])?.planVerdict).toMatchObject({ score: 72, workoutName: '6x400', plannedKm: 6.4, plannedType: 'intervals', mainBlock: { plannedKm: 2.4, ranKm: 2.4 } });
    expect(withVerdict([])?.planVerdict).toMatchObject({ reps: { inBand: 5, total: 6 }, blockPaceSec: 92, targetPaceSec: 90 });
    // reps / blockPaceSec / targetPaceSec are pace: they go with the rest of the verdict.
    expect(withVerdict(['pace']).planVerdict).toBeNull();
    expect(withVerdict(['pace']).averagePace).toBeNull();
    // Hiding something else keeps them.
    expect(withVerdict(['heart_rate']).planVerdict).toMatchObject({ reps: { inBand: 5, total: 6 }, blockPaceSec: 92, targetPaceSec: 90 });
  });

  it('has no plan verdict when the caller resolved none', () => {
    expect(project([]).planVerdict).toBeNull();
  });

  it('hides everything asked for at once', () => {
    expect(project(['calories', 'heart_rate', 'pace'])).toMatchObject({
      calories: null, averageHr: null, maxHr: null, averagePace: null,
    });
  });

  it('masks the athlete\'s own card too — what they see is what the club sees', () => {
    const item = projectFeedItem(
      {
        ...baseRow,
        type: 'activity',
        author_athlete_id: 'athlete-1',
        payload: { hiddenFields: ['pace'] },
        athlete_activities: activityRow,
      },
      { ...context, viewerAthleteId: 'athlete-1' },
    );
    expect(item.activity!.averagePace).toBeNull();
  });

  it('still ships payload.hiddenFields, which is what the share sheet reads its toggles from', () => {
    const item = projectFeedItem(
      { ...baseRow, type: 'activity', payload: { hiddenFields: ['pace'] }, athlete_activities: activityRow },
      context,
    );
    expect(item.payload).toEqual({ hiddenFields: ['pace'] });
  });

  it('ignores unknown field names rather than blanking something arbitrary', () => {
    expect(project(['location', 'distance'])).toMatchObject({ calories: 640, averagePace: 300 });
  });

  // payload is opaque JSONB with no DB-level shape guarantee.
  it('tolerates a malformed hiddenFields (not an array, or mixed junk)', () => {
    expect(project('pace')).toMatchObject({ averagePace: 300 });
    expect(project([null, 42, 'pace'])).toMatchObject({ averagePace: null, calories: 640 });
  });

  it('distance and duration are never maskable — the card would have nothing left', () => {
    expect(project(['calories', 'heart_rate', 'pace'])).toMatchObject({ distance: 10000, duration: 3000 });
  });
});

// `splits` is JSONB cached opportunistically (Strava sync, or the first time
// anyone opens the run's detail), so "no bands" is the normal case for older
// runs and must never be an error — a card with none just draws a plain line.
describe('feed projection — paceBands', () => {
  const row = (splits: unknown) => ({
    ...baseRow,
    type: 'activity' as const,
    athlete_activities: {
      id: 'act-1', athlete_id: 'athlete-1', garmin_activity_id: null,
      activity_name: null, activity_type: null, start_time: '2026-08-09T06:00:00.000Z',
      distance: 5000, duration: 1500, moving_duration: null, average_pace: 300,
      average_hr: null, max_hr: null, calories: null, elevation_gain: null,
      location_name: null, perceived_rpe: null, perceived_feel: null,
      route_preview: null, has_polyline: false, splits,
    },
  });
  const bands = (splits: unknown) => projectFeedItem(row(splits), context).activity!.paceBands;

  it('is null when the run has no cached splits at all', () => {
    expect(bands(null)).toBeNull();
    expect(bands([])).toBeNull();
  });

  it('is null for a single split — one number is not a heat map', () => {
    expect(bands([{ averagePace: 300 }])).toBeNull();
  });

  it('carries only the paces, not the rest of each split', () => {
    expect(bands([
      { averagePace: 290, distance: 1000, duration: 290, averageHR: 150 },
      { averagePace: 310, distance: 1000, duration: 310, averageHR: 158 },
    ])).toEqual([290, 310]);
  });

  it('drops the whole set if any split is missing a usable pace, rather than mis-colouring the rest', () => {
    expect(bands([{ averagePace: 290 }, { averagePace: null }, { averagePace: 310 }])).toBeNull();
    expect(bands([{ averagePace: 290 }, { averagePace: 0 }])).toBeNull();
    expect(bands(['not-a-split', { averagePace: 310 }])).toBeNull();
  });

  it('tolerates a splits value that is not an array', () => {
    expect(bands('splits')).toBeNull();
    expect(bands({ averagePace: 300 })).toBeNull();
  });
  // Feedback 2026-09-29: km-by-km was greyed out on a 25.56 km run whose own page
  // drew every kilometre. Nothing writes `splits` any more; the laps are there.
  it('builds the kilometres from the laps when splits is empty, as the run page does', () => {
    const laps = Array.from({ length: 25 }, (_, i) => ({ distance: 1000, duration: 250 + i }));
    laps.push({ distance: 560, duration: 140 });
    const withLaps = { ...row(null), athlete_activities: { ...row(null).athlete_activities, distance: 25560, laps } };
    const got = projectFeedItem(withLaps, context).activity!.paceBands!;
    expect(got.slice(0, 3)).toEqual([250, 251, 252]);
    expect(got.length).toBeGreaterThanOrEqual(25);
  });

  it('bins lap-per-step laps into real kilometres instead of one band per lap', () => {
    const laps = Array.from({ length: 20 }, () => ({ distance: 250, duration: 75 }));
    const withLaps = { ...row([]), athlete_activities: { ...row([]).athlete_activities, laps } };
    expect(projectFeedItem(withLaps, context).activity!.paceBands).toEqual([300, 300, 300, 300, 300]);
  });
});

describe('toAchievementPayload', () => {
  it('narrows a well-formed achievement payload', () => {
    const payload = { badgeCode: 'first_run', badgeIcon: '🏃', badgeNameHe: 'ריצה ראשונה', badgeNameEn: 'First Run' };
    expect(toAchievementPayload(payload)).toEqual(payload);
  });

  it('returns null for a null payload', () => {
    expect(toAchievementPayload(null)).toBeNull();
  });

  it('returns null when any required field is missing', () => {
    expect(toAchievementPayload({ badgeCode: 'x', badgeIcon: '🏃', badgeNameHe: 'x' })).toBeNull();
  });

  it('returns null when a field has the wrong type (defends against untyped JSONB drift)', () => {
    expect(toAchievementPayload({ badgeCode: 'x', badgeIcon: '🏃', badgeNameHe: 'x', badgeNameEn: 42 })).toBeNull();
  });

  it('returns null for an unrelated payload shape (e.g. a plan-week payload read as an achievement)', () => {
    expect(toAchievementPayload({ weekNumber: 3, planId: 'abc' })).toBeNull();
  });
});

// The KM Splits view's segments chart draws the laps as the watch pressed them,
// which is the only way a workout's reps survive: binned into kilometres, a
// 400 m rep and the float after it average into one unremarkable number.
describe('feed projection — lapBands for the segments chart', () => {
  const lap = (distance: number, duration: number) => ({ distance, duration });

  it('ships each lap as metres and sec/km', () => {
    expect(toLapBands([lap(2000, 600), lap(400, 76), lap(200, 70), lap(1000, 300)])).toEqual([
      { m: 2000, pace: 300 }, { m: 400, pace: 190 }, { m: 200, pace: 350 }, { m: 1000, pace: 300 },
    ]);
  });

  it('is null on an auto-lapped run, whose segments are its kilometres', () => {
    expect(toLapBands([lap(1000, 300), lap(1004, 298), lap(996, 301), lap(560, 170)])).toBeNull();
  });

  it('drops a double press of the lap button, and needs two laps to draw', () => {
    expect(toLapBands([lap(5000, 1500), lap(4, 2)])).toBeNull();
    expect(toLapBands(null)).toBeNull();
  });

  it('goes with pace when the athlete hides it', () => {
    const row = (hiddenFields: string[]) => projectFeedItem({
      ...baseRow, type: 'activity', payload: { hiddenFields },
      athlete_activities: {
        id: 'act-1', athlete_id: 'athlete-1', start_time: '2026-08-09T06:00:00.000Z', distance: 2600,
        duration: 746, average_pace: 287, route_preview: null, has_polyline: false, splits: null,
        laps: [lap(2000, 600), lap(400, 76), lap(200, 70)],
      },
    }, context).activity!;
    expect(row([]).lapBands).toHaveLength(3);
    expect(row(['pace']).lapBands).toBeNull();
  });

  it('carries each lap\'s heart rate, and drops it alone when heart rate is hidden', () => {
    const laps = [{ ...lap(2000, 600), averageHR: 142 }, { ...lap(400, 76), averageHR: 171 }, { ...lap(200, 70), averageHR: 0 }];
    expect(toLapBands(laps)).toEqual([{ m: 2000, pace: 300, hr: 142 }, { m: 400, pace: 190, hr: 171 }, { m: 200, pace: 350 }]);
    const act = projectFeedItem({
      ...baseRow, type: 'activity', payload: { hiddenFields: ['heart_rate'] },
      athlete_activities: {
        id: 'act-1', athlete_id: 'athlete-1', start_time: '2026-08-09T06:00:00.000Z', distance: 2600,
        duration: 746, average_pace: 287, route_preview: null, has_polyline: false, splits: null, laps,
      },
    }, context).activity!;
    expect(act.lapBands).toEqual([{ m: 2000, pace: 300 }, { m: 400, pace: 190 }, { m: 200, pace: 350 }]);
  });
});

// Ofergr15/MadregotConnect-native#266. Hidden 'pace' must take the per-km heat map
// (`paceBands`) and the plan ring (`planVerdict`) with it, every pace-grained
// sibling too, for every viewer: maskHiddenStats runs before any viewer branch, so
// the runner, another member and staff all get the same masked card. Whose ring it
// is (own run or staff) is decided upstream in loadFeedPlanVerdicts; the projection
// only ever ships or blanks what the caller resolved.
describe('feed projection — hidden pace takes paceBands and the plan ring (native#266)', () => {
  // Distinctive numbers, so the leak probe below can't match an unrelated field.
  const lap = (distance: number, duration: number) => ({ distance, duration });
  const activityRow = {
    id: 'act-266',
    athlete_id: 'athlete-1',
    garmin_activity_id: 266,
    activity_name: 'Intervals',
    activity_type: 'running',
    start_time: '2026-08-09T06:00:00.000Z',
    distance: 2600,
    duration: 762,
    moving_duration: null,
    average_pace: 293,
    average_hr: 151,
    max_hr: 177,
    calories: 211,
    elevation_gain: 12,
    location_name: null,
    perceived_rpe: null,
    perceived_feel: null,
    route_preview: null,
    has_polyline: false,
    splits: [{ averagePace: 281 }, { averagePace: 297 }, { averagePace: 333 }],
    laps: [lap(2000, 614), lap(400, 77), lap(200, 71)],
  };
  // With laps present the km heat map is binned from them (displaySplits), not from splits.
  const KM_BANDS = [307, 307, 247];
  const verdict = {
    activityId: 'act-266',
    status: 'graded' as const,
    score: 68,
    direction: 'too_slow' as const,
    workoutName: '3x400',
    plannedKm: 2.6,
    plannedType: 'intervals' as const,
    mainBlock: { plannedKm: 1.2, ranKm: 1.2 },
    // The per-rep pace the native card prints ("2/3 · 4:51 מול 4:45"): pace, so it must go too.
    reps: { inBand: 2, total: 3 },
    blockPaceSec: 291,
    targetPaceSec: 285,
  };

  type Viewer = { viewerAthleteId: string | null; viewerIsStaff: boolean };
  const viewers: Array<[string, Viewer]> = [
    ['the runner themselves', { viewerAthleteId: 'athlete-1', viewerIsStaff: false }],
    ['another member', { viewerAthleteId: 'athlete-2', viewerIsStaff: false }],
    ['staff with an athlete row', { viewerAthleteId: 'athlete-3', viewerIsStaff: true }],
    ['staff without an athlete row', { viewerAthleteId: null, viewerIsStaff: true }],
  ];

  const projectAs = (hiddenFields: unknown, viewer: Viewer = viewers[1][1]) =>
    projectFeedItem(
      { ...baseRow, type: 'activity', author_athlete_id: 'athlete-1', payload: { hiddenFields }, athlete_activities: activityRow },
      { ...viewer, likedItemIds: new Set(), planVerdictsByActivity: new Map([['act-266', verdict]]) },
    );

  /** Every number anywhere in the value (object keys aside). */
  const numbersIn = (value: unknown): number[] => {
    if (typeof value === 'number') return [value];
    if (Array.isArray(value)) return value.flatMap(numbersIn);
    if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
    return [];
  };

  it.each(viewers)('pace hidden, %s: paceBands and planVerdict are null, and so are the lap/step bands', (_who, viewer) => {
    const item = projectAs(['pace'], viewer);
    const a = item.activity!;
    expect(item.paceHidden).toBe(true);
    expect(a.paceBands).toBeNull();
    expect(a.planVerdict).toBeNull();
    expect(a.averagePace).toBeNull();
    expect(a.lapBands).toBeNull();
    expect(a.stepBands).toBeNull();
  });

  it.each(viewers)('pace visible, %s: paceBands and planVerdict both ship', (_who, viewer) => {
    const item = projectAs([], viewer);
    const a = item.activity!;
    expect(item.paceHidden).toBe(false);
    expect(a.paceBands).toEqual(KM_BANDS);
    expect(a.planVerdict).toEqual(verdict);
    expect(a.lapBands).toEqual([{ m: 2000, pace: 307 }, { m: 400, pace: 193 }, { m: 200, pace: 355 }]);
  });

  it('pace visible with no hiddenFields key at all (or a null payload): both ship', () => {
    for (const payload of [{}, null]) {
      const a = projectFeedItem(
        { ...baseRow, type: 'activity', payload, athlete_activities: activityRow },
        { ...context, planVerdictsByActivity: new Map([['act-266', verdict]]) },
      ).activity!;
      expect(a.paceBands).toEqual(KM_BANDS);
      expect(a.planVerdict).toEqual(verdict);
    }
  });

  it.each([
    [['calories']],
    [['heart_rate']],
    [['power']],
    [['weights']],
    [['calories', 'heart_rate', 'power', 'weights']],
    [['location', 'distance', 'PACE', 'pace ']],
  ])('hiding %j leaves paceBands and planVerdict alone', (hidden) => {
    const item = projectAs(hidden);
    expect(item.paceHidden).toBe(false);
    expect(item.activity!.paceBands).toEqual(KM_BANDS);
    expect(item.activity!.planVerdict).toEqual(verdict);
    expect(item.activity!.averagePace).toBe(293);
  });

  it('pace hidden alongside other stats still nulls both', () => {
    const a = projectAs(['calories', 'pace', 'heart_rate']).activity!;
    expect(a.paceBands).toBeNull();
    expect(a.planVerdict).toBeNull();
  });

  it('the plan ring is null when pace is hidden even though the caller resolved one for this viewer', () => {
    // Staff resolve verdicts for the whole club; hidden pace must still win.
    const a = projectAs(['pace'], { viewerAthleteId: 'athlete-3', viewerIsStaff: true }).activity!;
    expect(a.planVerdict).toBeNull();
    expect(a).not.toHaveProperty('planVerdict.score');
  });

  it('withoutHeartRate (pack story) keeps paceBands and the ring when only heart rate goes', () => {
    const a = withoutHeartRate(projectAs([])).activity!;
    expect(a.averageHr).toBeNull();
    expect(a.paceBands).toEqual(KM_BANDS);
    expect(a.planVerdict).toEqual(verdict);
  });

  it('withoutHeartRate does not bring paceBands or the ring back on a pace-hidden item', () => {
    const a = withoutHeartRate(projectAs(['pace'])).activity!;
    expect(a.paceBands).toBeNull();
    expect(a.planVerdict).toBeNull();
  });

  // Leak probe: nothing pace-grained anywhere in the projected item, for any viewer.
  // Distance and duration (2600, 762) still ship by design — the card's totals.
  it.each(viewers)('leak probe, %s: no split/lap pace, average pace or ring score survives anywhere in the item', (_who, viewer) => {
    const nums = numbersIn(projectAs(['pace'], viewer));
    for (const leaked of [281, 297, 333, 307, 247, 193, 355, 293, 68, 1.2, 291, 285]) {
      expect(nums).not.toContain(leaked);
    }
    expect(nums).toContain(2600);
    expect(nums).toContain(762);
  });
});

// Hidden 'heart_rate' must blank the average AND the max, and take the per-lap and
// per-step heart rate with them, for every viewer. Pace, calories and the totals stay.
describe('feed projection — hidden heart_rate blanks avg and max', () => {
  // Distinctive heart rates, so the leak probe can't match an unrelated number.
  const AVG_HR = 151;
  const MAX_HR = 177;
  const LAP_HRS = [139, 168, 143];
  const activityRow = {
    id: 'act-hr',
    athlete_id: 'athlete-1',
    garmin_activity_id: 300,
    activity_name: 'Intervals',
    activity_type: 'running',
    start_time: '2026-08-09T06:00:00.000Z',
    distance: 2600,
    duration: 762,
    moving_duration: null,
    average_pace: 293,
    average_hr: AVG_HR as number | string | null,
    max_hr: MAX_HR as number | string | null,
    calories: 211,
    elevation_gain: 12,
    location_name: null,
    perceived_rpe: null,
    perceived_feel: null,
    route_preview: null,
    has_polyline: false,
    splits: null,
    // Stamped with the workout step, so both lapBands and stepBands are built.
    laps: [
      { distance: 2000, duration: 614, averageHR: LAP_HRS[0], wktStepIndex: 0, intensityType: 'WARMUP' },
      { distance: 400, duration: 77, averageHR: LAP_HRS[1], wktStepIndex: 1, intensityType: 'ACTIVE' },
      { distance: 200, duration: 71, averageHR: LAP_HRS[2], wktStepIndex: 2, intensityType: 'RECOVERY' },
    ],
  };

  type Viewer = { viewerAthleteId: string | null; viewerIsStaff: boolean };
  const member: Viewer = { viewerAthleteId: 'athlete-2', viewerIsStaff: false };
  const viewers: Array<[string, Viewer]> = [
    ['the runner themselves', { viewerAthleteId: 'athlete-1', viewerIsStaff: false }],
    ['another member', member],
    ['staff', { viewerAthleteId: null, viewerIsStaff: true }],
  ];

  const projectAs = (hiddenFields: unknown, viewer: Viewer = member, over: Partial<typeof activityRow> = {}) =>
    projectFeedItem(
      { ...baseRow, type: 'activity', payload: { hiddenFields }, athlete_activities: { ...activityRow, ...over } },
      { ...viewer, likedItemIds: new Set() },
    );

  /** Every number anywhere in the value (object keys aside). */
  const numbersIn = (value: unknown): number[] => {
    if (typeof value === 'number') return [value];
    if (Array.isArray(value)) return value.flatMap(numbersIn);
    if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
    return [];
  };

  it.each(viewers)('hidden, %s: average and max are both null', (_who, viewer) => {
    const a = projectAs(['heart_rate'], viewer).activity!;
    expect(a.averageHr).toBeNull();
    expect(a.maxHr).toBeNull();
  });

  it.each(viewers)('leak probe, %s: no heart rate survives anywhere in the item', (_who, viewer) => {
    const hrs = [AVG_HR, MAX_HR, ...LAP_HRS];
    // The same probe finds every one of them when nothing is hidden.
    expect(numbersIn(projectAs([], viewer))).toEqual(expect.arrayContaining(hrs));
    const nums = numbersIn(projectAs(['heart_rate'], viewer));
    for (const hr of hrs) expect(nums).not.toContain(hr);
  });

  it('keeps the lap and step bands, minus their heart rate', () => {
    const shown = projectAs([]).activity!;
    expect(shown.stepBands!.map((b) => b.hr)).toEqual(LAP_HRS);

    const a = projectAs(['heart_rate']).activity!;
    expect(a.lapBands).toEqual([{ m: 2000, pace: 307 }, { m: 400, pace: 193 }, { m: 200, pace: 355 }]);
    expect(a.stepBands).toHaveLength(3);
    for (const band of [...a.lapBands!, ...a.stepBands!]) expect(band).not.toHaveProperty('hr');
  });

  it('leaves pace, calories and the totals alone', () => {
    const item = projectAs(['heart_rate']);
    expect(item.paceHidden).toBe(false);
    expect(item.activity).toMatchObject({ averagePace: 293, calories: 211, distance: 2600, duration: 762, elevationGain: 12 });
  });

  it('blanks the one that exists when the row has only an average or only a max', () => {
    for (const over of [{ average_hr: null }, { max_hr: null }]) {
      expect(projectAs(['heart_rate'], member, over).activity).toMatchObject({ averageHr: null, maxHr: null });
    }
  });

  it('blanks numeric-string heart rates from the database too', () => {
    const over = { average_hr: '151', max_hr: '177' };
    expect(projectAs([], member, over).activity).toMatchObject({ averageHr: AVG_HR, maxHr: MAX_HR });
    expect(projectAs(['heart_rate'], member, over).activity).toMatchObject({ averageHr: null, maxHr: null });
  });

  it.each([
    [['calories']],
    [['pace']],
    [['calories', 'pace', 'power', 'weights']],
    [['HEART_RATE', 'heart_rate ', 'heartRate', 'max_hr']],
  ])('hiding %j leaves average and max shown', (hidden) => {
    expect(projectAs(hidden).activity).toMatchObject({ averageHr: AVG_HR, maxHr: MAX_HR });
  });
});

// Hidden 'calories': the one number goes, for every viewer, and nothing else does.
// The pace and heart-rate masks above have leak probes; calories had a single case.
describe('feed projection — hidden calories', () => {
  const CALORIES = 731; // distinctive, so the probe can't match an unrelated field
  const activityRow = {
    id: 'act-kcal',
    athlete_id: 'athlete-1',
    garmin_activity_id: 7310,
    activity_name: 'Easy',
    activity_type: 'running',
    start_time: '2026-08-09T06:00:00.000Z',
    distance: 2600,
    duration: 762,
    moving_duration: null,
    average_pace: 293,
    average_hr: 151,
    max_hr: 177,
    calories: CALORIES as number | string | null,
    elevation_gain: 12,
    location_name: null,
    perceived_rpe: null,
    perceived_feel: null,
    route_preview: null,
    has_polyline: false,
    splits: null,
    laps: [
      { distance: 2000, duration: 614, averageHR: 139, wktStepIndex: 0, intensityType: 'WARMUP' },
      { distance: 400, duration: 77, averageHR: 168, wktStepIndex: 1, intensityType: 'ACTIVE' },
      { distance: 200, duration: 71, averageHR: 143, wktStepIndex: 2, intensityType: 'RECOVERY' },
    ],
  };
  const verdict = {
    activityId: 'act-kcal', status: 'graded' as const, score: 68, direction: 'too_slow' as const,
    workoutName: '1x400', plannedKm: 2.6, plannedType: 'intervals' as const, mainBlock: { plannedKm: 0.4, ranKm: 0.4 },
  };
  type Viewer = { viewerAthleteId: string | null; viewerIsStaff: boolean };
  const viewers: Array<[string, Viewer]> = [
    ['the runner themselves', { viewerAthleteId: 'athlete-1', viewerIsStaff: false }],
    ['another member', { viewerAthleteId: 'athlete-2', viewerIsStaff: false }],
    ['staff', { viewerAthleteId: null, viewerIsStaff: true }],
  ];
  const projectAs = (hiddenFields: unknown, viewer: Viewer = viewers[1][1], over: Partial<typeof activityRow> = {}) =>
    projectFeedItem(
      { ...baseRow, type: 'activity', payload: { hiddenFields }, athlete_activities: { ...activityRow, ...over } },
      { ...viewer, likedItemIds: new Set(), planVerdictsByActivity: new Map([['act-kcal', verdict]]) },
    );
  const numbersIn = (value: unknown): number[] => {
    if (typeof value === 'number') return [value];
    if (Array.isArray(value)) return value.flatMap(numbersIn);
    if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
    return [];
  };

  it.each(viewers)('leak probe, %s: the calories are nowhere in the item', (_who, viewer) => {
    expect(numbersIn(projectAs([], viewer))).toContain(CALORIES);
    const item = projectAs(['calories'], viewer);
    expect(item.activity!.calories).toBeNull();
    expect(numbersIn(item)).not.toContain(CALORIES);
  });

  it('blanks numeric-string calories from the database too', () => {
    expect(projectAs([], viewers[1][1], { calories: '731' }).activity!.calories).toBe(CALORIES);
    expect(projectAs(['calories'], viewers[1][1], { calories: '731' }).activity!.calories).toBeNull();
  });

  it('takes nothing else with it: pace, heart rate, the bands and the ring all ship', () => {
    const shown = projectAs([]).activity!;
    const item = projectAs(['calories']);
    const a = item.activity!;
    expect(item.paceHidden).toBe(false);
    expect(a).toMatchObject({ averagePace: 293, averageHr: 151, maxHr: 177, distance: 2600, duration: 762 });
    expect(a.lapBands).toEqual(shown.lapBands);
    expect(a.stepBands).toEqual(shown.stepBands);
    expect(a.stepBands!.map((b) => b.hr)).toEqual([139, 168, 143]);
    expect(a.planVerdict).toEqual(verdict);
  });

  it('withoutHeartRate (pack story) keeps a calorie mask in place', () => {
    const a = withoutHeartRate(projectAs(['calories'])).activity!;
    expect(a.calories).toBeNull();
    expect(a.averageHr).toBeNull();
    expect(a.hrTrace).toBeNull();
  });
});

// The club's own card: a "new club record" achievement (lib/records/club-record-card.ts)
// carries the record times in its payload, and a hidden `pace` on the card takes both
// times out through the same chokepoint — for every viewer, the record holder included.
describe('feed projection — club record card with hidden pace', () => {
  const recordPayload = (hiddenFields?: unknown) => ({
    kind: 'club_record',
    bucketKey: '5k',
    athleteId: 'athlete-1',
    name: 'Tal Boren',
    seconds: 1093,
    activityId: 'act-rec',
    date: '2026-11-13',
    previous: { name: 'Noa', seconds: 1101, date: '2026-10-02' },
    ...(hiddenFields === undefined ? {} : { hiddenFields }),
  });
  const viewers = [
    { viewerAthleteId: 'athlete-1', viewerIsStaff: false },
    { viewerAthleteId: 'athlete-2', viewerIsStaff: false },
    { viewerAthleteId: null, viewerIsStaff: true },
  ];
  const projectAs = (payload: unknown, viewer = viewers[1]) =>
    projectFeedItem({ ...baseRow, type: 'achievement', payload }, { ...viewer, likedItemIds: new Set() });

  it.each(viewers)('pace hidden (%j): no time on the card, the record itself still news', (viewer) => {
    const item = projectAs(recordPayload(['pace']), viewer);
    const p = item.payload as unknown as ReturnType<typeof recordPayload>;
    expect(item.paceHidden).toBe(true);
    expect(p.seconds).toBeNull();
    expect(p.previous).toMatchObject({ name: 'Noa', seconds: null });
    expect(p).toMatchObject({ kind: 'club_record', bucketKey: '5k', name: 'Tal Boren' });
    expect(JSON.stringify(item)).not.toMatch(/1093|1101/);
  });

  it('pace visible: both times ship', () => {
    for (const hidden of [undefined, [], ['calories', 'heart_rate']]) {
      const p = projectAs(recordPayload(hidden)).payload as unknown as ReturnType<typeof recordPayload>;
      expect(p.seconds).toBe(1093);
      expect(p.previous?.seconds).toBe(1101);
    }
  });

  it('a first record with no previous holder masks cleanly', () => {
    const p = projectAs({ ...recordPayload(['pace']), previous: null }).payload as unknown as ReturnType<typeof recordPayload>;
    expect(p.seconds).toBeNull();
    expect(p.previous).toBeNull();
  });

  it('leaves a payload that is not a club record untouched, hidden pace or not', () => {
    const other = { kind: 'pr', distance: '5k', seconds: 1093, hiddenFields: ['pace'] };
    expect(projectAs(other).payload).toEqual(other);
  });
});
