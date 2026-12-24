import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import {
  parseDay, parseDuration, parsePaceCell, parsePastedRows, rowProblems, rowsToWorkouts, splitTsv, unreadCells, workoutsToRows, formatDuration, emptyRow,
} from '@/lib/web-admin/plan-table';

const WEEK = '2026-12-27'; // a Sunday

describe('cell readers', () => {
  it('reads days the way a coach writes them', () => {
    expect(parseDay('א')).toBe(0);
    expect(parseDay("ג'")).toBe(2);
    expect(parseDay('יום ה׳')).toBe(4);
    expect(parseDay('שבת')).toBe(6);
    expect(parseDay('שני')).toBe(1);
    expect(parseDay('Tue')).toBe(2);
    expect(parseDay('1')).toBe(0);
    expect(parseDay('29/12', WEEK)).toBe(2);
    expect(parseDay('2/1', WEEK)).toBe(6); // the week crosses New Year
    expect(parseDay('2027-01-01', WEEK)).toBe(5);
    expect(parseDay('5/1', WEEK)).toBeNull(); // outside the week
    expect(parseDay('בלה')).toBeNull();
  });

  it('reads durations: metres, km, minutes, seconds, open', () => {
    expect(parseDuration('400')).toEqual({ durationType: 'distance', durationValue: 400 });
    expect(parseDuration('1.5 ק״מ')).toEqual({ durationType: 'distance', durationValue: 1500 });
    expect(parseDuration('5')).toEqual({ durationType: 'distance', durationValue: 5000 });
    expect(parseDuration('2km')).toEqual({ durationType: 'distance', durationValue: 2000 });
    expect(parseDuration('10 דק׳')).toEqual({ durationType: 'time', durationValue: 600 });
    expect(parseDuration("10'")).toEqual({ durationType: 'time', durationValue: 600 });
    expect(parseDuration('90 שנ׳')).toEqual({ durationType: 'time', durationValue: 90 });
    expect(parseDuration('1:30')).toEqual({ durationType: 'time', durationValue: 90 });
    expect(parseDuration('')).toEqual({ durationType: 'open' });
    expect(parseDuration('הרבה')).toBeNull();
  });

  it('formats durations so they read back the same', () => {
    for (const d of [{ durationType: 'distance', durationValue: 400 }, { durationType: 'distance', durationValue: 1600 }, { durationType: 'time', durationValue: 600 }, { durationType: 'time', durationValue: 90 }, { durationType: 'time', durationValue: 150 }] as const) {
      expect(parseDuration(formatDuration(d))).toEqual(d);
    }
  });

  it('reads the club pace notation per pack', () => {
    expect(parsePaceCell('3:30 (3:40) ((3:50))')).toEqual({ g1: { min: 210, max: 210 }, g2: { min: 220, max: 220 }, g3: { min: 230, max: 230 } });
    expect(parsePaceCell('4:15-4:25 (4:25-4:35) ((4:35-4:45))').g3).toEqual({ min: 275, max: 285 });
    expect(parsePaceCell('4:40–5:15')).toEqual({ g1: { min: 280, max: 315 }, g2: { min: 280, max: 315 }, g3: { min: 280, max: 315 } });
    expect(parsePaceCell('קל').g1).toBeNull();
    expect(parsePaceCell('').g1).toBeNull();
  });
});

