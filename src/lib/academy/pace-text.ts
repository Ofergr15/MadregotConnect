import type { WorkoutStep } from '@/lib/ai/types';

/**
 * A pack's paces out of a coach's free text (the workout's note, its name), and nothing else. "19:30" is when to
 * meet, "2:00 rest" is a rest and "39:00" is a result: only what is surely a pace goes, and in doubt the text stays.
 * Surely a pace, with 2-9 minutes:
 *   - it says so: "4:30/km", "4.30 לק״מ", "קצב: 4:30", "@4:30";
 *   - the packs' notation: "3:20 (3:30) ((3:40))";
 *   - a narrow range or a list of the packs' ("4:30-4:40", "3:20 / 3:30 / 3:40"), and from 5:00 on, where it can be
 *     a morning, only one that is this workout's own;
 *   - a bare one ("3:20", "3.20") inside a pace of this very workout, unless it reads as a morning hour ("ב-6:15") or a rest.
 *
 * A step's own note is another matter (book-steps `stripPaceText`): the watch prints it instead of the runner's
 * pace whenever it holds any m:ss, so there every time goes.
 */
const T = String.raw`(?<![\d:.])0?[2-9][:.][0-5]\d(?![\d:]|\.\d)`;
const DASH = String.raw`\s*[-–—]\s*`;
/** One pace, a range, or the packs' two or three, each of them a range or not. */
const LIST = String.raw`${T}(?:\s*[-–—/]\s*${T}){0,5}`;
const PER_KM = String.raw`\s*(?:(?:min|דק['׳]?|דקות)\s*)?(?:\/\s*(?:km\b|ק["״'׳]*מ)|per\s+km\b|ל-?ק["״'׳]*מ|לקילומטר)`;
const PACE_WORD = String.raw`(?:ב?קצב(?:\s+של)?\s*:?\s*|\b(?:at\s+)?(?:a\s+)?pace(?:\s+of)?\s*:?\s*|@\s*)`;

