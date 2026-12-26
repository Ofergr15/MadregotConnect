/**
 * The forms of a workout sentence that need no question (the app's ACPQuickKnown.swift, the same patterns). The whole
 * sentence has to be made of them, with nothing left over. Every other sentence is still read, and asked about: a
 * question too many is cheap, a wrong workout on a watch is not.
 */

import type { AskWhy } from '../quick-known';
import { clockSec, normalizeQuick, splitOutside, type QuickParse, type QuickStep } from '../quick-text';
import { FASTEST_PACE, SLOWEST_PACE, sayPlain } from './quick-words';

const TOKENS: Array<[name: string, body: string]> = [
  ['{PART}', String.raw`{RUN}|{BARE}|{SET}|{REST}`],
  ['{RUN}', String.raw`{A} (?:{EASY}|{ZONE})(?: {P})?|(?:{EASY}|{ZONE}) {A}(?: {P})?|{A} {P}(?: (?:{EASY}|{ZONE}))?`],
  ['{BARE}', String.raw`(?:[1-9]|1[0-2]) קלה?|קלה? (?:[1-9]|1[0-2])`],
  ['{SET}', String.raw`(?:[2-9]|[1-4]\d|50)x(?:{A}|[1-9]\d{2,3}|{C})(?: {HARD})?(?: {P})?(?: {REST})?|(?:[2-9]|[1-4]\d|50)x[1-9]\d{2,3} {C}(?: {REST})?`],
  ['{REST}', String.raw`(?:{RW}(?: {MODE})? (?:{AR}|{C}|[1-5]|30|45|60|75|90)|{AR} {RW}|{MODE} {AR}|{AR} {MODE}|{MODE} [1-9]00|[1-9]00 {MODE})`],
  ['{HARD}', String.raw`(?:{ZONE}|סטריידים|האצות|ספרינטים|גבעות|עליות)`],
  ['{EASY}', String.raw`(?:קלה?|ריצה קלה|ריצה ארוכה|ארוכה|חימום|שחרור|צינון)`],
  ['{ZONE}', String.raw`(?:טמפו|סף|קצב סף|קצב מרתון|מהיר)`],
  ['{P}', String.raw`(?:ב-?|בקצב )\d{1,2}:[0-5]\d(?:-\d{1,2}:[0-5]\d)?`],
  ['{C}', String.raw`\d{1,2}:[0-5]\d`],
  ['{AR}', String.raw`(?:\d{1,3} ?(?:דקות|דקה|דק'|דק|שניות|שנ'|שנ)|[1-9]\d{2} ?(?:מטר|מ'))`],
  ['{A}', String.raw`(?:\d{1,3} ?(?:דקות|דקה|דק'|דק|שניות|שנ'|שנ)|\d{1,2}(?:\.\d)? ?(?:ק"מ|קמ)|[1-9]\d{2,4} ?(?:מטר|מ'))`],
  ['{RW}', String.raw`(?:מנוחה|התאוששות|הפסקה)`],
  ['{MODE}', String.raw`(?:ג'וג|הליכה)`],
];
const PART = new RegExp(`^(?:${TOKENS.reduce((p, [name, body]) => p.replaceAll(name, () => body), '{PART}')})$`);
/** Every word that may be typed. A word that is only dropped on the way is not here. */
const WORDS = new RegExp(String.raw`(?<![\u0590-\u05FFa-z])(?:דקות|דקה|דק'|דק|שניות|שנ'|שנ|ק"מ|קמ|מטר|מ'|קלה|קל|ריצה|ארוכה|חימום|שחרור|צינון|טמפו|סף|בקצב|קצב|מרתון|מהיר|מנוחה|התאוששות|הפסקה|ג'וג|הליכה|סטריידים|האצות|ספרינטים|גבעות|עליות|שעתיים|שעה|וחצי|ב|minutes?|mins?|seconds?|secs?|kms?|k|m|met(?:er|re)s?|miles?|easy|jog|run|long|warm[ -]?up|cool[ -]?down|tempo|threshold|marathon pace|hard|fast|rest|recovery|walk|at|strides|hills|hours?|x)(?![\u0590-\u05FFa-z])`, 'g');

