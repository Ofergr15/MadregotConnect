import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { ParsedWorkout } from '@/lib/ai/types';
import { publishProgramme } from '@/lib/academy/programme/publish';
import { anySaved, isPublishing, type DraftRow, type ProgrammeDoc } from '@/lib/academy/programme/draft';
import { activeBands, loadScope, type Scope } from '@/lib/academy/programme/people';
import { stateOf } from '@/lib/academy/programme/state';
import { levelName } from '@/lib/academy/bands';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachIdsByTrainee } from '@/lib/academy/trainee-coaches';
import { clubWeekDenied } from '@/lib/plans/write-gate';
import type { createServerClient } from '@/lib/supabase/server';
import { resolveGroup } from '@/lib/utils';
import type { GroupNo } from './diff';
import { messageApproval } from './message-approval';
import { clubOut } from './pack-week-publish';
import { ownPacks, weekOfPack } from './pack-weeks';
import { GROUP_WEEK_STAGE, athletesForPush } from './server';

/**
 * One week for some of the people (switch `group_weeks`): one pack of the club, one level of the academy, or one coach's trainees.
 *
 * The draft is a row of `plan_parse_jobs`, as one programme's (lib/academy/programme/draft.ts): of the coach who writes it alone, with a
 * `rev` that every write names. An academy group is a programme of one level, so its publish is that one: each trainee's own week, never
 * over a week they have, and by name who did not get it. A pack's is ./pack-week-publish.
 */
type Db = ReturnType<typeof createServerClient>;
export type To = { kind: 'pack'; pack: GroupNo } | { kind: 'level'; level: number } | { kind: 'coach'; coach: string };
export const keyOf = (to: To) => (to.kind === 'pack' ? `pack:${to.pack}` : to.kind === 'level' ? `level:${to.level}` : `coach:${to.coach}`);
export function readTo(raw: unknown): To | null {
  const m = typeof raw === 'string' ? /^(?:pack:([123])|level:(\d{1,2})|coach:([0-9a-f-]{36}))$/i.exec(raw) : null;
  return !m ? null : m[1] ? { kind: 'pack', pack: Number(m[1]) as GroupNo } : m[2] ? { kind: 'level', level: Number(m[2]) } : { kind: 'coach', coach: m[3].toLowerCase() };
}

/** In the fourth pack, which has pack 3's week. */
const isFourth = (a: { groups?: { name?: string | null } | null }) => resolveGroup(a.groups?.name).index === 3;

type Doc = ProgrammeDoc & { to: string };
const COLS = 'id, status, error_code, created_at, result';

export async function readGroupDraft(db: Db, me: string, week: string, to: To): Promise<DraftRow | null> {
  const { data, error } = await db.from('plan_parse_jobs').select(COLS).eq('created_by', me).eq('week_start', week).eq('stage', GROUP_WEEK_STAGE)
    .eq('status', 'done').eq('result->>to', keyOf(to)).order('created_at', { ascending: false }).limit(1);
  if (error) throw error;
  return (data as unknown as DraftRow[] | null)?.[0] ?? null;
}

export const withWorkouts = (doc: ProgrammeDoc, workouts: ParsedWorkout[]): ProgrammeDoc =>
  ({ ...doc, levels: { 1: { base: workouts, questions: [], answers: {}, marks: [], notRead: [], approved: true } } });

export async function startGroupDraft(db: Db, me: string, week: string, to: To, workouts: ParsedWorkout[]): Promise<DraftRow> {
  const now = new Date().toISOString();
  const result: Doc = { ...withWorkouts({ rev: '1', source: { kind: 'text', text: null }, levels: {}, unknown: [], publication: null }, workouts), to: keyOf(to) };
  const { data, error } = await db.from('plan_parse_jobs')
    .insert({ week_start: week, input_kind: 'text', created_by: me, status: 'done', stage: GROUP_WEEK_STAGE, started_at: now, finished_at: now, created_at: now, result })
    .select(COLS).single();
  if (error) throw error;
  return data as unknown as DraftRow;
}

/** The caller's trainees of this group, as a programme with one level. Null = there is no such group for them. */
async function academyScope(db: Db, caller: VerifiedCaller, week: string, to: Exclude<To, { kind: 'pack' }>, all?: Scope): Promise<{ scope: Scope; name: string } | null> {
  const scope = all ?? await loadScope(db, caller, week);
  if (to.kind === 'level') {
    const band = scope.bands.find((b) => b.number === to.level);
    if (!band) return null;
    const name = levelName(band.name);
    return { name, scope: { ...scope, bands: [{ id: band.id, number: 1, name: band.name }], people: scope.people.flatMap((p) => (p.level === to.level ? [{ ...p, level: 1 }] : [])) } };
  }
  if (!scope.all && to.coach !== caller.athleteId) return null;
  const pairs = await coachIdsByTrainee(db, scope.people.map((p) => p.id), undefined, { orThrow: true });
  const mine = scope.people.filter((p) => pairs.get(p.id)?.includes(to.coach));
  if (!mine.length) return null;
  const { data, error } = await db.from('athletes').select('id, name').eq('id', to.coach).maybeSingle();
  if (error) throw error;
  const name = (data as { name: string | null } | null)?.name ?? '';
  // Of one coach: every trainee, whatever their level, online too.
  return { name, scope: { ...scope, bands: [{ id: to.coach, number: 1, name }], people: mine.map((p) => ({ ...p, level: 1, online: false })) } };
}

