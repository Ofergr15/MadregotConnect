/**
 * RACE RESULTS v2 — what each caller gets (PURE). Members: the official list, then the unofficial one with its
 * tag, then names without a time. Staff: the same plus flags, candidates, decisions and the thresholds.
 * The tag copy lives in messages/{he,en}.json (raceResults.unofficialTag).
 */
import { createTranslator } from 'next-intl';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import {
  GAP_FLAG_RATIO, GAP_FLAG_SEC, WATCH_DISTANCE_TOLERANCE, WATCH_START_WINDOW_MS,
  buildLists, type DerivedRow, type RaceFrame, type WatchRef,
} from './match';

export type Locale = 'he' | 'en';
const MESSAGES = { he, en } as const;

/** `?locale=en` or an English Accept-Language → en; Hebrew otherwise (the club's default). */
export function pickLocale(request: Request): Locale {
  const q = new URL(request.url).searchParams.get('locale');
  if (q === 'en' || q === 'he') return q;
  return /^en\b/i.test(request.headers.get('accept-language') ?? '') ? 'en' : 'he';
}

export function unofficialTag(locale: Locale): string {
  return createTranslator({ locale, messages: MESSAGES[locale], namespace: 'raceResults' })('unofficialTag');
}

const publicWatch = (w: WatchRef | null, noPace = false) => (w ? { activityId: w.activityId, source: w.source, sec: w.sec, distanceM: w.distanceM, paceSecPerKm: noPace ? null : w.paceSecPerKm, hasMap: w.hasMap } : null);

export const THRESHOLDS = {
  distanceTolerance: WATCH_DISTANCE_TOLERANCE,
  startWindowMin: WATCH_START_WINDOW_MS / 60_000,
  gapFlagSec: GAP_FLAG_SEC,
  gapFlagRatio: GAP_FLAG_RATIO,
} as const;

/** `hidesPace`: this runner hid the pace on the run. The times stay, as on the run's own page. */
export function memberView(rows: DerivedRow[], frame: RaceFrame | null, locale: Locale, hidesPace: (r: DerivedRow) => boolean = () => false) {
  const lists = buildLists(rows);
  const tag = unofficialTag(locale);
  return {
    date: frame?.date ?? null,
    courseM: frame?.courseM ?? null,
    official: lists.official.map(({ place, row }) => ({
      place, athleteId: row.athleteId, name: row.name, bib: row.bib,
      officialSec: row.officialSec, paceSecPerKm: hidesPace(row) ? null : row.officialPaceSecPerKm,
      // A reference only: the place above is the official time's.
      watch: publicWatch(row.watch, hidesPace(row)),
    })),
    unofficial: lists.unofficial.map(({ place, row }) => ({
      place, athleteId: row.athleteId, name: row.name, bib: row.bib,
      tag, tagKey: 'raceResults.unofficialTag', watch: publicWatch(row.watch, hidesPace(row)),
    })),
    noTime: lists.noTime.map((r) => ({ athleteId: r.athleteId, name: r.name, bib: r.bib })),
    podium: lists.podium,
  };
}

export function staffView(rows: DerivedRow[], frame: RaceFrame | null, locale: Locale, linksReady: boolean) {
  const base = memberView(rows, frame, locale);
  const flagged = rows.filter((r) => r.flags.length);
  return {
    ...base,
    gunAt: frame?.gunAt ?? null,
    timeZone: frame?.timeZone ?? null,
    thresholds: THRESHOLDS,
    linksReady,
    flagged: flagged.length,
    runners: rows.map((r) => ({
      athleteId: r.athleteId, name: r.name, bib: r.bib, optOut: r.optOut, status: r.status,
      officialSec: r.officialSec, gapSec: r.gapSec, watch: r.watch, flags: r.flags, candidates: r.candidates, decision: r.decision,
    })),
  };
}