/**
 * As typed: only words that are read, no range but of two paces, no comma inside a number, no h:mm:ss, no `3x4x400`, and
 * no sets in brackets with nothing between them or left open.
 */
function plain(typed: string): boolean {
  const left = typed.replace(/(?<=\d)(?=[\u0590-\u05FFa-z])|(?<=x)(?=\d)/g, ' ').replace(WORDS, ' ');
  return typed.split('(').length === typed.split(')').length
    && !/[^\d\s,.:'"/@()+-]/.test(left)
    && !/(?<![\d:])\d+(?:\.\d+)?\s*-\s*\d|\d,\d|:\d{2}:|\d\.\d{2}|\dx\d+x/.test(typed)
    && !/\d+x\(\d+x[^)]*\)(?!\s*(?:מנוחה|התאוששות|הפסקה|rest|recovery))/.test(typed);
}
/** "10 ק״מ", "45 דקות": the whole sentence. It is an easy run, and no pace was given. */
const RUN_ALONE = /^(?:ריצה )?(?:\d{1,2}(?:\.\d)? ?(?:ק"מ|קמ)|\d{1,3} ?(?:דקות|דק'|דק))(?: ריצה)?$/;
/** The first part that is in no known form; '' when there is nothing to read, null when all are known. */
function unknownForm(text: string, clock: boolean): string | null {
  const parts = splitOutside(text.replace(/\n/g, ','), /[,;]/).map((p) => p.replace(/\s+/g, ' '));
  // `ריצה 1:20`: an hour and twenty, or a pace?
  if (parts.length === 1 && !clock && RUN_ALONE.test(parts[0])) return null;
  if (!parts.length || parts.length > 12) return '';
  return parts.find((p) => !PART.test(p)) ?? null;
}

const PACK_PACES = new RegExp(String.raw`(?:(?<![\u0590-\u05FFa-z])(?:ב-?|בקצב )|x\d{3,4} )(\d{1,2}:[0-5]\d(?:-\d{1,2}:[0-5]\d)?)(?: ?\((\d{1,2}:[0-5]\d(?:-\d{1,2}:[0-5]\d)?)\))?(?: ?\(\((\d{1,2}:[0-5]\d(?:-\d{1,2}:[0-5]\d)?)\)\))?`);
const CLOCK_ALONE = /(?<!(?:מנוחה|התאוששות|הפסקה|ג'וג|הליכה) )(?<!\d)\d{1,2}:\d{2}/;
/**
 * The club's way of writing three packs, `3:15 (3:25) ((3:35))`: brackets only right after a pace, each a pace and none
 * faster than the one before, beside the only pace of its line. The day session gives any other clock in brackets to a
 * pack, or drops it.
 */
export function packsOk(text: string): boolean {
  return text.split('\n').every((line) => {
    let left = line.replace(/\s+/g, ' ');
    let paces = 0;
    let written = false;
    for (let m = left.match(PACK_PACES); m; m = left.match(PACK_PACES)) {
      let before: { lo: number; hi: number } | null = null;
      for (const said of [m[1], m[2], m[3]].filter(Boolean)) {
        const ends = said.split('-').map(clockSec);
        const [lo, hi] = [Math.min(...ends), Math.max(...ends)];
        if (before && (lo < FASTEST_PACE || hi > SLOWEST_PACE || lo < before.lo || hi < before.hi)) return false;
        before = { lo, hi };
      }
      paces++;
      written ||= !!(m[2] || m[3]);
      left = `${left.slice(0, m.index)} ${left.slice(m.index! + m[0].length)}`;
    }
    return !/[()]/.test(left) && (!written || (paces === 1 && !CLOCK_ALONE.test(left)));
  });
}

type Work = Exclude<QuickStep, { kind: 'rest' }>;
type Rest = Pick<Extract<QuickStep, { kind: 'rest' }>, 'length'>;
const within = (n: number, lo: number, hi: number) => n >= lo && n <= hi;
const paceOk = (e: Work['effort']) => e?.kind !== 'pace' || (e.min >= FASTEST_PACE && e.max <= SLOWEST_PACE);
const restOk = ({ length: l }: Rest) => (l.measure === 'time' ? within(l.value, 10, 600) : within(l.value, 50, 1000));
const isZone = (e: Work['effort'], zone: string) => e?.kind === 'zone' && e.zone === zone;

/** The clock can be the time of the whole distance: 2:30 to 7:00 a km read that way, or over a km a pace slower than 6:30. */
function wholeTime(metres: number, e: Work['effort']): boolean {
  if (e?.kind !== 'pace' || metres === 1000) return false;
  return within(Math.trunc((e.min * 1000) / metres), 150, 420) || (metres > 1000 && e.max > 390);
}

/** The step (0-based) whose numbers no coach would want to see again; null = none. `bare`: the steps whose kilometres were a number alone. */
function oddStep(steps: QuickStep[], bare: Set<number>): number | null {
  let reps = false;
  const hard = steps.some((s) => s.kind === 'reps' || (s.kind === 'run' && !isZone(s.effort, 'easy')));
  for (const [i, s] of steps.entries()) {
    const before = steps[i - 1];
    const afterBareSet = before?.kind === 'reps' && !before.rest;
    if (s.kind === 'rest') {
      // `2x(4x400) מנוחה 3`: between the sets, or between the reps?
      if (afterBareSet || !restOk(s)) return i;
      continue;
    }
    if (!paceOk(s.effort)) return i;
    if (s.kind === 'run') {
      if (!s.length) return i;
      const v = s.length.value;
      const time = s.length.measure === 'time';
      if (time ? !within(v, 180, 9000) : !within(v, 500, 60000)) return i;
      // `3 ק"מ ב-10:00`; `10 קל` around a workout: km, or minutes?
      if (!time && (wholeTime(v, s.effort) || (hard && bare.has(i) && v > 5000))) return i;
      if (!isZone(s.effort, 'easy')) continue;
      // `3 דקות מהיר, 2 קל`: two kilometres, or two minutes?
      if (!time && bare.has(i) && before?.kind === 'run' && !isZone(before.effort, 'easy') && before.length?.measure === 'time' && before.length.value <= 300) return i;
      if (reps && (time ? v > 3600 : v > 15000)) return i;
      // `6x1000, 2 קל`: the end, or the running between the reps?
      if (afterBareSet && (time ? v < 600 : v < 2000 || (bare.has(i) && v <= 5000))) return i;
      continue;
    }
    if (s.rest && !restOk(s.rest)) return i;
    const v = s.work.value;
    const sprint = isZone(s.effort, 'sprint');
    if (s.work.measure === 'time' ? !within(v, 10, sprint ? 120 : 2400) : !within(v, 50, sprint ? 1000 : 9999)) return i;
    if (s.work.measure === 'distance' && wholeTime(v, s.effort)) return i;
    reps = true;
  }
  return steps.some((s) => s.kind !== 'rest') ? null : 0;
}

/** `text`: the typed sentence as `readSentence` read it. */
export function whyAsk(typed: string, text: string, parse: Omit<QuickParse, 'ask'>): AskWhy | null {
  const said = typed.split(/\r?\n/).map((l) => sayPlain(normalizeQuick(l))).join(' ');
  const form = unknownForm(text, said.includes(':'));
  if (form !== null || !plain(said)) return { code: 'form', text: form || said };
  const bare = new Set(parse.assumptions.filter((a) => a.code === 'bare-km').map((a) => a.step));
  // `5 קל … 10 דקות קל`: the 5 was turned into minutes, and can be km.
  const turned = parse.assumptions.find((a) => a.code === 'bare-minutes');
  const step = turned?.step ?? oddStep(parse.steps, bare);
  return step === null ? null : { code: 'number', step };
}
export function mustAsk(typed: string, text: string, parse: Omit<QuickParse, 'ask'>): boolean {
  return parse.unknown.length + parse.noLength.length + parse.looks.length > 0 || whyAsk(typed, text, parse) !== null;
}