const SAID = new RegExp(`(?:${PACE_WORD}|(?<![א-ת])ב[-־]?|\\bat\\s+)?${LIST}${PER_KM}`, 'gi');
const AFTER_WORD = new RegExp(`${PACE_WORD}${LIST}`, 'gi');
const PACKS = new RegExp(`${T}(?:${DASH}${T})?\\s*\\(\\s*${T}(?:${DASH}${T})?\\s*\\)(?:\\s*\\(\\(\\s*${T}(?:${DASH}${T})?\\s*\\)\\))?`, 'g');
const TIMES = new RegExp(LIST, 'g');
/** With the word that leads to it, which goes with it. */
const TIMES_LED = new RegExp(`((?<![א-ת])(?:[במ][-־]?|עד)\\s*|\\b(?:at|from|to)\\s+)?${LIST}`, 'gi');
/** A time of day follows: "ב-6:15", "בשעה 6:15", "at 6:15", "עד 7:00". */
const CLOCK_BEFORE = /(?:(?<![א-ת])(?:ב|מ|ל|עד|בין|שעה|בשעה|משעה|נפגשים|מפגש|יוצאים|מתחילים)\s*[-־:]?\s*|\b(?:at|from|to|by|until|till|between|meet|start)\s*:?\s*)$/i;
/** A length of time, not a pace. A rest that has its own number ("3:20 rest 2:00") does not name the time before it. */
const LENGTH_AFTER = /^\s*(?:min\s+|דק['׳]?\s*|דקות\s+)?(?:rest|recovery|walk|jog|h\b|hours?\b|מנוחה|התאוששות|הליכה|ג['׳]?וג|עמידה|ש['׳]|שעות)(?!\s*(?:של|of|:)?\s*\d)/i;

/**
 * "4:30 דק׳", "3 × 4:30": how long, said in minutes or counted. A pace per km that says minutes was taken before this,
 * and "ב-4:30" is not a length: "5 × 1 ק״מ ב-4:30 דק׳".
 */
const MINUTES_AFTER = /^\s*(?:דק['׳]|דקות|דקה|min(?:ute)?s?\b)/i;
const COUNTED = /\d\s*[×xX*]\s*$/;
/** Where a pace that said its minutes was, so that the word goes with it. */
const GONE = '\u0000';
const GONE_MINUTES = /\u0000\s*(?:דק['׳]|דקות|דקה|min(?:ute)?s?\b)/gi;

/** "3.20" can be a distance, or a date (3 October is 3.10). */
const DISTANCE_AFTER = /^\s*(?:km\b|k\b|m\b|mi|ק["״'׳]*מ|קילומטר|מ['׳]|מטר|מייל)/i;
const DATE = /^\d{1,2}\.(?:0[1-9]|1[0-2])$/;

const sec = (t: string) => { const [m, s] = t.split(/[:.]/).map(Number); return m! * 60 + s!; };

export type PaceRange = readonly [fast: number, slow: number];

const timesIn = (text: string): number[] => (text.match(new RegExp(T, 'g')) ?? []).map(sec);

/** Every pace range the steps hold, of every pack, also one that is written only in a running step's note. */
export function pacesOf(steps: WorkoutStep[]): PaceRange[] {
  const out: PaceRange[] = [];
  const add = (a?: number | null, b?: number | null) => { const all = [a, b].filter((x): x is number => !!x); if (all.length) out.push([Math.min(...all), Math.max(...all)]); };
  const walk = (list: WorkoutStep[]) => {
    for (const s of list) {
      add(s.targetPaceMinPerKm, s.targetPaceMaxPerKm);
      add(s.group2Pace?.min, s.group2Pace?.max);
      add(s.group3Pace?.min, s.group3Pace?.max);
      if (s.type !== 'rest' && s.type !== 'recovery') for (const m of (s.notes ?? '').match(TIMES) ?? []) add(Math.min(...timesIn(m)), Math.max(...timesIn(m)));
      if (s.repeatSteps) walk(s.repeatSteps);
    }
  };
  walk(steps);
  return out;
}

/** A time that may still be a pace: for a person to look at before it is sent. */
export const holdsTime = (text: string | null): boolean => /(?<![\d:.])0?[2-9][:.][0-5]\d(?![\d:])/.test(text ?? '');

/** The text without the paces, line by line; a line that holds none is not touched. */
export function withoutPaces(text: string, own: readonly PaceRange[]): string {
  return text.split('\n').flatMap((line) => {
    const cut = cutLine(line, own);
    if (cut === line) return [line];
    const tidy = cut
      .replace(/\(\s*\)/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s*([,·;])(?:\s*[,·;])+/g, '$1')
      .replace(/\s+([,.;])/g, '$1')
      .replace(/(?:\sב)?[-–—־,·:;@\s]+$/, '')
      .replace(/^[-–—,·:;\s]+/, '');
    return tidy ? [tidy] : [];
  }).join('\n');
}

function cutLine(line: string, own: readonly PaceRange[]): string {
  return line.replace(SAID, '').replace(PACKS, '').replace(AFTER_WORD, '')
    .replace(TIMES_LED, (all: string, lead: string | undefined, at: number, whole: string) => {
      const minutes = MINUTES_AFTER.test(whole.slice(at + all.length));
      const ledByB = !!lead?.startsWith('ב');
      if (LENGTH_AFTER.test(whole.slice(at + all.length)) || (!ledByB && (minutes || COUNTED.test(whole.slice(0, at))))) return all;
      const times = timesIn(all);
      const fast = Math.min(...times);
      if (Math.max(...times) - fast > 75) return all;
      const dotted = all.includes('.');
      if (dotted && (DATE.test(all.slice(lead?.length ?? 0)) || DISTANCE_AFTER.test(whole.slice(at + all.length)))) return all;
      // Nobody meets at 3:20: from five on it can be a morning.
      const morning = fast >= 300;
      const mine = times.every((t) => own.some(([a, b]) => t >= a && t <= b));
      if (mine) return morning && !minutes && CLOCK_BEFORE.test(whole.slice(0, at + (lead?.length ?? 0))) ? all : minutes ? GONE : '';
      return times.length > 1 && !morning && !dotted ? (minutes ? GONE : '') : all;
    }).replace(GONE_MINUTES, '');
}
