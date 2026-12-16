import { describe, expect, it } from 'vitest';
import { feelInfo, rpeHex, rpeLabel, parseFeedbackInput } from '@/lib/feedback-scales';

describe('feedback scales', () => {
  it('maps feel 0-4 and rejects anything else', () => {
    expect(feelInfo(4)?.emoji).toBe('😄');
    expect(feelInfo(0)?.emoji).toBe('😣');
    expect(feelInfo(5)).toBeNull();
    expect(feelInfo(null)).toBeNull();
  });

  it('clamps RPE colour and bands the label', () => {
    expect(rpeHex(null)).toBe('#BBBBBB');
    expect(rpeHex(0)).toBe(rpeHex(1));
    expect(rpeHex(99)).toBe(rpeHex(10));
    expect(rpeLabel(null)).toBe('—');
    expect(rpeLabel(2)).toBe('קל');
    expect(rpeLabel(3)).toBe('קל-בינוני');
    expect(rpeLabel(8)).toBe('קשה');
    expect(rpeLabel(10)).toBe('קשה מאוד');
  });
});

describe('parseFeedbackInput', () => {
  it('accepts a full valid body and an empty one (all null)', () => {
    expect(parseFeedbackInput({ feel: 0, difficulty: 10, pain: false, wantsFeedback: true })).toEqual({
      ok: true,
      value: { feel: 0, difficulty: 10, pain: false, wantsFeedback: true },
    });
    expect(parseFeedbackInput({})).toEqual({ ok: true, value: { feel: null, difficulty: null, pain: null, wantsFeedback: null } });
  });

  it.each([
    [{ feel: 5 }, 'feel'],
    [{ feel: -1 }, 'feel'],
    [{ feel: 2.5 }, 'feel'],
    [{ feel: '3' }, 'feel'],
    [{ difficulty: 0 }, 'difficulty'],
    [{ difficulty: 11 }, 'difficulty'],
    [{ pain: 'yes' }, 'pain'],
    [{ wantsFeedback: 1 }, 'wantsFeedback'],
  ])('refuses %j (field %s) rather than clamping', (body, field) => {
    expect(parseFeedbackInput(body)).toEqual({ ok: false, field });
  });
});
