/** What the screens of one programme are shown (docs/contracts/academy-one-programme.md, "State"). Pure. */
import type { ParsedWorkout } from '@/lib/ai/types';
import { weekVersionOf } from '@/lib/plan-builder/week-version';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';
import { levelName } from '../bands';
import { isPublishing, levelSaved, readingCut, type DraftRow, type LevelDraft, type MessageState, type PersonGave, type ProgrammeDoc, type WatchState } from './draft';
import { groupsOf, settled, type Person, type Scope } from './people';
import { kmOf, withAnswers } from './questions';

export const planOf = (l: LevelDraft | undefined): ParsedWorkout[] => (l && !l.leftOut ? withAnswers(l.base, l.questions, l.answers) : []);
export const openQuestions = (l: LevelDraft): string[] => l.questions.filter((q) => !l.answers[q.id]).map((q) => q.id);
const who = (p: Person) => ({ id: p.id, name: p.name });

/** Has everything that was asked for them been tried? */
const unfinished = (g: PersonGave): boolean => g.watch === 'not_yet' || g.message === 'not_yet' || g.watch === undefined || g.message === undefined;

export interface Blocked { code: 'not_approved' | 'nobody' | 'reading'; levels?: number[] }
/** May it be published now, and what is still to be given. `only`: these levels alone, as if there were no others; without it, all of them. */
export function readiness(doc: ProgrammeDoc, scope: Scope, only?: number[]): { blocked: Blocked[]; left: Person[]; toDo: boolean } {
  const given = doc.publication?.people ?? {};
  const gets = groupsOf(scope, doc, (n) => planOf(doc.levels[n]).length > 0).gets.filter((p) => !only || only.includes((given[p.id]?.saved ? given[p.id].level : p.level)!));
  const left = gets.filter((p) => !given[p.id]?.saved);
  const waiting = [...new Set(left.map((p) => p.level!))].filter((n) => !doc.levels[n]?.approved).sort((a, b) => a - b);
  const retry = gets.some((p) => !p.away && given[p.id]?.saved && (unfinished(given[p.id]) || given[p.id].watch === 'failed'));
  return {
    left, toDo: left.length > 0 || retry,
    blocked: [...(waiting.length ? [{ code: 'not_approved' as const, levels: waiting }] : []), ...(gets.length ? [] : [{ code: 'nobody' as const }])],
  };
}