/** What the page of one group shows. Null = no such group for this caller. Throws when something was not read. */
export async function groupState(db: Db, caller: VerifiedCaller, week: string, to: To, row: DraftRow | null, asked?: Scope) {
  const base = { week, to: keyOf(to), rev: row ? Number(row.result.rev) : null };
  const drafted = row ? row.result.levels[1]?.base ?? [] : null;
  if (to.kind === 'pack') {
    const [{ out }, people] = await Promise.all([clubOut(db, week), athletesForPush(db, [to.pack])]);
    return {
      ...base, name: to.pack === 3 && people.some(isFourth) ? 'דבוקות 3 ו־4' : `דבוקה ${to.pack}`,
      // With no draft: what the pack has now.
      workouts: drafted ?? (out ? weekOfPack(out.body, to.pack) : []), from: drafted ? 'draft' as const : out ? 'now' as const : 'empty' as const,
      runners: people.length, watches: people.filter((a) => !!a.garmin_auth).length,
      own: ownPacks(out?.body).includes(to.pack), clubWeek: !!out,
      ...await messageApproval(false),
    };
  }
  const found = await academyScope(db, caller, week, to, asked);
  if (!found) return null;
  const s = stateOf(week, row, found.scope, await messageApproval(false)), one = s.levels[0];
  return {
    ...base, name: found.name, workouts: drafted ?? [], from: drafted ? 'draft' as const : 'empty' as const,
    runners: found.scope.people.length, watches: found.scope.people.filter((p) => p.hasGarmin).length,
    gets: drafted?.length ? one.gets : found.scope.people.filter((p) => !p.week && !p.preparing && !p.online && !p.away).map((p) => ({ id: p.id, name: p.name, watch: p.hasGarmin })),
    ownWeek: found.scope.people.filter((p) => (p.week || p.preparing) && !row?.result.publication?.people[p.id]?.saved).map((p) => ({ id: p.id, name: p.name })),
    away: found.scope.people.filter((p) => p.away).map((p) => ({ id: p.id, name: p.name })),
    online: found.scope.people.filter((p) => p.online).map((p) => ({ id: p.id, name: p.name })),
    publishing: !!row && isPublishing(row.result), out: !!row && anySaved(row.result), canPublish: !!row && one.canPublish, publication: s.publication ?? null,
    ...await messageApproval(false),
  };
}

export async function publishAcademyGroup(db: Db, caller: VerifiedCaller, week: string, to: Exclude<To, { kind: 'pack' }>, row: DraftRow, opts: { send: boolean; notify: boolean }) {
  const found = await academyScope(db, caller, week, to);
  return found && publishProgramme(db, caller, week, row, found.scope, { ...opts, askKey: `group-week:${week}:${caller.athleteId}:${keyOf(to)}` });
}

/** Whom this caller may write one week for. A part that has nobody in it is not offered. */
export async function groupTargets(db: Db, caller: VerifiedCaller, week: string) {
  const [refused, scope, bands] = await Promise.all([clubWeekDenied(caller, null, db), loadScope(db, caller, week), activeBands(db)]);
  const [club, runners, pairs] = await Promise.all([
    refused ? null : clubOut(db, week), refused ? null : athletesForPush(db, null),
    coachIdsByTrainee(db, scope.people.map((p) => p.id), undefined, { orThrow: true }),
  ]);
  const byCoach = new Map<string, number>();
  for (const p of scope.people) for (const c of pairs.get(p.id) ?? []) if (scope.all || c === caller.athleteId) byCoach.set(c, (byCoach.get(c) ?? 0) + 1);
  const ids = [...byCoach.keys()];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data, error } = await db.from('athletes').select('id, name').in('id', ids);
    if (error) throw error;
    for (const a of data as Array<{ id: string; name: string | null }>) names.set(a.id, a.name ?? '');
  }
  return {
    week, clubWeek: !!club?.out,
    packs: !runners ? [] : ([1, 2, 3] as const).map((pack) => {
      const mine = runners.filter((a) => a.groupNo === pack);
      return { to: `pack:${pack}`, pack, ...(pack === 3 && mine.some(isFourth) ? { withFourth: mine.filter(isFourth).length } : {}), runners: mine.length, watches: mine.filter((a) => !!a.garmin_auth).length, own: ownPacks(club?.out?.body).includes(pack) };
    }).filter((p) => p.runners),
    levels: bands.map((b) => ({ to: `level:${b.number}`, name: levelName(b.name), trainees: scope.people.filter((p) => p.level === b.number && !p.online).length })).filter((l) => l.trainees),
    coaches: [...byCoach].map(([id, trainees]) => ({ to: `coach:${id}`, name: names.get(id) ?? '', mine: id === caller.athleteId, trainees })).sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name, 'he')),
    copyFromTrainee: scope.people.length > 1 || isAcademyManager(caller),
  };
}
