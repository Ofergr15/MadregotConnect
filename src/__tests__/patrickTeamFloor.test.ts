import { describe, expect, it } from 'vitest';
import { causeOf, floorOf, nextRunText } from '@/lib/patrick/board';

const NOW = Date.parse('2026-12-16T08:30:00Z'); // 10:30 Israel

describe('patrick team floor', () => {
  it('puts each agent in one lane; never-started is grey, not a problem', () => {
    expect(floorOf({ agent: 'a', state: 'running' })).toBe('live');
    expect(floorOf({ agent: 'a', state: 'failed' })).toBe('problem');
    expect(floorOf({ agent: 'a', state: 'ok', stale: true })).toBe('problem');
    expect(floorOf({ agent: 'מחשב 2', state: 'stopped', stale: false })).toBe('notset');
    expect(floorOf({ agent: 'a', state: 'scheduled' })).toBe('scheduled');
    expect(floorOf({ agent: 'a', state: 'ok', last: 'הצליחה; הבאה ב-10:50' })).toBe('scheduled');
    expect(floorOf({ agent: 'a', state: 'on-demand' })).toBe('ready');
  });

  it('says why a problem is a problem', () => {
    expect(causeOf({ agent: 'רענון התור בלוח', state: 'failed', last: 'הריצה מ-09:18 עדיין תקועה ומחכה לאישור' })).toBe('needs_input');
    expect(causeOf({ agent: 'ניקוי דיסק', state: 'failed', last: 'הריצה של הלילה נעצרה לפני הסוף; הבאה ב-12:08' })).toBe('cut_off');
    expect(causeOf({ agent: 'x', state: 'ok', stale: true })).toBe('silent');
    expect(causeOf({ agent: 'x', state: 'failed' })).toBe('failed');
  });

  it('finds the next run from what the agent said, or its cadence', () => {
    expect(nextRunText({ agent: 'a', last: 'הבאה ב-12:08' }, NOW)).toBe('12:08');
    expect(nextRunText({ agent: 'a', role: 'מתוזמן · כל 30 דק׳', ts: '2026-12-16T08:02:00Z' }, NOW)).toBe('10:32');
    expect(nextRunText({ agent: 'a', role: 'ענן · כל שעה ב-:45' }, NOW)).toBe('10:45');
    expect(nextRunText({ agent: 'a', role: 'מתוזמן · 09:09' }, NOW)).toBe('09:09');
    expect(nextRunText({ agent: 'a', role: 'מתוזמן · 00:00 ו-12:00' }, NOW)).toBe('12:00');
    expect(nextRunText({ agent: 'a', role: 'מתוזמן · כבוי' }, NOW)).toBeNull();
  });
});