export function stateOf(week: string, row: DraftRow | null, scope: Scope, approval: { messageApproval?: MessageApproval }) {
  const doc = row ? settled(row, scope) : null;
  const ready = row?.status === 'done' && doc ? doc : null;
  const plans = new Map(scope.bands.map((b) => [b.number, planOf(ready?.levels[b.number])]));
  const groups = groupsOf(scope, ready, (n) => !!plans.get(n)?.length);
  const given = ready?.publication?.people ?? {};
  const levelOf = (p: Person) => given[p.id]?.level ?? p.level;
  const same = (n: number) => { const l = ready?.levels[n]; return l && !l.leftOut && l.base.length ? `${weekVersionOf(l.base)}|${JSON.stringify(Object.entries(l.answers).sort(([a], [b]) => (a < b ? -1 : 1)))}` : null; };

  const publishing = !!ready && isPublishing(ready);
  /** For a publish of this level alone: did somebody on it get the week, and is there something to send now. */
  const levelOut = (n: number) => {
    const one = ready ? readiness(ready, scope, [n]) : null;
    return { out: !!ready && levelSaved(ready, n), canPublish: !publishing && !!one?.toDo && !one.blocked.length };
  };

  const levels = scope.bands.map((b) => {
    const l = ready?.levels[b.number], workouts = plans.get(b.number) ?? [];
    const key = same(b.number);
    return {
      level: b.number, bandId: b.id, name: levelName(b.name),
      state: l?.leftOut ? 'left_out' as const : !workouts.length ? 'none' as const : l?.approved ? 'approved' as const : 'to_check' as const,
      workouts, sessions: workouts.length,
      ...kmOf(workouts, !!l && l.questions.some((q) => q.kind === 'distance' && !l.answers[q.id])),
      sameAs: key ? scope.bands.filter((o) => o.number !== b.number && same(o.number) === key).map((o) => o.number) : [],
      takenFrom: l?.takenFrom ?? null,
      questions: l && !l.leftOut ? l.questions.map(({ inSet: _s, ...q }) => { void _s; return { ...q, answer: l.answers[q.id] ?? null }; }) : [],
      marks: l && !l.leftOut ? l.marks : [],
      notRead: l?.notRead ?? [],
      /** `watch`: is a watch connected now. */
      gets: groups.gets.filter((p) => levelOf(p) === b.number).map((p) => ({ ...who(p), watch: p.hasGarmin })),
      ownWeek: groups.ownWeek.filter((p) => p.level === b.number).map(who),
      ...levelOut(b.number),
    };
  });

  const publication = ready?.publication ? publicationOf(ready, scope) : null;
  const check = ready ? readiness(ready, scope) : null;
  const reading = row?.status === 'running' && !readingCut(row);
  const failed = row && (row.status === 'failed' || readingCut(row));
  const state = !row ? 'none' as const : failed ? 'failed' as const : reading ? 'reading' as const
    : isPublishing(row.result) ? 'publishing' as const
      : !publication?.got.length ? 'draft' as const
        : groups.gets.some((p) => given[p.id] && (!given[p.id].saved || (!p.away && unfinished(given[p.id])))) ? 'partly_published' as const : 'published' as const;
  const withPlan = levels.filter((l) => l.workouts.length);
  const blocked: Blocked[] = check ? check.blocked : [{ code: 'reading' }];
  const lists = [groups.ownWeek, groups.levelWithoutPlan, groups.noLevel, groups.online, groups.away];
  return {
    week, id: row?.id ?? null, rev: row ? Number(row.result.rev) : 0, state,
    scope: scope.all ? 'all' as const : 'mine' as const, trainees: scope.people.length,
    source: row?.result.source ?? null,
    error: failed ? { code: row.error_code ?? 'parse_timeout' } : null,
    levels,
    unknownLevels: (ready?.unknown ?? []).map(({ id, name, text, placedIn, leftOut }) => ({ id, name, text, placedIn, leftOut })),
    notGetting: {
      ownWeek: groups.ownWeek.map((p) => ({ ...who(p), level: p.level })),
      levelWithoutPlan: groups.levelWithoutPlan.map((p) => ({ ...who(p), level: p.level })),
      noLevel: groups.noLevel.map(who),
      online: groups.online.map((p) => ({ ...who(p), hasWeek: !!p.week || p.preparing })),
      // That they are away, and never why.
      away: groups.away.map((p) => ({ ...who(p), level: p.level })),
    },
    counts: { gets: groups.gets.length, notGetting: lists.reduce((n, l) => n + l.length, 0), approved: withPlan.filter((l) => l.state === 'approved').length, toApprove: withPlan.length },
    canPublish: state !== 'publishing' && !!check?.toDo && !blocked.length,
    blocked,
    ...approval,
    publication,
  };
}
export type ProgrammeState = ReturnType<typeof stateOf>;

/** Who got it and who did not. Whoever got a week of their own meanwhile, or left the caller's trainees, is in neither. */
function publicationOf(doc: ProgrammeDoc, scope: Scope) {
  const given = doc.publication!.people;
  const { gets } = groupsOf(scope, doc, (n) => planOf(doc.levels[n]).length > 0);
  const mine = gets.filter((p) => given[p.id]);
  const got = mine.filter((p) => given[p.id].saved).map((p) => {
    const g = given[p.id];
    return { ...who(p), level: g.level, watch: g.watch ?? 'not_yet' as WatchState, message: g.message === 'sending' ? 'unknown' as MessageState : g.message ?? 'not_yet' as MessageState };
  });
  // A week that appeared meanwhile is theirs now: named here too, so that nobody the press was for is lost from the answer.
  const missing = [...mine.filter((p) => !given[p.id].saved), ...scope.people.filter((p) => given[p.id]?.reason && !given[p.id].saved && !mine.includes(p))]
    .map((p) => ({ ...who(p), level: given[p.id].level, reason: given[p.id].reason ?? 'no_time' as const }));
  const watch = (s: WatchState) => got.filter((g) => g.watch === s).length, message = (s: MessageState) => got.filter((g) => g.message === s).length;
  return {
    of: got.length + missing.length, got, missing,
    watches: { sent: watch('sent'), failed: watch('failed'), notYet: watch('not_yet'), noWatch: watch('no_watch'), notAsked: watch('not_asked') },
    messages: { sent: message('sent'), waits: message('waits'), lost: message('lost'), notYet: message('not_yet'), unknown: message('unknown'), notAsked: message('not_asked') },
  };
}
