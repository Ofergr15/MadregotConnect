/**
 * OFFICIAL RESULTS JOB (round 12, Valencia 2026-12-06). PURE: no DB, no fetch.
 *
 * On race day, from 11:00 to 16:00 Valencia time, every 5 minutes, the cron tick asks the
 * organizer's public results search for each of OUR runners' bibs (the same form POST the
 * results page makes in a browser: resultados.valenciaciudaddelrunning.com/{year}/maraton-buscar.php,
 * `txtdorsal=<bib>`; docs/race-poller-check.md has what it answers). The official chip time
 * ("Tiempo real") is stored as the runner's finish with the staff-entry rank, so the existing
 * results reconcile (results.ts: official chip time > Garmin > Strava > the rest) puts it first.
 *
 * THE ONE RULE: never attach a stranger's row to our runner. A row is ours only when
 *   1. its bib, normalised, EQUALS our normalised bib (a search by number also returns 12 for 1, 120…);
 *   2. exactly one such row came back (two rows with our bib = ambiguous);
 *   3. the name on the row carries our runner's surname (athletes.name is Latin);
 *   4. the category's sex letter, when both sides know it, matches the runner's gender.
 * Anything else is skipped and logged; nothing is written. Staff can still type the time by hand.
 *
 * Shape of the page (checked 2026-11-30, fixture src/__tests__/fixtures/valencia-2025-buscar-row.html):
 *   Pos. oficial | Dorsal | Pos. Cat. | Nombre | Tiempo oficial | Tiempo real | Promedio real | Categoría
 * Columns are found by their header text, never by position: a page whose header lacks "Dorsal" or
 * "Tiempo real" is a layout change and stops the round (`layout`), it is not guessed at.
 */
import { createTranslator } from 'next-intl';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import { formatClock, normalizeBib, parseClock } from './core';

/** Sent on every request, so the organizer can see who asks and why. No browser UA is faked. */
export const OFFICIAL_RESULTS_USER_AGENT = 'Madregot running club results check; contact via the club site';

/** The results window, relative to the gun (race_live_config.race_start_at): 08:15 start → 11:00 to 16:00. */
export const RESULTS_FROM_AFTER_START_MS = (2 * 60 + 45) * 60_000;
export const RESULTS_TO_AFTER_START_MS = (7 * 60 + 45) * 60_000;

/** One round every 5 minutes (the tick's own grid); a round is skipped when the last one is newer. */
export const ROUND_EVERY_MS = 5 * 60_000;
/** Backoff after failed rounds doubles from here and stops growing at this cap. */
export const BACKOFF_CAP_MS = 60 * 60_000;
/** Between two bibs of one round — sequential, never parallel. */
export const BIB_DELAY_MS = 400;
export const REQUEST_TIMEOUT_MS = 6_000;
/** The tick has 60 s for everything; this job takes at most this much of it. Unreached bibs go first next round. */
export const ROUND_BUDGET_MS = 15_000;

/** A chip time outside this band is not a marathon finish (a 10K row, a typo, a placeholder). */
export const MIN_CHIP_SEC = 2 * 3600;
export const MAX_CHIP_SEC = 9 * 3600;

export function valenciaSearchUrl(year: number): string {
  return `https://resultados.valenciaciudaddelrunning.com/${year}/maraton-buscar.php`;
}

/** The form body the results page itself posts. */
export function searchBody(bib: string): string {
  return new URLSearchParams({ txtdorsal: bib }).toString();
}

/** Only the Valencia MARATHON event gets this job: another race's bibs must never be looked up here. */
export function isValenciaMarathon(ev: { name?: string | null; location?: string | null; race_class?: string | null } | null): boolean {
  if (!ev || ev.race_class !== 'marathon') return false;
  return /valencia|valència|ולנסיה/i.test(`${ev.name ?? ''} ${ev.location ?? ''}`);
}

export function resultsWindow(raceStartAt: string | null | undefined): { fromMs: number; toMs: number } | null {
  const start = raceStartAt ? Date.parse(raceStartAt) : NaN;
  if (!Number.isFinite(start)) return null;
  return { fromMs: start + RESULTS_FROM_AFTER_START_MS, toMs: start + RESULTS_TO_AFTER_START_MS };
}

