/**
 * Who is in one programme (drawing 156): the caller's trainees, each in exactly one group. Every read throws when it fails: a list that was not
 * read must not say "nobody", and a week that was not read must not be written over.
 */
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { ParsedWorkout } from '@/lib/ai/types';
import { settled as onDay } from '@/lib/athletes/away';
import { readAway } from '@/lib/athletes/away-server';
import { weekVersionOf } from '@/lib/plan-builder/week-version';
import { inChunks } from '@/lib/supabase/by-parts';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { firstByOf } from '@/lib/plans/first-by';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { allAcademyTraineeIds, loadTraineeWeeks, loadTrainees } from '../book-server';
import { daysFrom } from '../coach-tools-server';
import { isOnlineTrainee } from '../online';
import { visibleTraineeIds } from '../pairing-server';
import type { Db, DraftRow, ProgrammeDoc } from './draft';

export interface Band { id: string; number: number; name: string }
export interface Person { id: string; name: string; level: number | null; online: boolean; hasGarmin: boolean; week: ParsedWorkout[] | null; /** A coach is preparing a week for them. */ preparing: boolean; /** Injured, or on a break on a day of this week that is still ahead. */ away: boolean; /** The draft their week was first written from. */ weekBy: string | null }
export interface Scope { all: boolean; people: Person[]; bands: Band[] }

export async function activeBands(db: Db): Promise<Band[]> {
  const { data, error } = await db.from('academy_bands').select('id, band_number, name').eq('active', true);
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; band_number: number; name: string }>).map((b) => ({ id: b.id, number: b.band_number, name: b.name })).sort((a, b) => a.number - b.number);
}

/** The active, approved academy trainees of the caller: all of them for whoever manages the academy. */
async function idsOf(db: Db, caller: VerifiedCaller): Promise<{ all: boolean; ids: string[] }> {
  const [visible, active] = await Promise.all([visibleTraineeIds(caller, undefined, { orThrow: true }), allAcademyTraineeIds(db)]);
  return visible === null ? { all: true, ids: active } : { all: false, ids: active.filter((id) => visible.has(id)) };
}
export const mayUse = async (db: Db, caller: VerifiedCaller): Promise<boolean> => { const { all, ids } = await idsOf(db, caller); return all || ids.length > 0; };

async function onlineAmong(db: Db, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const some of inChunks(ids)) {
    const { data, error } = await db.from('athletes').select('id, is_academy, academy_track').in('id', some);
    if (error && isMissingColumn(error)) return out; // before migration 411 everybody is in the packs
    if (error) throw error;
    for (const a of (data ?? []) as Array<{ id: string; is_academy: boolean | null; academy_track: string | null }>) if (isOnlineTrainee(a)) out.add(a.id);
  }
  return out;
}

/** Trainees with a draft of their own for the week, or one that waits for its hour: publishing over it would take that hour off. */
async function preparedAmong(db: Db, ids: string[], week: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const some of inChunks(ids)) {
    const { data, error } = await db.from('weekly_plan_versions').select('athlete_id').eq('week_start', week).in('state', ['draft', 'scheduled']).in('athlete_id', some);
    if (error && isSchemaMissing(error)) return out;
    if (error) throw error;
    for (const r of (data ?? []) as Array<{ athlete_id: string }>) out.add(r.athlete_id);
  }
  return out;
}

/** Who can not train on some day of this week that is still ahead. A break that ends before it is none. Why they are away stays here. */
async function awayAmong(db: Db, ids: string[], week: string): Promise<Set<string>> {
  const today = israelToday(), out = new Set<string>();
  const days = daysFrom(week, today).map((d) => addDaysToDateStr(week, d));
  for (const some of inChunks(ids)) {
    const rows = await readAway(db, some);
    if (!rows) throw new Error('who is away was not read');
    for (const r of rows) if (days.some((d) => onDay(r, d).availability !== 'active')) out.add(r.id);
  }
  return out;
}

async function weeksBy(db: Db, planIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const some of inChunks(planIds)) {
    const { data, error } = await db.from('weekly_plans').select('id, original_input').in('id', some);
    if (error) throw error;
    for (const r of (data ?? []) as Array<{ id: string; original_input: string | null }>) out.set(String(r.id), firstByOf(r.original_input));
  }
  return out;
}

export async function loadScope(db: Db, caller: VerifiedCaller, week: string): Promise<Scope> {
  const [{ all, ids }, bands] = await Promise.all([idsOf(db, caller), activeBands(db)]);
  const parts = await Promise.all(inChunks(ids).map((some) => Promise.all([
    loadTrainees(db, some, { orThrow: true }), loadTraineeWeeks(db, some, week, { orThrow: true, skipTakenBack: true }),
  ])));
  const planIds = parts.flatMap(([, weeks]) => Object.values(weeks).flatMap((w) => (w.planId ? [w.planId] : [])));
  const [online, preparing, away, by] = await Promise.all([onlineAmong(db, ids), preparedAmong(db, ids, week), awayAmong(db, ids, week), weeksBy(db, planIds)]);
  const people = parts.flatMap(([trainees, weeks]) => trainees.map((t): Person => ({
    id: t.id, name: t.name, level: t.bandNumber, online: online.has(t.id), hasGarmin: t.hasGarmin,
    week: weeks[t.id]?.planId ? weeks[t.id].workouts : null, preparing: preparing.has(t.id), away: away.has(t.id), weekBy: by.get(weeks[t.id]?.planId ?? '') ?? null,
  })));
  // Somebody who was asked for and did not come back is not "nobody".
  if (people.length !== ids.length) throw new Error('a trainee was not read');
  return { all, bands, people: people.sort((a, b) => a.name.localeCompare(b.name, 'he')) };
}

export interface Groups { gets: Person[]; ownWeek: Person[]; levelWithoutPlan: Person[]; noLevel: Person[]; online: Person[]; away: Person[] }
/** `hasPlan`: is there a plan for this level now. Whoever got it from this programme is in `gets`, whatever became of their week since. */
export function groupsOf(scope: Scope, doc: ProgrammeDoc | null, hasPlan: (level: number) => boolean): Groups {
  const out: Groups = { gets: [], ownWeek: [], levelWithoutPlan: [], noLevel: [], online: [], away: [] };
  const numbers = new Set(scope.bands.map((b) => b.number));
  for (const p of scope.people) {
    const to = doc?.publication?.people[p.id]?.saved ? out.gets
      : p.online ? out.online
        : p.level === null || !numbers.has(p.level) ? out.noLevel
          : p.week || p.preparing ? out.ownWeek
            : p.away ? out.away
            : hasPlan(p.level) ? out.gets : out.levelWithoutPlan;
    to.push(p);
  }
  return out;
}

/**
 * Whoever was about to be given a week, and holds that very week now, written from this draft, has it: the answer of that save was lost.
 * Without this they would be "a week of their own", and nobody would tell them. The same days from another draft are not it: that one tells them.
 */
export function settled(row: DraftRow, scope: Scope): ProgrammeDoc {
  const doc = row.result;
  if (!doc.publication) return doc;
  const weeks = new Map(scope.people.map((p) => [p.id, p.weekBy === row.id ? p.week : null]));
  const people = Object.fromEntries(Object.entries(doc.publication.people).map(([id, g]) => {
    const week = weeks.get(id);
    return [id, !g.saved && g.version && week && weekVersionOf(week) === g.version ? { ...g, saved: true, reason: undefined } : g];
  }));
  return { ...doc, publication: { ...doc.publication, people } };
}
