/**
 * The shapes the activity detail UI works in. Extracted from ActivityFeed so the
 * feed's tap-through detail page and the activities list render the same run the
 * same way — two copies of this drifted apart once already.
 */

export interface Split {
  distance: number;
  duration: number;
  averagePace: number;
  averageHR: number | null;
  elevationGain: number | null;
  elevationLoss?: number | null;
  /** Steps per minute, per kilometre. Garmin laps only. */
  averageCadence?: number | null;
  /** Watts, per kilometre — only when a power meter measured it. */
  averagePower?: number | null;
  /** Garmin's performance condition, -20..+20. From the trace, so Garmin runs only. */
  performanceCondition?: number | null;
}

export interface ActivityEntry {
  id: string;
  athlete_id: string;
  /** 'garmin' | 'strava' — the details route returns it; list rows may not. */
  source?: string | null;
  garmin_activity_id: number;
  activity_name: string;
  activity_type: string;
  /** What the plan says of the workout this run matched. Not there: no match, not asked, or not this viewer's to know. */
  plan_kind?: 'quality' | 'long' | 'easy';
  start_time: string;
  distance: number;
  duration: number;
  moving_duration?: number;
  /** Wall clock, pauses included (migration 166); absent on older rows. */
  elapsed_duration?: number | null;
  average_pace: number | null;
  average_hr: number | null;
  max_hr: number | null;
  calories: number | null;
  elevation_gain: number | null;
  start_lat?: number | null;
  start_lng?: number | null;
  avg_cadence?: number | null;
  avg_stride_length?: number | null;
  vo2max?: number | null;
  lap_count?: number | null;
  location_name?: string | null;
  /** 1-10 effort and 0-4 feel, as logged by the athlete in the share sheet. */
  perceived_rpe?: number | null;
  perceived_feel?: number | null;
  /** Joined through athlete_activities.shoe_id. */
  shoe_name?: string | null;
  has_polyline?: boolean;
  gps_points?: Array<{ lat: number; lng: number }> | null;
  /**
   * The two jsonb columns as the list endpoint ships them — deliberately NOT
   * `Split[]`. Three writers have filled them in three shapes (Garmin laps,
   * Strava splits with `moving_time`, raw DTO passthrough) and `laps` is per lap
   * press rather than per kilometre, so typing them as splits is what let the UI
   * chart a 15-second stride as "km 14" at 0:00. Read them through
   * `displaySplits` (`lib/activities/km-splits.ts`); never render them directly.
   */
  splits?: unknown;
  laps?: unknown;
  athlete_name?: string;
  /** From the details route's athletes embed — the run page's header avatar. */
  athlete_avatar_url?: string | null;
}

export interface ActivityDetailsData {
  /** The coach's name for the day's quality session, when this run is it (lib/activities/quality-name.ts). */
  qualityName?: string | null;
  /** The reps' target pace for this runner's pack (lib/activities/rep-target.ts). */
  repTarget?: import('@/lib/activities/rep-target').RepTarget | null;
  gpsPoints: Array<{ lat: number; lng: number }>;
  splits: Split[];
  /**
   * The activity row itself, so a caller that only has an id (the detail page,
   * arrived at from a feed card) doesn't need a second request. The list screens
   * already hold this and pass their own row instead.
   */
  activity?: ActivityEntry | null;
  /** Garmin-era per-activity summary. Present only for rows synced with it. */
  summary?: {
    calories?: number | null;
    averageRunCadence?: number | null;
    strideLength?: number | null;
    vO2MaxValue?: number | null;
    trainingEffect?: number | null;
    anaerobicTrainingEffect?: number | null;
    perceivedRpe?: number | null;
    perceivedFeel?: number | null;
  } | null;
}
