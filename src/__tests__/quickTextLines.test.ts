import { describe, expect, it } from 'vitest';
import { parseQuickText } from '@/lib/academy/quick-text';
import { readSentence } from '@/lib/academy/quick-words';
import { parseWorkout, resolveWorkout } from '@/lib/day-session/model';
import lines from './fixtures/quick-text-lines.json';

/** One table for the server and the app (ACPQuickWords.swift and ACPQuickKnown.swift are tested on a copy). */
describe('the coach\'s lines, as the app reads them', () => {
  it.each(lines.map((l) => [l.line, l] as const))('%s', (_, row) => {
    const read = parseQuickText(row.line);
    if ('steps' in row) expect(read.steps).toEqual(row.steps);
    expect(read.ask).toBe(row.ask);
    for (const list of ['unknown', 'noLength', 'looks'] as const) {
      const said = (row as Partial<Record<typeof list, string[]>>)[list];
      // The second half of a repeat is a list of its own in the app (`leftOut`).
      const half = list === 'looks' && read.assumptions.some((a) => a.code === 'second-work');
      if (said && !half) expect([list, read[list].length > 0]).toEqual([list, said.length > 0]);
    }
  });

  it('nothing is built in silence: a run with no length is always asked about', () => {
    for (const { line } of lines) {
      const read = parseQuickText(line);
      if (read.steps.some((s) => s.kind === 'run' && !s.length)) expect([line, read.noLength]).not.toEqual([line, []]);
    }
  });

  it('reading what was read changes nothing', () => {
    for (const { line } of lines) {
      const once = readSentence(line).text;
      expect([line, readSentence(once).text]).toEqual([line, once]);
    }
  });

  it('a newline separates, as a comma does', () => {
    expect(parseQuickText('2 קל\n5x1000 ב-4:05 מנוחה 2:00\n2 קל').steps).toEqual(parseQuickText('2 קל, 5x1000 ב-4:05 מנוחה 2:00, 2 קל').steps);
  });
});

describe('the day session', () => {
  it('the answer carries what to ask the coach', () => {
    expect(resolveWorkout({ quickText: '8 קל + 6 האצות', steps: null, title: null })).toMatchObject({ unknown: [], noLength: ['6 האצות'], looks: [], ask: true });
    expect(resolveWorkout({ quickText: '2 קל, 6x1000 3:35 (3:50) ((4:05)) מנוחה 90, 2 קל', steps: null, title: null }).ask).toBe(false);
    expect(resolveWorkout({ quickText: 'סולם 200-400-200', steps: null, title: null })).toMatchObject({ steps: [], unknown: ['סולם 200-400-200'] });
    expect(parseWorkout('6x9 דק + דקה מהיר').looks).toEqual(['דקה מהיר']);
  });

  it('the time of a rep is each pack\'s pace, never 1:25 per km', () => {
    const rep = parseWorkout('8x400 1:20 (1:25) ((1:30)) מנוחה 1').steps[0].repeatSteps![0];
    expect(rep).toMatchObject({ targetPaceMinPerKm: 200, group2Pace: { min: 213, max: 213 }, group3Pace: { min: 225, max: 225 } });
  });

  it('a rest on its own line keeps the packs\' paces', () => {
    const [set] = parseWorkout('6x1000 3:35 (3:50) ((4:05))\nמנוחה 90').steps;
    expect(set.repeatSteps).toHaveLength(2);
    expect(set.repeatSteps![0].group3Pace).toEqual({ min: 245, max: 245 });
  });
});
