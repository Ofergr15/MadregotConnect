import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_READER } from '@/lib/academy/line-reader';
import { lineReader } from '@/lib/academy/one-line-reader';
import { NEW_READER } from '@/lib/academy/reader-new';
import { resolveWorkout } from '@/lib/day-session/model';
import { parseClubText } from '@/lib/day-session/workout';
import { FEATURES } from '@/lib/features/flags';
import lines from './fixtures/quick-text-lines-new.json';

const club = vi.hoisted(() => ({ on: false, broken: false }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => { if (club.broken) throw new Error('db'); return f === 'one_line_reader_new' && club.on; } }));
const db = () => ({}) as never;
beforeEach(() => { club.on = false; club.broken = false; });

/** The shapes of a new reading that need no question, and how the live reader is told the same thing. */
const clock = (m: string, s: string) => (Number(s) ? `${Number(m) * 60 + Number(s)} שניות` : `${Number(m)} דקות`);
const SURE: Array<[RegExp, (...g: string[]) => string]> = [
  [/(מנוחה|התאוששות|הפסקה|rest|recovery) (\d{1,2}):(\d\d) (?:דק׳|דקות|min)/, (_, w, m, s) => `${w} ${clock(m, s)}`],
  [/(^|[,;+] ?)(\d+x)(\d):(\d\d) (?:דק׳|דקות|min)/, (_, a, n, m, s) => `${a}${n}${clock(m, s)}`],
  [/(^|[,;+] ?)([1-9]\d):(\d\d) (?:דק׳|דקות|min)/, (_, a, m, s) => `${a}${clock(m, s)}`],
  [/1 ש׳ וחצי/, () => '90 דקות'],
  // 27.12: a minute of rest in words, after the bare metres of a rep.
  [/(x\d{3,5}) דקה (?=מנוחה|הליכה|ג׳וג)/, (_, a) => `${a} 1 דקות `],
  [/(x\d{3,5}) דקתיים (?=מנוחה|הליכה|ג׳וג)/, (_, a) => `${a} 2 דקות `],
  [/(x\d{3,5}) דקה וחצי (?=מנוחה|הליכה|ג׳וג)/, (_, a) => `${a} 90 שניות `],
];
/** The rest written short is the same word, however often it is in the line. */
const written = (line: string) => line.replace(/(?<![\u0590-\u05FF])מנ[׳'](?![\u0590-\u05FF])/g, 'מנוחה');

/** The app's copy of this table is ios/MadregotTests/Fixtures/quick-text-lines.json. */
describe('one_line_reader_new: the coach\'s lines, as the app that has the same reading reads them', () => {
  it.each(lines.map((l) => [l.line, l] as const))('%s', (_, row) => {
    const read = NEW_READER.parseQuickText(row.line);
    if ('steps' in row) expect(read.steps).toEqual(row.steps);
    expect(read.ask).toBe(row.ask);
    for (const list of ['unknown', 'noLength', 'looks'] as const) {
      const said = (row as Partial<Record<typeof list, string[]>>)[list];
      const half = list === 'looks' && read.assumptions.some((a) => a.code === 'second-work');
      if (said && !half) expect([list, read[list].length > 0]).toEqual([list, said.length > 0]);
    }
  });

  it('a line that asked and goes on now has one new part, of one of the known shapes, and nothing else in it is new', () => {
    let freed = 0;
    for (const { line } of lines) {
      const now = NEW_READER.parseQuickText(line);
      if (now.ask || !LIVE_READER.parseQuickText(line).ask) continue;
      freed++;
      const long = written(line);
      const shapes = SURE.filter(([re]) => re.test(long));
      expect([line, shapes.length]).toEqual([line, long === line ? 1 : Math.min(shapes.length, 1)]);
      // With that part said the way the live reader knows, the live reader reads the very same workout and asks nothing.
      const said = LIVE_READER.parseQuickText(shapes.length ? long.replace(shapes[0][0], shapes[0][1]) : long);
      expect([line, said.ask, said.steps]).toEqual([line, false, now.steps]);
    }
    expect(freed).toBeGreaterThan(10);
  });

  it('a line with the short rest word that goes on is the line with the word written out, and that goes on too', () => {
    let short = 0;
    for (const { line } of lines) {
      const now = NEW_READER.parseQuickText(line);
      if (written(line) === line || now.ask) continue;
      short++;
      const long = NEW_READER.parseQuickText(written(line));
      expect([line, long.ask, long.steps]).toEqual([line, false, now.steps]);
    }
    expect(short).toBeGreaterThan(10);
  });

  it('a line that goes on in both readers is the same workout in both', () => {
    for (const { line } of lines) {
      const [was, now] = [LIVE_READER.parseQuickText(line), NEW_READER.parseQuickText(line)];
      if (!was.ask && !now.ask) expect([line, now.steps]).toEqual([line, was.steps]);
    }
  });

  it('two new parts in one line are a question, though each alone is not', () => {
    expect(NEW_READER.parseQuickText('6x2:30 דקות מנוחה 1:00').ask).toBe(false);
    expect(NEW_READER.parseQuickText('6x2:30 דקות מנוחה 1:30 דק׳').ask).toBe(true);
  });

  // The app sends the sentence already in these words (DSSentence.text), and after a question was answered too.
  it('the sentence in the words it was read in is the same workout in both readers, with the switch on and off', () => {
    for (const { line } of lines) {
      const said = NEW_READER.readSentence(line).text;
      const { steps } = NEW_READER.parseQuickText(line);
      expect([line, NEW_READER.readSentence(said).text]).toEqual([line, said]);
      expect([line, NEW_READER.parseQuickText(said).steps, LIVE_READER.parseQuickText(said).steps]).toEqual([line, steps, steps]);
      expect([line, parseClubText(said).steps]).toEqual([line, parseClubText(said, NEW_READER).steps]);
    }
  });
});

/**
 * The app's copy (ios/MadregotTests/Fixtures/quick-text-lines.json) must be the identical file, byte for byte, or the app and the
 * server can read one sentence as two workouts and both suites stay green. Changed the table? Put the same file in the app, and the
 * new sha1 here and in the app's test. A fix in the live ../lib/academy/quick-words.ts or quick-known.ts must also go into
 * ../lib/academy/reader-new, which has its own copy of both until the switch is on for good.
 */
it('the table is the file the app has too', () => {
  const file = readFileSync('src/__tests__/fixtures/quick-text-lines-new.json');
  expect(createHash('sha1').update(file).digest('hex')).toBe('c3f3302e8d27b121e51ffa2079ad9ddd0284b0c7');
});

describe('the switch', () => {
  const read = async (quickText: string) => resolveWorkout({ quickText, steps: null, title: null }, await lineReader(db));

  it('ships off, and off or not read is the live reader', async () => {
    expect(FEATURES.one_line_reader_new.defaultEnabled).toBe(false);
    expect(await lineReader(db)).toBe(LIVE_READER);
    club.on = true;
    expect(await lineReader(db)).toBe(NEW_READER);
    club.broken = true;
    expect(await lineReader(db)).toBe(LIVE_READER);
  });

  it('off, every line of the new table is built for the watch exactly as with no switch at all', async () => {
    for (const { line } of lines) {
      const { steps, unknown, noLength, looks, ask, why } = await read(line);
      expect({ steps, unknown, noLength, looks, ask, why }).toEqual(parseClubText(line));
    }
  });

  it('on, the day session builds the new reading', async () => {
    club.on = true;
    const set = (await read('8x400 מנוחה 1:30 דק׳')).steps[0];
    expect(set.repeatSteps![1]).toMatchObject({ durationType: 'time', durationValue: 90 });
  });

  it('steps that were sent are stored as they are, whatever the sentence says', () => {
    const steps = parseClubText('4x10 2:00 דקות מנוחה').steps;
    for (const reader of [LIVE_READER, NEW_READER]) expect(resolveWorkout({ quickText: '10 ק״מ', steps, title: null }, reader).steps).toBe(steps);
  });

  it('nobody but the switch hands out the new reader', () => {
    for (const f of ['src/lib/day-session/workout.ts', 'src/lib/day-session/model.ts', 'src/lib/ai/parser.ts', 'src/app/api/day-session/route.ts', 'src/app/api/watch/preview/route.ts', 'src/app/api/parse-workout/route.ts', 'src/lib/plan-builder/server.ts']) {
      expect([f, readFileSync(f, 'utf8').includes('reader-new')]).toEqual([f, false]);
    }
  });
});
