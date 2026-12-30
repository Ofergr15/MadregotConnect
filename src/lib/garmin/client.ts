import { GarminConnect } from 'garmin-connect';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import { GarminAuth, GarminWorkout, GarminActivity } from './types';
import {
  assertWorkoutOnAccount,
  readCalendarWorkouts,
  readCreatedWorkoutId,
  readGarminId,
  readScheduleConfirmation,
  type ScheduleConfirmation,
} from './delivery';
import { decrypt } from '../encryption';
import { parseActivityStream, polylineFromDetails, type ParsedStream } from './streams';
import { garminCall } from '@/lib/outbound/garmin-gateway';

const GC_API = 'https://connectapi.garmin.com';

/** The two verbs of garmin-connect's internal HttpClient this file uses; answers are untyped JSON. */
type GarminLibHttp = {
  get(url: string, config?: object): Promise<any>;
  post(url: string, data?: unknown): Promise<any>;
};

/**
 * The library's current OAuth2 token object. garmin-connect swaps it for a new object when it
 * refreshes (its `exchange`), so identity before/after a call says whether this call also spent
 * a refresh — the hidden extra Garmin request the gateway doc's PR 2 is about. Never read further.
 */
function oauth2Ref(gc: unknown): unknown {
  return (gc as { client?: { oauth2Token?: unknown } } | null)?.client?.oauth2Token;
}

/** garmin-connect's own refresh calls (its spelling), reached through its HttpClient, which is not exported. */
type GarminLibRefresh = {
  checkTokenVaild?(): Promise<void>;
  refreshOauth2Token?(): Promise<void>;
  client?: { defaults?: Record<string, unknown> };
};

/** The library's text for an HTTP refusal: `ERROR: (401), Unauthorized, {...}`. */
const LIB_401 = /^ERROR: \(401\)/;

export class GarminClient {
  private gc: GarminConnect;
  private auth: GarminAuth;
  /** Tokens the list call refreshed, until they are written back: `auth` stays what the row held (persist-tokens compares). */
  private fresh: { oauth1?: unknown; oauth2?: unknown } | null = null;
  /** getWellness is called once per night in a row; loading the stored token each time re-refreshes it each time. */
  private wellnessSession = false;
  /** Logged only as a hash by the outbound gateway: the caller's athlete id, else the login email. */
  private accountRef: string | null;

  constructor(auth: GarminAuth | string, accountRef?: string | null) {
    if (typeof auth === 'string') {
      this.auth = decrypt(auth) as GarminAuth;
    } else {
      this.auth = auth;
    }
    this.gc = new GarminConnect({
      username: this.auth.email,
      password: '',
    });
    setGarminTimeout(this.gc);
    this.accountRef = accountRef ?? (this.auth.email?.includes('@') ? this.auth.email : null);
  }

  /**
   * Every library call goes through here: one gateway line per call (lib/outbound/gateway.ts),
   * flagged `oauth2Refreshed` when garmin-connect refreshed the token on the way.
   */
  /** The library's own authenticated HTTP client (not exported by garmin-connect, hence the shape). */
  private http(): GarminLibHttp {
    return (this.gc as unknown as { client: GarminLibHttp }).client;
  }

  private call<T>(op: string, endpoint: string, fn: () => Promise<T>): Promise<T> {
    const before = oauth2Ref(this.gc);
    return garminCall({ op, endpoint, account: this.accountRef, annotate: () => ({ oauth2Refreshed: before != null && oauth2Ref(this.gc) !== before }) }, fn);
  }

  static async authenticate(email: string, password: string): Promise<GarminAuth> {
    const gc = new GarminConnect({ username: email, password });
    setGarminTimeout(gc);
    // One gateway line for the library's whole SSO + OAuth login sequence.
    await garminCall({ op: 'login', endpoint: '/sso/signin', account: email }, () => gc.login());
    const tokens = gc.exportToken();

    return {
      email,
      tokens: tokens as unknown as Record<string, unknown>,
      lastAuth: new Date().toISOString(),
    };
  }

