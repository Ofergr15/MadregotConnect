import { DEFAULT_HR_TOLERANCE_BPM, DEFAULT_TOLERANCES } from './adherence';

// Coach-level academy configuration, stored as one JSON blob in academy_settings.
// Every field has a default so the app works before anything is saved.
export interface AcademySettings {
  // Benchmark tests that exist (drives result entry + leaderboards). First is default.
  tests: string[];
  // Adherence tolerances: distance/duration are fractions (0.15 = ±15%); pace is
  // ± SECONDS per km (5 → a 5:00 target is good from 4:55 to 5:05).
  // hrBpm is ± BEATS around a planned heart-rate band, for the sessions the coach
  // writes in HR rather than pace (see segments.ts, assessHr).
  tolerances: { distance: number; duration: number; paceSec: number; hrBpm: number; /** Never saved: the club's switch, put here for whoever grades (settings-server). */ noKmByTime?: true };
  // Push pace-zone alerting for academy athletes (the "old model"). When false,
  // even academy athletes get info-only pace (no beep). Off unless somebody turned it on
  // (Ofer, 25.12): a setting that is missing or was not read never makes a watch beep.
  paceAlerts: boolean;
  // Weekly report delivery.
  report: { on: boolean; recipients: string[]; day: number }; // on: the weekly mail goes out at all (off until staff turn it on, Ofer 2027-01-01); day: 0=Sun..6=Sat (default Mon=1)
  // How many trainees one coach takes (1:1 training). Drives "N פנויים", the
  // recommended coach in every coach picker, and the home's smart suggestions.
  coachCapacity: number;
  // How many trainees one pack (band) takes — academy doc p.2, Academy Teams: "עד 20 רצים בדבוקה".
  // A soft cap: assigning past it is allowed, and the band rollup says the pack is over.
  packCapacity: number;
  // One message a day to a trainee's own academy coaches when `count` planned runs in a row were missed
  // (missed-streak-server.ts). Off until a manager turns it on, and it also needs `academy_missed_streak`.
  missedStreak: { on: boolean; count: number };
  // The coach suggested for every applicant to ONLINE (Ofer, 2.1.2027: one, and easy to change). An athlete id, never a name; null = none is suggested.
  onlineCoachId: string | null;
}

export const DEFAULT_COACH_CAPACITY = 8;
export const DEFAULT_PACK_CAPACITY = 20;
export const MAX_COACH_CAPACITY = 50;
export const MIN_MISSED_STREAK = 2;
export const MAX_MISSED_STREAK = 6;

export const DEFAULT_ACADEMY_SETTINGS: AcademySettings = {
  tests: ['2000m'],
  tolerances: { ...DEFAULT_TOLERANCES, hrBpm: DEFAULT_HR_TOLERANCE_BPM },
  paceAlerts: false,
  report: { on: false, recipients: [], day: 1 },
  coachCapacity: DEFAULT_COACH_CAPACITY,
  packCapacity: DEFAULT_PACK_CAPACITY,
  missedStreak: { on: false, count: 3 },
  onlineCoachId: null,
};

// Merge a stored (possibly partial / legacy) blob onto the defaults.
export function normalizeSettings(raw: any): AcademySettings {
  const d = DEFAULT_ACADEMY_SETTINGS;
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    tests: Array.isArray(r.tests) && r.tests.length
      ? r.tests.map((t: any) => String(t)).filter(Boolean)
      : [...d.tests],
    tolerances: {
      distance: numOr(r.tolerances?.distance, d.tolerances.distance),
      duration: numOr(r.tolerances?.duration, d.tolerances.duration),
      paceSec: numOr(r.tolerances?.paceSec, d.tolerances.paceSec),
      hrBpm: numOr(r.tolerances?.hrBpm, d.tolerances.hrBpm),
    },
    paceAlerts: typeof r.paceAlerts === 'boolean' ? r.paceAlerts : d.paceAlerts,
    report: {
      on: r.report?.on === true,
      recipients: Array.isArray(r.report?.recipients)
        ? r.report.recipients.map((s: any) => String(s).trim()).filter(Boolean)
        : [...d.report.recipients],
      day: Number.isInteger(r.report?.day) && r.report.day >= 0 && r.report.day <= 6
        ? r.report.day
        : d.report.day,
    },
    coachCapacity: capacityOr(r.coachCapacity, d.coachCapacity),
    packCapacity: capacityOr(r.packCapacity, d.packCapacity),
    missedStreak: {
      // Only a plain true: nothing is ever sent on a value nobody chose.
      on: r.missedStreak?.on === true,
      count: Number.isInteger(r.missedStreak?.count) && r.missedStreak.count >= MIN_MISSED_STREAK && r.missedStreak.count <= MAX_MISSED_STREAK
        ? r.missedStreak.count
        : d.missedStreak.count,
    },
    onlineCoachId: typeof r.onlineCoachId === 'string' && r.onlineCoachId.trim() ? r.onlineCoachId.trim() : null,
  };
}

/** A whole number of seats, 1..MAX_COACH_CAPACITY; anything else falls back. */
function capacityOr(v: any, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const whole = Math.round(n);
  return whole >= 1 && whole <= MAX_COACH_CAPACITY ? whole : fallback;
}

function numOr(v: any, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
