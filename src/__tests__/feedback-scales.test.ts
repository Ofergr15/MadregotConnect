import { describe, expect, it } from 'vitest';
import { feelInfo, parseFeedbackInput, rpeHex, rpeLabel } from '@/lib/feedback-scales';

// The basics live in feedbackScalesParse.test.ts; this file covers the full scales and the edges.

const RPE = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const EMPTY = { feel: null, difficulty: null, pain: null, wantsFeedback: null };

describe('feelInfo', () => {
  it.each([
    [0, 'חלש מאוד', '😣', '#d32f2f'],
    [1, 'חלש', '😕', '#f57c00'],
    [2, 'רגיל', '😐', '#fbc02d'],
    [3, 'חזק', '🙂', '#66bb6a'],
    [4, 'חזק מאוד', '😄', '#22c55e'],
  ])('feel %i is %s', (feel, label, emoji, hex) => {
    expect(feelInfo(feel)).toEqual({ label, emoji, hex });
  });

  it.each([undefined, -1, 2.5, NaN])('has no face for %s', (feel) => {
    expect(feelInfo(feel)).toBeNull();
  });
});

describe('rpeHex', () => {
  it('gives every step its own colour, easy green to maximal red', () => {
    const colours = RPE.map(rpeHex);
    expect(new Set(colours).size).toBe(10);
    expect(colours[0]).toBe('#22c55e');
    expect(colours[9]).toBe('#c62828');
  });

  it('rounds a fraction to the nearest step', () => {
    expect(rpeHex(6.4)).toBe(rpeHex(6));
    expect(rpeHex(6.5)).toBe(rpeHex(7));
  });

  it('clamps a negative value and greys out a missing one', () => {
    expect(rpeHex(-3)).toBe(rpeHex(1));
    expect(rpeHex(undefined)).toBe('#BBBBBB');
  });
});

describe('rpeLabel', () => {
  it('bands 1-10 in pairs', () => {
    expect(RPE.map(rpeLabel)).toEqual([
      'קל', 'קל',
      'קל-בינוני', 'קל-בינוני',
      'בינוני-קשה', 'בינוני-קשה',
      'קשה', 'קשה',
      'קשה מאוד', 'קשה מאוד',
    ]);
  });

  it('shows a dash for a missing answer', () => {
    expect(rpeLabel(undefined)).toBe('—');
  });
});

describe('parseFeedbackInput', () => {
  it.each<[string, unknown[]]>([
    ['feel', [0, 1, 2, 3, 4]],
    ['difficulty', RPE],
    ['pain', [true, false]],
    ['wantsFeedback', [true, false]],
  ])('keeps every allowed %s as sent, falsy ones included', (field, values) => {
    for (const v of values) {
      expect(parseFeedbackInput({ [field]: v })).toEqual({ ok: true, value: { ...EMPTY, [field]: v } });
    }
  });

  it('reads an explicit null as not answered', () => {
    expect(parseFeedbackInput({ ...EMPTY })).toEqual({ ok: true, value: EMPTY });
  });

  it('drops keys it does not know', () => {
    const res = parseFeedbackInput({ feel: 3, athlete_id: 'athlete-1', notes: 'synthetic' });
    expect(res).toEqual({ ok: true, value: { ...EMPTY, feel: 3 } });
  });

  it.each<[string, unknown]>([
    ['feel', NaN],
    ['feel', true],
    ['feel', ''],
    ['difficulty', 7.5],
    ['difficulty', '7'],
    ['difficulty', Infinity],
    ['difficulty', [5]],
    ['pain', 0],
    ['pain', 'false'],
    ['wantsFeedback', 'true'],
  ])('refuses %s = %j', (field, v) => {
    expect(parseFeedbackInput({ [field]: v })).toEqual({ ok: false, field });
  });

  it('names the first bad field when several are wrong', () => {
    expect(parseFeedbackInput({ wantsFeedback: 1, pain: 1, difficulty: 11, feel: 5 })).toEqual({ ok: false, field: 'feel' });
    expect(parseFeedbackInput({ feel: 2, wantsFeedback: 1, pain: 1 })).toEqual({ ok: false, field: 'pain' });
  });
});
