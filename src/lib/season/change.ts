/**
 * Season change — set 12.12 B item 5 (`native_season_change`, default off; migration 413).
 * Contract docs/native-contracts/season-change.md. The pure rules live here, apart from the
 * routes, so they can be tested without a database:
 *
 *  - which season is "next" (the draft, else the one just opened) and which one is ending;
 *  - the runner's season in numbers (km, runs, records) over the ending season's window;
 *  - when the staff may open it — the app's own rule (SCRules.mayOpen): everyone answered, or
 *    the start date has come.
 *
 * Opening only flips `seasons.status`; nothing here writes runs, records, plans or packs.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { addDaysToDateStr, resolveGroup } from '@/lib/utils';
import { isMissingTable } from '@/lib/supabase/schema-drift';

type Db = SupabaseClient;

export const SEASON_FEATURE = 'native_season_change' as const;
export const SEASONS_TABLE = 'seasons';
export const ANSWERS_TABLE = 'season_answers';
export const ANSWERS = ['continue', 'move'] as const;
export type SeasonAnswer = (typeof ANSWERS)[number];

export interface SeasonRow {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string | null;
  status: 'draft' | 'open' | 'archived';
  opened_at: string | null;
}

/** The app's SCSeason. */
export interface SeasonOut {
  id: string;
  name: string;
  startDate: string;
  endDate: string | null;
  weeks: number | null;
  openedAt: string | null;
}

export interface PackOut { id: string; name: string; groupIndex: number | null }

const DAY_MS = 86_400_000;
const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / DAY_MS;
const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const isDate = (v: unknown): v is string => typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function toSeason(r: SeasonRow): SeasonOut {
  const weeks = r.ends_on ? Math.max(1, Math.round((dayNum(r.ends_on) - dayNum(r.starts_on)) / 7)) : null;
  return { id: r.id, name: r.name, startDate: r.starts_on, endDate: r.ends_on, weeks, openedAt: r.opened_at };
}

export function toPack(g: { id: string; name: string | null } | null | undefined): PackOut | null {
  if (!g) return null;
  const idx = resolveGroup(g.name).index;
  return { id: g.id, name: g.name || '', groupIndex: idx >= 0 ? idx + 1 : null };
}

export function parseAnswer(body: unknown): SeasonAnswer | null {
  const a = body && typeof body === 'object' ? (body as Record<string, unknown>).answer : null;
  return typeof a === 'string' && (ANSWERS as readonly string[]).includes(a) ? (a as SeasonAnswer) : null;
}

/** PUT body for the staff's draft: { name, startDate, endDate? }. */
export function parseDraft(body: unknown): { ok: true; row: { name: string; starts_on: string; ends_on: string | null } } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 80) return { ok: false, error: 'name must be 1–80 characters' };
  if (!isDate(b.startDate)) return { ok: false, error: 'startDate must be YYYY-MM-DD' };
  const end = b.endDate == null || b.endDate === '' ? null : b.endDate;
  if (end !== null && (!isDate(end) || end < b.startDate)) return { ok: false, error: 'endDate must be YYYY-MM-DD, on or after startDate' };
  return { ok: true, row: { name, starts_on: b.startDate, ends_on: end as string | null } };
}

/** The draft if there is one (the season being asked about), else the season that is open. */
export function pickNext(rows: SeasonRow[]): SeasonRow | null {
  return rows.find((r) => r.status === 'draft') ?? rows.find((r) => r.status === 'open') ?? null;
}

/**
 * The season that ends when `next` opens: the open one (while `next` is a draft), else the latest
 * archived one before it. With none on record, the calendar year `next` closes: the one before its start,
 * or its own when it starts in November or December.
 * The window never reaches past today.
 */