/** Wait before the next round: 5 min normally, then 10, 20, 40, 60 min after 1, 2, 3, 4+ failed rounds. */
export function nextRoundDelayMs(failCount: number): number {
  if (failCount <= 0) return ROUND_EVERY_MS;
  return Math.min(BACKOFF_CAP_MS, ROUND_EVERY_MS * Math.pow(2, failCount));
}

export interface RoundState {
  lastRoundAt: string | null;
  failCount: number;
  lastError: string | null;
  /** athleteId → when their bib was last asked (ms). Least recently asked goes first. */
  checked: Record<string, number>;
}

export const EMPTY_STATE: RoundState = { lastRoundAt: null, failCount: 0, lastError: null, checked: {} };

export type NotDue = 'no-start-time' | 'before-window' | 'after-window' | 'too-soon';

/** Is a round due now? 2 s of slack so the 5-minute grid doesn't skip every other tick. */
export function roundDue(nowMs: number, raceStartAt: string | null | undefined, state: RoundState): { due: true } | { due: false; reason: NotDue } {
  const w = resultsWindow(raceStartAt);
  if (!w) return { due: false, reason: 'no-start-time' };
  if (nowMs < w.fromMs) return { due: false, reason: 'before-window' };
  if (nowMs > w.toMs) return { due: false, reason: 'after-window' };
  const last = state.lastRoundAt ? Date.parse(state.lastRoundAt) : NaN;
  if (Number.isFinite(last) && nowMs - last < nextRoundDelayMs(state.failCount) - 2_000) return { due: false, reason: 'too-soon' };
  return { due: true };
}

/** Least recently asked first; never-asked first of all, then by bib for a stable order. */
export function orderForRound<T extends { athleteId: string; bib: string }>(runners: T[], checked: Record<string, number>): T[] {
  return [...runners].sort((a, b) => (checked[a.athleteId] ?? 0) - (checked[b.athleteId] ?? 0) || a.bib.localeCompare(b.bib));
}

// ─── the page ────────────────────────────────────────────────────────────────

/** A refusal: stop the round, record it, and do not try to get around it. */
export function blockedReason(status: number, body: string): string | null {
  if (status === 403 || status === 429) return `refused (${status})`;
  if (/captcha|cf-challenge|challenge-platform|attention required|access denied/i.test(body)) return 'captcha';
  return null;
}

export interface OfficialRow {
  bib: string | null;
  name: string;
  category: string;
  /** "Tiempo oficial" — the gun time. Never used as a finish. */
  gunSec: number | null;
  /** "Tiempo real" — the chip time. */
  chipSec: number | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const ACCENT_MARKS: Record<string, string> = { acute: '\u0301', grave: '\u0300', uml: '\u0308', circ: '\u0302', tilde: '\u0303', cedil: '\u0327' };

function text(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      // Spanish pages write accents as named entities: &Iacute; &ntilde; &uuml; → the letter + its mark.
      const accent = /^([a-z])(acute|grave|uml|circ|tilde|cedil)$/i.exec(e);
      if (accent) return (accent[1] + ACCENT_MARKS[accent[2].toLowerCase()]).normalize('NFC');
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const cellsOf = (rowHtml: string, tag: 'td' | 'th') =>
  [...rowHtml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))].map((m) => text(m[1]));

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/**
 * The search answer → its result rows. `layout` when the table or one of the two columns we rely on
 * (Dorsal, Tiempo real) is not there; an answer with the table and no rows is `rows: []` (not yet).
 */
export function parseResultsHtml(html: string): { rows: OfficialRow[] } | { error: 'layout' } {
  const table = html.match(/<table\b[^>]*>([\s\S]*?)<\/table>/i);
  if (!table) return /no se han encontrado|sin resultados|no hay resultados/i.test(html) ? { rows: [] } : { error: 'layout' };
  const head = table[1].match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i);
  const headers = cellsOf(head ? head[1] : table[1], 'th').map(fold);
  const col = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const iBib = col(/^dorsal$/), iChip = col(/^tiempo real$/), iGun = col(/^tiempo oficial$/);
  const iName = col(/^nombre/), iCat = col(/^categor/);
  if (iBib < 0 || iChip < 0) return { error: 'layout' };
  const body = table[1].match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? table[1];
  const rows: OfficialRow[] = [];
  for (const tr of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const c = cellsOf(tr[1], 'td');
    if (c.length < headers.length) continue; // a "no results" row spanning the table, or a header row
    rows.push({
      bib: normalizeBib(c[iBib]),
      name: iName >= 0 ? c[iName] : '',
      category: iCat >= 0 ? c[iCat] : '',
      gunSec: iGun >= 0 ? parseClock(c[iGun]) : null,
      chipSec: parseClock(c[iChip]),
    });
  }
  return { rows };
}

