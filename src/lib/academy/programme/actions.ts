/** What a coach does to a draft (PUT /api/academy/programme). Pure: the draft in, the next draft or a refusal out. */
import type { ParsedWorkout } from '@/lib/ai/types';
import { badDayBody } from '@/lib/plans/bad-day';
import { markChosen } from '@/lib/plans/marked-workout';
import { stripAnnotations } from '@/lib/plan-builder/provenance';
import { isBuiltWeek } from '@/lib/plan-builder/week-begin';
import { levelSaved, type LevelDraft, type ProgrammeDoc } from './draft';
import { marked, withGroupMarks } from './group-marks';
import { edited, isAnswer, onePace, type Answer } from './questions';
import { openQuestions, planOf } from './state';

export interface Refusal { status: number; code: string; more?: object }
type Out = { doc: ProgrammeDoc } | { refused: Refusal };
const no = (status: number, code: string, more?: object): Out => ({ refused: { status, code, ...(more ? { more } : {}) } });

const EMPTY: LevelDraft = { base: [], questions: [], answers: {}, marks: [], notRead: [] };
/** Every change of what is run takes the approval off: what was approved is not what is there now. */
const put = (doc: ProgrammeDoc, changed: Record<number, LevelDraft>): Out => ({
  doc: { ...doc, levels: { ...doc.levels, ...Object.fromEntries(Object.entries(changed).map(([n, l]) => [n, { ...l, approved: false }])) } },
});

/** `known`: the academy's active levels. */
export function act(doc: ProgrammeDoc, body: Record<string, unknown>, known: number[]): Out {
  const isLevel = (n: unknown): n is number => typeof n === 'number' && known.includes(n);
  const level = body.level;
  const has = (n: number) => planOf(doc.levels[n]).length > 0;
  const listed = Array.isArray(body.levels) ? [...new Set(body.levels as unknown[])] : [level];

  switch (body.action) {
    case 'answer': {
      if (!listed.length || !listed.every(isLevel)) return no(400, 'bad_level');
      const given = body.answers;
      if (!given || typeof given !== 'object' || Array.isArray(given) || !Object.keys(given).length) return no(400, 'bad_answer');
      if (listed.some((n) => levelSaved(doc, n))) return no(409, 'already_published');
      const changed: Record<number, LevelDraft> = {};
      for (const n of listed) {
        const l = doc.levels[n];
        if (!l || !has(n)) return no(400, 'bad_level');
        const answers: Record<string, Answer> = { ...l.answers };
        for (const [id, a] of Object.entries(given as Record<string, unknown>)) {
          const q = l.questions.find((x) => x.id === id);
          if (!q || (a !== null && !isAnswer(q, a))) return no(400, 'bad_answer', { question: id });
          if (a === null) delete answers[id]; else answers[id] = a as Answer;
        }
        changed[n] = { ...l, answers };
      }
      return put(doc, changed);
    }
    case 'approve': {
      if (!Array.isArray(body.levels) || !listed.length || !listed.every((n): n is number => isLevel(n) && has(n))) return no(400, 'bad_level');
      const missing = listed.map((n) => ({ level: n, questions: openQuestions(doc.levels[n]) })).filter((x) => x.questions.length);
      if (missing.length) return no(409, 'answers_missing', { levels: missing });
      return { doc: { ...doc, levels: { ...doc.levels, ...Object.fromEntries(listed.map((n) => [n, { ...doc.levels[n], approved: true }])) } } };
    }
    case 'edit': {
      if (!isLevel(level)) return no(400, 'bad_level');
      if (levelSaved(doc, level)) return no(409, 'already_published');
      const week = { workouts: body.workouts as ParsedWorkout[] };
      if (!isBuiltWeek(week) || badDayBody(week.workouts, 'save')) return no(400, 'bad_body');
      const was = doc.levels[level] && !doc.levels[level].leftOut ? doc.levels[level] : EMPTY;
      const { kept, base, ...next } = edited(was, stripAnnotations(week).workouts.map((w) => ({ ...w, steps: onePace(w.steps ?? []) })));
      const { takenFrom: _t, leftOut: _l, ...rest } = was;
      void _t; void _l;
      // A day that is as it was keeps its reading, and takes the switch as the coach has it now.
      const switched = week.workouts.filter(markChosen).reduce((b, w) => marked(b, w.dayOfWeek, w.partIndex ?? 1, w.important === true) ?? b, base);
      return put(doc, { [level]: { ...rest, ...next, base: withGroupMarks(switched, doc.groupDays), marks: was.marks.filter((m) => kept.includes(m.dayOfWeek)) } });
    }
    // It changes nothing a trainee runs, so the approval stays.
    case 'mark': {
      if (!isLevel(level) || !has(level)) return no(400, 'bad_level');
      if (typeof body.on !== 'boolean') return no(400, 'bad_body');
      if (levelSaved(doc, level)) return no(409, 'already_published');
      const l = doc.levels[level], base = marked(withGroupMarks(l.base, doc.groupDays), body.dayOfWeek, body.partIndex, body.on);
      return base ? { doc: { ...doc, levels: { ...doc.levels, [level]: { ...l, base } } } } : no(400, 'bad_body');
    }
    case 'take_from': {
      if (!isLevel(level) || !isLevel(body.from) || body.from === level || !has(body.from)) return no(400, 'bad_level');
      if (levelSaved(doc, level)) return no(409, 'already_published');
      return put(doc, { [level]: { ...structuredClone(doc.levels[body.from]), takenFrom: body.from } });
    }
    case 'leave_out': {
      if (!isLevel(level)) return no(400, 'bad_level');
      if (levelSaved(doc, level)) return no(409, 'already_published');
      return put(doc, { [level]: { ...EMPTY, leftOut: true } });
    }
    case 'place': {
      const u = doc.unknown.find((x) => x.id === body.id);
      if (!u) return no(400, 'bad_body');
      const placed = (placedIn: number | null) => doc.unknown.map((x) => (x.id === u.id ? { ...x, placedIn, leftOut: placedIn === null } : x));
      if (level === null) return u.placedIn !== null ? no(400, 'bad_body') : { doc: { ...doc, unknown: placed(null) } };
      if (!isLevel(level)) return no(400, 'bad_level');
      if (levelSaved(doc, level)) return no(409, 'already_published');
      if (has(level) && body.replace !== true) return no(409, 'level_has_plan');
      return put({ ...doc, unknown: placed(level) }, { [level]: structuredClone(u.plan) });
    }
    default: return no(400, 'bad_body');
  }
}