describe('paste from Sheets', () => {
  it('splits tab-separated text, quoted cells included', () => {
    expect(splitTsv('a\tb\n"c\nd"\t"say ""hi"""\r\n\n')).toEqual([['a', 'b'], ['c\nd', 'say "hi"']]);
  });

  it('reads a header-less paste in the table order and carries a blank day/name down', () => {
    const text = [
      'ג\tאינטרוולים\tחימום\t\t2 ק״מ\t5:00\t\t',
      '\t\tעבודה\t10\t400\t3:30 (3:40) ((3:50))\t200\tבמסלול',
      '\t\tשחרור\t\t10 דק׳\t\t\t',
      'ה\tארוכה\t\t\t14\t4:50 (5:05) ((5:20))\t\t',
    ].join('\n');
    const { rows, skipped } = parsePastedRows(text, WEEK);
    expect(skipped).toEqual([]);
    expect(rows.map((r) => [r.day, r.name, r.type, r.reps])).toEqual([
      [2, 'אינטרוולים', 'warmup', null], [2, 'אינטרוולים', 'interval', 10], [2, 'אינטרוולים', 'cooldown', null], [4, 'ארוכה', 'active', null],
    ]);
    expect(rows[1]).toMatchObject({ duration: '400', pace: '3:30 (3:40) ((3:50))', rest: '200', notes: 'במסלול' });
  });

  it('maps columns by a Hebrew header in any order and skips unreadable days', () => {
    const text = 'קצב\tיום\tמשך\tאימון\n4:30 (4:40) ((4:50))\tב\t8\tטמפו\nx\tבלה\t5\tקל';
    const { rows, skipped } = parsePastedRows(text, WEEK);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ day: 1, name: 'טמפו', duration: '8', pace: '4:30 (4:40) ((4:50))' });
    expect(skipped).toEqual([3]);
  });

  it('"10×400" in the duration cell fills the reps', () => {
    const { rows } = parsePastedRows('ד\tחזרות\t\t\t10×400\t3:20\t90 שנ׳', WEEK);
    expect(rows[0]).toMatchObject({ reps: 10, duration: '400', type: 'interval', rest: '90 שנ׳' });
  });

  it('1:75 is flagged, stops the save, and is no pace in the note; 0:90 is ninety seconds', () => {
    for (const t of ['1:75', '4:60']) expect(parseDuration(t), t).toBeNull();
    expect(parseDuration('0:90')).toEqual({ durationType: 'time', durationValue: 90 });
    const row = { ...emptyRow(2, 'x'), reps: 5, duration: '1:75', rest: '2:80', notes: 'במסלול' };
    expect(rowProblems(row)).toEqual(['duration', 'rest']);
    expect(unreadCells([row])).toEqual([{ name: 'x', field: 'duration', text: '1:75' }, { name: 'x', field: 'rest', text: '2:80' }]);
    expect(unreadCells([{ ...row, locked: true }, { ...row, duration: '400', rest: 'פתוח' }, emptyRow(3)])).toEqual([]);
    const paces = ['4:75', '(3:40)', 'קל', '4:40-5:15'].map((pace) => ({ ...row, duration: '400', rest: '', pace }));
    expect(unreadCells(paces)).toEqual([{ name: 'x', field: 'pace', text: '4:75' }]);
    expect(rowsToWorkouts([row], [])[0].steps[0].repeatSteps![0].notes).toBe('במסלול');
    const good = rowsToWorkouts([{ ...row, duration: '400', rest: '0:90', notes: '' }], [])[0].steps[0].repeatSteps!;
    expect(good[1]).toMatchObject({ durationType: 'time', durationValue: 90 });
    expect(good[0].notes).toBeUndefined();
  });

  it('a short distance stays metres when the session is edited: 80 m never becomes 80 km', () => {
    for (const cell of ['80 מ׳', '80מ׳', '80 מ', '80m', '80 m']) expect(parseDuration(cell)).toEqual({ durationType: 'distance', durationValue: 80 });
    // A typed bare number is read as before: under 100 is km.
    expect(parseDuration('80')).toEqual({ durationType: 'distance', durationValue: 80000 });
    for (const m of [50, 80, 99, 100, 150, 1000]) {
      const step = { order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' } as const;
      const reps = { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 6, repeatSteps: [
        { ...step, type: 'interval' }, { ...step, order: 2, type: 'recovery' },
      ] };
      const week = [{ dayOfWeek: 1, name: 'x', steps: [step, reps] }] as unknown as Parameters<typeof workoutsToRows>[0];
      const rows = workoutsToRows(week);
      expect(unreadCells(rows)).toEqual([]);
      expect(rowsToWorkouts(rows, week)[0]).toBe(week[0]); // untouched: the same session
      const edited = rowsToWorkouts(rows.map((r) => ({ ...r, name: 'y' })), week)[0]; // rebuilt from its cells
      expect(edited.name).toBe('y');
      expect(edited.steps).toEqual(week[0].steps);
    }
    for (let m = 1; m <= 45000; m += 1) {
      const text = formatDuration({ durationType: 'distance', durationValue: m });
      if (parseDuration(text)?.durationValue !== m) throw new Error(`${m}: ${text}`);
    }
  });

  it('every time the table writes, it can read: a loaded week never blocks its own save', () => {
    for (let s = 1; s <= 24000; s += 1) {
      const text = formatDuration({ durationType: 'time', durationValue: s });
      if (parseDuration(text)?.durationValue !== s) throw new Error(`${s}: ${text}`);
    }
  });
  it('flags an unreadable cell without dropping the row', () => {
    expect(rowProblems({ ...emptyRow(), duration: 'הרבה', pace: '3:3' })).toEqual(['duration']);
    expect(rowProblems({ ...emptyRow(), duration: '400', pace: '3:30 (3:40) ((3:50))' })).toEqual([]);
  });
});