export function endingWindow(next: SeasonRow, rows: SeasonRow[], today: string): { name: string; from: string; to: string } {
  const dayBefore = addDaysToDateStr(next.starts_on, -1);
  const before = rows.filter((r) => r.id !== next.id && r.starts_on < next.starts_on);
  const latest = (s: SeasonRow['status']) => before.filter((r) => r.status === s).sort((a, b) => b.starts_on.localeCompare(a.starts_on))[0];
  const prev = (next.status === 'draft' ? latest('open') : undefined) ?? latest('archived');
  const cap = (d: string) => (d < today ? d : today);
  if (prev) {
    const end = prev.ends_on && prev.ends_on < dayBefore ? prev.ends_on : dayBefore;
    return { name: prev.name, from: prev.starts_on, to: cap(end) };
  }
  // No season on record: a 4.1.2027 start closes 2026, and so does a 27.12.2026 one.
  const year = String(Number(next.starts_on.slice(0, 4)) - (next.starts_on.slice(5, 7) >= '11' ? 0 : 1));
  return { name: year, from: `${year}-01-01`, to: cap(dayBefore) };
}

/** km (one decimal), run count and record breaks inside [from, to] — the runner's own numbers. */
export function endingStats(
  runs: Array<{ start_time: string; distance: number | null }>,
  breakDates: string[],
  from: string,
  to: string,
): { km: number; runs: number; prs: number } {
  const inside = (d: string) => d >= from && d <= to;
  // start_time is UTC-shaped local time: its date part is the athlete's own day.
  const mine = runs.filter((r) => inside(r.start_time.slice(0, 10)));
  const meters = mine.reduce((s, r) => s + (r.distance ?? 0), 0);
  return { km: Math.round(meters / 100) / 10, runs: mine.length, prs: breakDates.filter((d) => inside(d.slice(0, 10))).length };
}

/** The app's SCRules.mayOpen: not open yet, and everyone answered or the start date has come. */
export function mayOpen(season: SeasonOut, notAnswered: number, today: string): boolean {
  return season.openedAt == null && (notAnswered === 0 || today >= season.startDate);
}

// ── shared route pieces ─────────────────────────────────────────────────────────

export const featureOff = () => NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });
export const unavailable = () => NextResponse.json({ error: 'Seasons not available yet', code: 'unavailable' }, { status: 503 });

export async function seasonOn(db: Db, athleteId: string | null | undefined): Promise<boolean> {
  return athleteId
    ? isFeatureEnabled(SEASON_FEATURE, athleteId, db)
    : resolveClubScope(SEASON_FEATURE, (await enablementRows(SEASON_FEATURE, db)) ?? []);
}

/** The live seasons plus the archive, newest first. `missing` = migration 413 not applied. */
export async function loadSeasons(db: Db): Promise<{ rows: SeasonRow[]; missing: boolean }> {
  const { data, error } = await db.from(SEASONS_TABLE)
    .select('id, name, starts_on, ends_on, status, opened_at')
    .order('starts_on', { ascending: false })
    .limit(20);
  if (error) {
    if (isMissingTable(error)) return { rows: [], missing: true };
    throw new Error(`seasons read failed: ${error.message}`);
  }
  return { rows: (data || []) as SeasonRow[], missing: false };
}

/** The athlete's pack (athletes.group_id → groups). Null without an athlete row or a pack. */
export async function loadPackOf(db: Db, athleteId: string | null | undefined): Promise<PackOut | null> {
  if (!athleteId) return null;
  const { data: a } = await db.from('athletes').select('group_id').eq('id', athleteId).maybeSingle();
  const gid = (a as { group_id?: string | null } | null)?.group_id;
  if (!gid) return null;
  const { data: g } = await db.from('groups').select('id, name').eq('id', gid).maybeSingle();
  return toPack(g as { id: string; name: string | null } | null);
}

/** The caller's answer for a season (null = not answered, or migration 413 missing). */
export async function loadAnswer(db: Db, seasonId: string, athleteId: string | null | undefined): Promise<SeasonAnswer | null> {
  if (!athleteId) return null;
  const { data } = await db.from(ANSWERS_TABLE).select('answer').eq('season_id', seasonId).eq('athlete_id', athleteId).maybeSingle();
  const a = (data as { answer?: string } | null)?.answer;
  return a === 'continue' || a === 'move' ? a : null;
}
