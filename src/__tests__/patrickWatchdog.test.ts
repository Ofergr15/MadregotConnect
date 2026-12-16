import { describe, expect, it } from 'vitest';
import { alertText, decide } from '@/lib/patrick/watchdog';

const now = Date.parse('2026-12-16T10:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

describe('patrick worker watchdog', () => {
  it('stays quiet while snapshots are fresh, and when there was never one', () => {
    expect(decide(ago(2), { down: null }, now).send).toBeNull();
    expect(decide(null, { down: null }, now).send).toBeNull();
  });
  it('alerts once per outage', () => {
    const first = decide(ago(6), { down: null }, now);
    expect(first.send).toBe('down');
    expect(first.next.down).toBe(ago(6));
    expect(decide(ago(30), first.next, now).send).toBeNull(); // the next ticks of the same outage
  });
  it('says it is back once, then resets', () => {
    const up = decide(ago(1), { down: ago(20) }, now);
    expect(up).toEqual({ send: 'up', next: { down: null } });
    expect(decide(ago(1), up.next, now).send).toBeNull();
  });
  it('the push names only the time, in Israel', () => {
    expect(alertText('down', '2026-12-16T07:22:00Z', 'he')).toBe('פטריק לא מחובר מ-09:22');
    expect(alertText('up', '2026-12-16T07:22:00Z', 'he')).toBe('פטריק חזר לפעול');
  });
});