  /**
   * SSO ticket → OAuth1 → OAuth2 with the library's own client (/api/garmin/ticket-auth). Moved
   * here unchanged from the route so the route never touches garmin-connect: same client
   * (username/password empty, no timeout set — as before), same two calls, same exported tokens.
   */
  static async exchangeTicket(ticket: string): Promise<Record<string, unknown>> {
    const gc = new GarminConnect({ username: '', password: '' });
    const client = (gc as unknown as { client: { getOauth1Token(t: string): Promise<unknown>; getOauth2Token(o: unknown): Promise<unknown> } }).client;
    const oauth1 = await garminCall({ op: 'oauth_preauthorized', endpoint: `${GC_API}/oauth-service/oauth/preauthorized` }, () => client.getOauth1Token(ticket));
    await garminCall({ op: 'oauth_exchange', endpoint: `${GC_API}/oauth-service/oauth/exchange/user/2.0` }, () => client.getOauth2Token(oauth1));
    return gc.exportToken() as unknown as Record<string, unknown>;
  }

  async restoreSession(): Promise<void> {
    const tokens = this.fresh ?? this.auth.tokens;
    if (tokens) {
      const { oauth1, oauth2 } = tokens as any;
      if (oauth1 && oauth2) {
        this.gc.loadToken(oauth1, oauth2);
      }
    }
  }

  /**
   * For lib/garmin/persist-tokens.ts (Q-188 PR 2): the credential this client was built from,
   * and the tokens the library holds now (null before any call loaded them). The library swaps
   * in a new oauth2 when it refreshes an expired one, which is what the caller writes back.
   */
  garminTokenSnapshot(): { loaded: GarminAuth; current: { oauth1?: unknown; oauth2?: unknown } | null } {
    let current: { oauth1?: unknown; oauth2?: unknown } | null = null;
    try {
      current = this.gc.exportToken() as unknown as { oauth1?: unknown; oauth2?: unknown };
    } catch {
      current = null;
    }
    return { loaded: this.auth, current };
  }

  /** After a write-back: later restoreSession() calls load the stored-and-fresh token. */
  adoptTokens(tokens: { oauth1?: unknown; oauth2?: unknown }): void {
    this.auth = { ...this.auth, tokens: { ...(this.auth.tokens ?? {}), ...tokens } };
    this.fresh = null;
  }

  /**
   * Run `fn` with the token refreshed first, never by the library's 401 interceptor (25.12).
   *
   * That interceptor keeps `isRefreshing` for the whole process and clears it only when the refresh worked: after one
   * failed refresh every later account with an expired token waits for an answer that never comes. The library's own
   * `checkTokenVaild` refreshes by `expires_at` without that flag. `_retry` is the interceptor's own "already tried"
   * mark: with it a 401 is thrown and not waited on, so a token Garmin ends early is refreshed here, once.
   */
  private async withOwnRefresh<T>(fn: () => Promise<T>): Promise<T> {
    const lib = (this.gc as unknown as { client?: GarminLibRefresh }).client;
    const defaults = lib?.client?.defaults;
    if (!lib?.checkTokenVaild || !lib.refreshOauth2Token || !defaults) return fn();
    const before = oauth2Ref(this.gc);
    defaults._retry = true;
    try {
      await boundedRefresh(lib.checkTokenVaild());
      try {
        return await fn();
      } catch (err) {
        if (oauth2Ref(this.gc) !== before || !LIB_401.test(err instanceof Error ? err.message : '')) throw err;
        await boundedRefresh(lib.refreshOauth2Token());
        return await fn();
      }
    } finally {
      delete defaults._retry;
    }
  }

  /**
   * Last night's sleep and resting heart rate, for the morning of `date`
   * (YYYY-MM-DD — Garmin files a night under the day you wake up).
   *
   * One request: the daily-sleep payload carries the resting HR too. Null for a
   * value the watch didn't record (no watch worn, or the phone hasn't synced
   * yet) — never zero, since a zero would average into the week as a real night.
   */
  async getWellness(date: string): Promise<WellnessNight> {
    if (!this.wellnessSession) {
      await this.restoreSession();
      this.wellnessSession = true;
    }
    // Noon UTC, so the library's local-date formatting lands on `date` in any server timezone.
    const data = (await this.call('wellness_sleep', `${GC_API}/sleep-service/sleep/dailySleepData`, () => this.gc.getSleepData(new Date(`${date}T12:00:00Z`)))) as any;
    const night = parseSleepPayload(data);
    if (night.sleepSeconds == null && night.restingHr == null) noteEmptyWellness(data);
    return night;
  }