describe('rows → the plan builder body', () => {
  it('builds steps with per-pack paces and a repeat block', () => {
    const { rows } = parsePastedRows('ג\tאינטרוולים\tחימום\t\t2 ק״מ\t\t\t\n\t\tעבודה\t10\t400\t3:30 (3:40) ((3:50))\t200\t', WEEK);
    const [w] = rowsToWorkouts(rows, []);
    expect(w.dayOfWeek).toBe(2);
    expect(w.name).toBe('אינטרוולים');
    expect(w.steps[0]).toMatchObject({ order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' });
    expect(w.steps[1]).toMatchObject({ order: 2, type: 'interval', durationType: 'open', repeatCount: 10 });
    expect(w.steps[1].repeatSteps).toEqual([
      { order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', targetPaceMinPerKm: 210, targetPaceMaxPerKm: 210, group2Pace: { min: 220, max: 220 }, group3Pace: { min: 230, max: 230 } },
      { order: 2, type: 'recovery', durationType: 'distance', durationValue: 200, targetType: 'no_target' },
    ]);
  });

  it('one pace for all packs carries no per-pack fields; prose pace goes to the notes', () => {
    const { rows } = parsePastedRows('א\tקל\t\t\t10\t5:30\t\t\nב\tקל\t\t\t8\tנינוח\t\t', WEEK);
    const ws = rowsToWorkouts(rows, []);
    expect(ws[0].steps[0]).toMatchObject({ targetType: 'pace', targetPaceMinPerKm: 330 });
    expect(ws[0].steps[0].group2Pace).toBeUndefined();
    expect(ws[1].steps[0]).toMatchObject({ targetType: 'no_target', notes: 'נינוח' });
  });

  const loaded: ParsedWorkout[] = [
    {
      dayOfWeek: 2, name: 'אינטרוולים', workoutKey: 'k-tue', workoutName: '10 × 400', expectedDistanceM: 8000,
      steps: [
        { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
        { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 10, repeatSteps: [
          { order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', targetPaceMinPerKm: 210, targetPaceMaxPerKm: 210, group2Pace: { min: 220, max: 220 }, group3Pace: { min: 230, max: 230 } },
          { order: 2, type: 'recovery', durationType: 'distance', durationValue: 200, targetType: 'no_target' },
        ] },
      ],
    },
    {
      dayOfWeek: 4, name: 'פירמידה', workoutKey: 'k-thu',
      steps: [{ order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 2, repeatSteps: [
        { order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 3, repeatSteps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 300, targetType: 'no_target' }] },
      ] }],
    },
    { dayOfWeek: 5, name: 'דופק', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 2400, targetType: 'heart_rate', targetHrMinPct: 70, targetHrMaxPct: 80 }] },
  ];

  it('shows a loaded week as rows, with the per-pack pace in the club notation', () => {
    const rows = workoutsToRows(loaded);
    expect(rows[1]).toMatchObject({ day: 2, reps: 10, duration: '400', pace: '3:30 (3:40) ((3:50))', rest: '200', src: 0 });
    expect(rows.filter((r) => r.locked).map((r) => r.src)).toEqual([1, 2]);
  });

  it('an untouched week is written back as the very same objects', () => {
    const out = rowsToWorkouts(workoutsToRows(loaded), loaded);
    expect(out).toHaveLength(3);
    out.forEach((w, i) => expect(w).toBe(loaded[i]));
  });

  it('an edited session is rebuilt; derived hints dropped, its key kept on the same day', () => {
    const rows = workoutsToRows(loaded);
    rows[1] = { ...rows[1], reps: 12 };
    const out = rowsToWorkouts(rows, loaded);
    expect(out[0]).not.toBe(loaded[0]);
    expect(out[0].steps[1].repeatCount).toBe(12);
    expect(out[0]).toMatchObject({ workoutKey: 'k-tue', workoutName: '10 × 400' });
    expect(out[0].expectedDistanceM).toBeUndefined();
    expect(out[1]).toBe(loaded[1]); // the locked ones stay exactly as they were
    expect(out[2]).toBe(loaded[2]);
  });

  it('a session moved to another day loses its key; renamed loses its approved name', () => {
    const rows = workoutsToRows(loaded).map((r) => (r.src === 0 ? { ...r, day: 3, name: 'חזרות' } : r));
    const moved = rowsToWorkouts(rows, loaded).find((w) => w.dayOfWeek === 3)!;
    expect(moved.workoutKey).toBeUndefined();
    expect(moved.workoutName).toBeUndefined();
    expect(moved.name).toBe('חזרות');
  });

  it('deleting a session drops it; an empty typed row is no session', () => {
    const rows = workoutsToRows(loaded).filter((r) => r.src !== 0);
    const out = rowsToWorkouts([...rows, emptyRow(6)], loaded);
    expect(out.map((w) => w.dayOfWeek)).toEqual([4, 5]);
  });

  it('round-trips a pasted week through the table', () => {
    const { rows } = parsePastedRows('ג\tאינטרוולים\tחימום\t\t2 ק״מ\t\t\t\n\t\tעבודה\t10\t400\t3:30 (3:40) ((3:50))\t200\t', WEEK);
    const built = rowsToWorkouts(rows, []);
    const again = workoutsToRows(built);
    expect(again.map((r) => [r.day, r.name, r.type, r.reps, r.duration, r.pace, r.rest])).toEqual(rows.map((r) => [r.day, r.name, r.type, r.reps, r.duration, r.pace, r.rest]));
    expect(again.some((r) => r.locked)).toBe(false);
  });
});