// ─── is this row our runner? ─────────────────────────────────────────────────

const tokens = (s: string) => fold(s).split(/[^a-z]+/).filter((t) => t.length >= 2);

/**
 * Does the row's name carry our runner's surname (the last word of athletes.name, which is Latin)?
 * null = our name gives nothing to compare (empty, or not in Latin letters) — the caller skips.
 * The surname alone, because the registration may hold a second surname or a longer first name;
 * a different surname on the same bib means our bib is wrong, and that row is not ours.
 */
export function nameConsistent(ourName: string | null | undefined, rowName: string): boolean | null {
  const ours = tokens(ourName ?? '');
  if (!ours.length) return null;
  const theirs = new Set(tokens(rowName));
  if (!theirs.size) return null;
  return theirs.has(ours[ours.length - 1]);
}

/** "M-SENIOR" / "F-45": the first letter is the sex (M masculino, F femenino). null = unknown on either side. */
export function categoryConsistent(gender: string | null | undefined, category: string): boolean | null {
  const sex = /^\s*([mf])\b|^\s*([mf])[-\s\d]/i.exec(category);
  const letter = (sex?.[1] ?? sex?.[2])?.toUpperCase();
  if (!letter || (gender !== 'male' && gender !== 'female')) return null;
  return (letter === 'M') === (gender === 'male');
}

export type SkipReason = 'bad-bib' | 'no-row' | 'ambiguous' | 'name-unknown' | 'name-mismatch' | 'category-mismatch' | 'not-final';

export interface OurRunner { athleteId: string; bib: string; name: string | null; gender: string | null }

export function matchOfficialRow(rows: OfficialRow[], runner: OurRunner): { ok: true; row: OfficialRow; chipSec: number } | { ok: false; reason: SkipReason } {
  const want = normalizeBib(runner.bib);
  if (!want) return { ok: false, reason: 'bad-bib' };
  const mine = rows.filter((r) => r.bib !== null && r.bib === want);
  if (!mine.length) return { ok: false, reason: 'no-row' };
  if (mine.length > 1) return { ok: false, reason: 'ambiguous' };
  const row = mine[0];
  const name = nameConsistent(runner.name, row.name);
  if (name === null) return { ok: false, reason: 'name-unknown' };
  if (!name) return { ok: false, reason: 'name-mismatch' };
  if (categoryConsistent(runner.gender, row.category) === false) return { ok: false, reason: 'category-mismatch' };
  const chip = row.chipSec;
  if (chip === null || chip < MIN_CHIP_SEC || chip > MAX_CHIP_SEC) return { ok: false, reason: 'not-final' };
  return { ok: true, row, chipSec: chip };
}

// ─── the staff push ──────────────────────────────────────────────────────────

const MESSAGES = { he, en } as const;

/** One push per runner to the staff (notifyStaff routing), in the recipient's language. */
export function officialResultCopy(locale: 'he' | 'en', p: { name: string; chipSec: number }): { title: string; body: string } {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'raceOfficial' });
  const name = p.name.trim() || t('someone');
  return { title: t('staffTitle'), body: t('staffBody', { name, time: formatClock(p.chipSec) }) };
}

/** SC-4: the runner's own official chip time, to that runner only, in their language. */
export function officialSelfCopy(locale: 'he' | 'en', p: { chipSec: number }): { title: string; body: string } {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'raceOfficial' });
  return { title: t('selfTitle'), body: t('selfBody', { time: formatClock(p.chipSec) }) };
}

/** Once per event, when the results site refuses us: the staff switch to manual chip entry. */
export function officialBlockedCopy(locale: 'he' | 'en', reason: string): { title: string; body: string } {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'raceOfficial' });
  return { title: t('blockedTitle'), body: t('blockedBody', { reason }) };
}