  /**
   * Create the workout on the athlete's Garmin account. Throws rather than
   * returning a placeholder id when Garmin's response carries none — see
   * `readCreatedWorkoutId`; a caller that gets a string back from here is
   * holding an id Garmin issued.
   */
  async createWorkout(workout: GarminWorkout): Promise<string> {
    await this.restoreSession();
    const response = await this.call('workout_create', `${GC_API}/workout-service/workout`, () => this.gc.addWorkout(workout as any));
    return readCreatedWorkoutId(response);
  }

  /**
   * Put the workout on a date in the athlete's Garmin calendar, and return what
   * Garmin says it did — this response used to be thrown away, which is why a
   * schedule landing on the wrong day was invisible.
   */
  async scheduleWorkout(workoutId: string, date: string): Promise<ScheduleConfirmation> {
    if (!workoutId) {
      throw new Error('scheduleWorkout called without a workout id');
    }
    await this.restoreSession();
    const url = `${GC_API}/workout-service/schedule/${workoutId}`;
    const response = await this.call('workout_schedule', url, () => this.http().post(url, { date }));
    return readScheduleConfirmation(response, date);
  }

  /**
   * Read a workout back off the account: proof that the create + schedule writes
   * actually stuck, rather than "the POSTs didn't throw". This is as far as
   * verification can go — Garmin exposes nothing about what a *device* holds, so
   * a confirmed workout is one the watch will pull on its next sync, not one
   * already on the wrist.
   *
   * Retried once, because the only expected failure of an immediate read-after-
   * write is a transient one and a false negative here would mark a perfectly
   * good push as failed.
   */
  async verifyWorkoutOnAccount(workoutId: string): Promise<void> {
    await this.restoreSession();
    try {
      assertWorkoutOnAccount(await this.call('workout_verify', `${GC_API}/workout-service/workout/${workoutId}`, () => this.gc.getWorkoutDetail({ workoutId })), workoutId);
    } catch (first) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      try {
        assertWorkoutOnAccount(await this.call('workout_verify', `${GC_API}/workout-service/workout/${workoutId}`, () => this.gc.getWorkoutDetail({ workoutId })), workoutId);
      } catch {
        throw first;
      }
    }
  }

  /**
   * Is this workout still on the athlete's account? The check after a delete (one-day
   * session, 2026-10-18): only Garmin saying "not there" counts as removed. A 404, or a
   * read that comes back without the workout, is `false`; any other failure throws, so
   * an outage never reads as a clean removal.
   */
  async workoutExists(workoutId: string): Promise<boolean> {
    await this.restoreSession();
    try {
      const detail = await this.call('workout_exists', `${GC_API}/workout-service/workout/${workoutId}`, () => this.gc.getWorkoutDetail({ workoutId }));
      return readGarminId((detail as { workoutId?: unknown } | null | undefined)?.workoutId) === workoutId;
    } catch (err) {
      const e = err as { response?: { status?: number }; message?: string };
      const status = e.response?.status ?? Number(/\((\d{3})\)/.exec(e.message || '')?.[1]);
      if (status === 404 || status === 410) return false;
      throw err;
    }
  }

  /**
   * Which workouts are on which day of the runner's own calendar, in the month of `date`. It reads only, and throws when it
   * was not read. Garmin counts the months of this address from 0.
   */
  async workoutsInMonthOf(date: string): Promise<Array<{ workoutId: string; date: string | null }>> {
    await this.restoreSession();
    const url = `${GC_API}/calendar-service/year/${Number(date.slice(0, 4))}/month/${Number(date.slice(5, 7)) - 1}`;
    return readCalendarWorkouts(await this.call('calendar_month', url, () => this.http().get(url)));
  }

  async deleteWorkout(workoutId: string): Promise<void> {
    if (!workoutId) {
      // Rows written before createWorkout started throwing can hold an empty id.
      // The package's own guard says "Missing workout", which reads like a bug in
      // the call rather than a delivery that never happened.
      throw new Error('deleteWorkout called without a workout id — nothing was ever created to delete');
    }
    await this.restoreSession();
    await this.call('workout_delete', `${GC_API}/workout-service/workout/${workoutId}`, () => this.gc.deleteWorkout({ workoutId }));
  }

  /**
   * The athlete's Garmin Connect account settings — `userData.gender`,
   * `userData.birthDate`, and the height/weight/activityLevel nobody asks for yet.
   *
   * Read by the profile auto-fill (lib/providers/profile.ts) so a member who has
   * connected a watch isn't also asked to type their date of birth into a form.
   * Returned untyped on purpose: the garmin-connect typings declare most of
   * `userData` as `unknown`, and the fill normalises every value it uses anyway.
   */
  async getUserSettings(): Promise<unknown> {
    await this.restoreSession();
    return this.call('user_settings', `${GC_API}/userprofile-service/userprofile/user-settings/`, () => this.gc.getUserSettings());
  }

  async getActivities(start = 0, limit = 20): Promise<GarminActivity[]> {
    await this.restoreSession();
    const raw = await this.call('activities_list', `${GC_API}/activitylist-service/activities/search/activities`, () => this.withOwnRefresh(() => this.gc.getActivities(start, limit))) as any[];
    // The calls after the list (details, trace) load this token, not the expired one of the row again.
    const { loaded, current } = this.garminTokenSnapshot();
    if (current && current.oauth2 !== (loaded.tokens as { oauth2?: unknown } | undefined)?.oauth2) this.fresh = current;
    return raw.map(a => ({
      activityId: a.activityId,
      activityName: a.activityName || '',
      activityType: a.activityType?.typeKey || 'unknown',
      startTimeLocal: a.startTimeLocal || '',
      distance: a.distance || 0,
      duration: a.duration || 0,
      movingDuration: a.movingDuration || a.duration || 0,
      averageSpeed: a.averageSpeed || 0,
      maxSpeed: a.maxSpeed || 0,
      averageHR: a.averageHR || null,
      maxHR: a.maxHR || null,
      calories: a.calories || 0,
      elevationGain: a.elevationGain || null,
      elevationLoss: a.elevationLoss || null,
      averageRunningCadence: a.averageRunningCadenceInStepsPerMinute || a.averageRunningCadence || null,
      avgStrideLength: a.avgStrideLength || null,
      vO2MaxValue: a.vO2MaxValue || null,
      lapCount: a.lapCount || null,
      locationName: a.locationName || null,
      startLatitude: a.startLatitude || null,
      startLongitude: a.startLongitude || null,
      endLatitude: a.endLatitude || null,
      endLongitude: a.endLongitude || null,
      hasPolyline: a.hasPolyline || false,
      steps: a.steps || null,
      workoutId: readGarminId(a.workoutId),
      elapsedDuration: typeof a.elapsedDuration === 'number' ? a.elapsedDuration : null,
      aerobicTrainingEffect: typeof a.aerobicTrainingEffect === 'number' ? a.aerobicTrainingEffect : null,
      anaerobicTrainingEffect: typeof a.anaerobicTrainingEffect === 'number' ? a.anaerobicTrainingEffect : null,
      trainingEffectLabel: typeof a.trainingEffectLabel === 'string' ? a.trainingEffectLabel : null,
      activityTrainingLoad: typeof a.activityTrainingLoad === 'number' ? a.activityTrainingLoad : null,
    }));
  }

  async getActivityFull(activityId: number): Promise<any> {
    await this.restoreSession();
    return this.call('activity_full', `${GC_API}/activity-service/activity/${activityId}`, () => this.gc.getActivity({ activityId }));
  }

  /**
   * `maxChartSize` is how many samples Garmin will return from the trace, and it is
   * a resolution decision, not a size one. At 2000 a 90-minute run comes back at
   * one sample every 2.7 s, which cannot show a 15-second stride at all and blurs
   * the boundaries of a 400 m rep. Asking for 12000 gets the watch's native ~1 Hz
   * for any run up to about three hours; Garmin caps it silently if it disagrees,
   * which is why the actual interval is measured and stored rather than assumed.
   *
   * The polyline stays at 2000 — that one is genuinely a size decision, and a map
   * does not get better past a couple of thousand points.
   */
  async getActivityDetails(activityId: number, maxChartSize = 2000): Promise<any> {
    await this.restoreSession();
    // Use the library's internal HTTP client which handles auth properly
    const url = `${GC_API}/activity-service/activity/${activityId}/details`;
    return this.call('activity_details', url, () => this.http().get(url, { params: { maxChartSize, maxPolylineSize: 2000 } }));
  }

  /**
   * The route AND the per-sample trace from ONE details call.
   *
   * The sync used to call this endpoint for the polyline and discard the trace in
   * the same response — the data that answers "did they run the 20 km at 4:25, and
   * did the 8 strides happen" was being thrown away once per activity. Callers that
   * only want the map should keep using `getActivityGpsPoints`.
   *
   * Never throws: a missing trace must cost a run its verdict, not its sync.
   */
  async getActivityTrace(activityId: number, expectedDistanceM?: number): Promise<{
    gpsPoints: Array<{ lat: number; lng: number }>;
    stream: ParsedStream | null;
  }> {
    try {
      const details = await this.getActivityDetails(activityId, 12000);
      return {
        gpsPoints: polylineFromDetails(details),
        stream: parseActivityStream(details, expectedDistanceM),
      };
    } catch {
      return { gpsPoints: [], stream: null };
    }
  }

  /**
   * Fetch the GPS route as [{lat,lng}]. Returns [] when the activity has no GPS
   * (treadmill/indoor) or on any error, so callers can persist a definitive
   * "no route" value.
   */
  async getActivityGpsPoints(activityId: number): Promise<Array<{ lat: number; lng: number }>> {
    try {
      const details = await this.getActivityDetails(activityId);
      const poly = details?.geoPolylineDTO?.polyline;
      if (Array.isArray(poly)) {
        return poly
          .filter((p: any) => p?.lat != null && p?.lon != null)
          .map((p: any) => ({ lat: p.lat, lng: p.lon }));
      }
      return [];
    } catch {
      return [];
    }
  }

  /**
   * The structured workout this activity was run from, as the DEVICE had it.
   *
   * Not the same thing as fetching `workout-service/workout/{workoutId}`: most of
   * these workouts belong to the coach's account rather than the athlete's, and that
   * endpoint answers 403 for them. This one hangs off the activity, so the athlete's
   * own session can always read it — and it returns the step list Garmin numbered,
   * which is what a lap's `wktStepIndex` points into.
   *
   * `[]` for a run not started from a workout (most runs) and on any error: a run's
   * verdict may go without this, its sync may not.
   */
  async getActivityWorkout(activityId: number): Promise<any[]> {
    await this.restoreSession();
    try {
      const url = `${GC_API}/activity-service/activity/${activityId}/workouts`;
      const data = await this.call('activity_workout', url, () => this.http().get(url));
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  /** Strength sets (lib/activities/strength.ts narrows them). Null on any error: the session is stored without sets. */
  async getExerciseSets(activityId: number): Promise<unknown> {
    await this.restoreSession();
    try {
      const url = `${GC_API}/activity-service/activity/${activityId}/exerciseSets`;
      return await this.call('activity_exercise_sets', url, () => this.http().get(url));
    } catch {
      return null;
    }
  }

  async getActivitySplits(activityId: number): Promise<any[]> {
    await this.restoreSession();
    try {
      const url = `${GC_API}/activity-service/activity/${activityId}/splits`;
      const data = await this.call('activity_splits', url, () => this.http().get(url));
      return data?.lapDTOs || data?.splits || [];
    } catch {
      return [];
    }
  }

  /**
   * The admin probe in /api/garmin/sync-activities: the raw library list, untouched, so every key
   * Garmin sends is visible. No restoreSession — exactly the call the route made before.
   */
  async rawActivitiesProbe(start: number, limit: number): Promise<unknown> {
    return this.call('activities_probe', `${GC_API}/activitylist-service/activities/search/activities`, () => this.gc.getActivities(start, limit));
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.restoreSession();
      await this.call('connection_test', `${GC_API}/userprofile-service/userprofile/user-settings/`, () => this.gc.getUserSettings());
      return true;
    } catch {
      return false;
    }
  }
}

