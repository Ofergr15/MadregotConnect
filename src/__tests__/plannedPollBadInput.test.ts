import { describe, expect, it } from 'vitest';
import { validPoll, type PlannedPoll } from '@/lib/week-setup/planned-polls';

// POST /api/week-setup/polls calls validPoll on the raw JSON outside its try: a question
// or an option that is not a string made `.trim()` (or `.map`) throw — a 500, not a 400.
const now = '2026-11-29T08:00:00.000Z';
const sendAt = '2026-12-01T08:00:00.000Z';
const v = (x: Record<string, unknown>) => validPoll(x as Partial<PlannedPoll>, now);

describe('validPoll on JSON that is not a poll', () => {
  it('a question that is not a string', () => {
    expect(v({ question: 5, options: ['a', 'b'], sendAt })).toBe('question');
    expect(v({ question: { he: 'x' }, options: ['a', 'b'], sendAt })).toBe('question');
  });
  it('options that are not a list of strings', () => {
    expect(v({ question: 'q', options: 'ab', sendAt })).toBe('options');
    expect(v({ question: 'q', options: [null, 'b'], sendAt })).toBe('options');
    expect(v({ question: 'q', options: [{}, 'b'], sendAt })).toBe('options');
  });
  it('numbers still count as answers (the route stores String(o))', () => {
    expect(v({ question: 'q', options: [1, 2], sendAt })).toBeNull();
  });
  it('sendAt / closesAt that are not strings', () => {
    expect(v({ question: 'q', options: ['a', 'b'], sendAt: 5 })).toBe('sendAt');
    expect(v({ question: 'q', options: ['a', 'b'], sendAt, closesAt: 5 })).toBe('closesAt');
  });
  it('a good poll is still good', () => {
    expect(v({ question: 'q', options: ['a', 'b'], sendAt })).toBeNull();
  });
});
