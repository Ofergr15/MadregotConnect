// The native first-run checklist (BUILD-BRIEF gap 5): four steps, each skippable,
// resumable from the feed. Progress lives on the server (athletes.setup_progress,
// migration 189) so a reinstall resumes where it stopped.
//
// What can be DERIVED is never stored: a watch is connected when Garmin or Strava
// is (Apple Health is device-only, so the app reports it as `watch: 'apple'`), and
// a photo is set when avatar_url is. What only the person can say — they answered
// the notification prompt, confirmed or asked to change their pack — is stored.

export const SETUP_STEPS = ['watch', 'notifications', 'group', 'photo'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export interface SetupProgress {
  watch?: 'apple' | 'skipped';
  notifications?: 'granted' | 'denied' | 'skipped';
  group?: 'confirmed' | 'requested' | 'skipped';
  photo?: 'skipped';
  /** "אין לי Garmin" / "אין לי Strava": the person's own answer. A real connection always wins over it. */
  garmin?: 'none';
  strava?: 'none';
  dismissedAt?: string;
  completedAt?: string;
}

/** The values a client may write for each step — anything else is a 400. */
export const SETUP_VALUES: Record<SetupStep, readonly string[]> = {
  watch: ['apple', 'skipped'],
  notifications: ['granted', 'denied', 'skipped'],
  group: ['confirmed', 'requested', 'skipped'],
  photo: ['skipped'],
};

export type GarminStanding = 'connected' | 'none' | 'missing';

/**
 * What counts as a full connection (the owner, 31.12.2026): Garmin, unless the person said that they have none. Strava alone,
 * without that answer, is still `missing`. The one rule for the app's profile circle and for ניהול.
 */
export function garminStanding(input: { garminConnected: boolean; progress: SetupProgress | null | undefined }): GarminStanding {
  if (input.garminConnected) return 'connected';
  return input.progress?.garmin === 'none' ? 'none' : 'missing';
}

export type ConnectionPart = 'app' | 'garmin' | 'notifications' | 'photo';
export interface Connection { state: 'full' | 'partial'; missing: ConnectionPart[] }

/**
 * Connected in full, or in part and what is left (the owner, 31.12.2026: connecting is one process). In the order it is asked.
 * Strava is offered and never makes anybody partial. null = the devices could not be read, so nobody is told that they are missing.
 */
export function connectionOf(input: { opened: boolean; garmin: GarminStanding; notifications: boolean | null; photo: boolean }): Connection | null {
  if (input.notifications === null) return null;
  const missing: ConnectionPart[] = [];
  if (!input.opened) missing.push('app');
  if (input.garmin === 'missing') missing.push('garmin');
  if (!input.notifications) missing.push('notifications');
  if (!input.photo) missing.push('photo');
  return { state: missing.length ? 'partial' : 'full', missing };
}

export interface SetupState {
  steps: Record<SetupStep, { done: boolean; state: string | null }>;
  doneCount: number;
  complete: boolean;
  /** The first step not done — what the feed's resume card names. Skipped steps come back. */
  next: SetupStep | null;
  dismissed: boolean;
  /** What they said they do not have. Left out when nothing was said. */
  without?: ('garmin' | 'strava')[];
}

export function deriveSetup(input: {
  garminConnected: boolean;
  stravaConnected: boolean;
  avatarUrl: string | null | undefined;
  progress: SetupProgress | null | undefined;
}): SetupState {
  const p = input.progress || {};
  const watchVia = input.garminConnected ? 'garmin' : input.stravaConnected ? 'strava' : p.watch ?? null;
  const steps: SetupState['steps'] = {
    watch: { done: input.garminConnected || input.stravaConnected || p.watch === 'apple', state: watchVia },
    notifications: { done: p.notifications === 'granted' || p.notifications === 'denied', state: p.notifications ?? null },
    group: { done: p.group === 'confirmed' || p.group === 'requested', state: p.group ?? null },
    photo: { done: !!input.avatarUrl, state: input.avatarUrl ? 'set' : p.photo ?? null },
  };
  const doneCount = SETUP_STEPS.filter((s) => steps[s].done).length;
  const without = (['garmin', 'strava'] as const).filter((k) => p[k] === 'none');
  return {
    steps,
    doneCount,
    complete: doneCount === SETUP_STEPS.length,
    next: SETUP_STEPS.find((s) => !steps[s].done) ?? null,
    dismissed: !!p.dismissedAt,
    ...(without.length ? { without } : {}),
  };
}

/** Merge one client write into stored progress. Returns null for an invalid write. */
export function applySetupWrite(
  current: SetupProgress | null | undefined,
  write: { step?: unknown; value?: unknown; dismiss?: unknown },
  now = new Date(),
): SetupProgress | null {
  const next: SetupProgress = { ...(current || {}) };
  if (write.dismiss === true) {
    next.dismissedAt = now.toISOString();
    return next;
  }
  if (write.step === 'garmin' || write.step === 'strava') {
    if (write.value !== 'none') return null;
    next[write.step] = 'none';
    return next;
  }
  const step = write.step as SetupStep;
  if (!SETUP_STEPS.includes(step)) return null;
  if (typeof write.value !== 'string' || !SETUP_VALUES[step].includes(write.value)) return null;
  (next as Record<string, string>)[step] = write.value;
  return next;
}