// ── The daily-sleep payload, read ─────────────────────────────────────────────
export type WellnessNight = {
  sleepSeconds: number | null; restingHr: number | null; sleepScore: number | null;
  /** Bedtime / wake, the athlete's wall clock as 'YYYY-MM-DDTHH:MM:SS' (Garmin's *TimestampLocal, UTC-shaped). Null = not reported. */
  sleepStartLocal: string | null; sleepEndLocal: string | null;
};

/** Garmin's `sleepStartTimestampLocal` (ms, local wall clock read as UTC) → 'YYYY-MM-DDTHH:MM:SS'. */
export function localStamp(v: unknown): string | null {
  const ms = Number(v);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19);
}

/**
 * One `sleep-service/sleep/dailySleepData` answer → the night's numbers. Null for a value
 * the watch didn't record (no watch worn, the phone hasn't synced yet, or a device with no
 * sleep score) — never zero, since a zero would average into the week as a real night.
 *
 * The sleep score is Garmin's 0-100 overall score at `dailySleepDTO.sleepScores.overall.value`
 * (garmin-connect 1.6 `SleepDTO`). It arrives in the same answer as the sleep time, so storing
 * it costs no extra call. Garmin answers 0 for a night it could not score; outside 1-100 is
 * treated the same way.
 */
export function parseSleepPayload(data: unknown): WellnessNight {
  const d = data as { dailySleepDTO?: { sleepTimeSeconds?: unknown; sleepStartTimestampLocal?: unknown; sleepEndTimestampLocal?: unknown; sleepScores?: { overall?: { value?: unknown } } }; restingHeartRate?: unknown } | null;
  const sleep = Number(d?.dailySleepDTO?.sleepTimeSeconds);
  const rhr = Number(d?.restingHeartRate);
  const rawScore = d?.dailySleepDTO?.sleepScores?.overall?.value;
  const score = rawScore == null ? NaN : Number(rawScore);
  return {
    sleepSeconds: Number.isFinite(sleep) && sleep > 0 ? Math.round(sleep) : null,
    restingHr: Number.isFinite(rhr) && rhr > 0 ? Math.round(rhr) : null,
    sleepScore: Number.isFinite(score) && score > 0 && score <= 100 ? Math.round(score) : null,
    sleepStartLocal: localStamp(d?.dailySleepDTO?.sleepStartTimestampLocal),
    sleepEndLocal: localStamp(d?.dailySleepDTO?.sleepEndTimestampLocal),
  };
}

// ── Diagnostics: what an empty wellness answer looked like (2026-10-11) ──────
// Garmin answering 200 with no sleep and no resting HR is indistinguishable, in
// the stored rows, from a watch not worn at night. The cron logs the top-level
// keys of the first few such answers so a changed response shape shows up.
const emptyShapes: string[] = [];
function noteEmptyWellness(data: unknown) {
  if (emptyShapes.length >= 3) return;
  const keys = data && typeof data === 'object' ? Object.keys(data as object).slice(0, 12).join(',') : String(data);
  const dto = (data as { dailySleepDTO?: Record<string, unknown> } | null)?.dailySleepDTO;
  const dtoKeys = dto && typeof dto === 'object' ? Object.keys(dto).slice(0, 8).join(',') : 'none';
  emptyShapes.push(`keys=[${keys}] dto=[${dtoKeys}]`);
}
/** The shapes noted since the last call, cleared on read. */
export function emptyWellnessShapes(): string[] {
  return emptyShapes.splice(0, emptyShapes.length);
}


/**
 * garmin-connect builds its own axios instance with no timeout, so a hung Garmin call held the
 * cron function until Vercel killed it. Its HttpClient is not exported, hence the shape check.
 */
export function setGarminTimeout(gc: unknown, timeoutMs = OUTBOUND_TIMEOUT_MS.garmin): boolean {
  const axiosInstance = (gc as { client?: { client?: { defaults?: { timeout?: number } } } })?.client?.client;
  if (!axiosInstance?.defaults) return false;
  axiosInstance.defaults.timeout = timeoutMs;
  return true;
}

/** The refresh starts with a request the library sends with no timeout of its own (its consumer key), so it is bounded here. */
function boundedRefresh(work: Promise<void>, ms = OUTBOUND_TIMEOUT_MS.garmin): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Garmin token refresh timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
