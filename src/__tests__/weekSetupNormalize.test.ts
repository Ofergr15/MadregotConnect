import { describe, expect, it } from 'vitest';
import { normalizeWeekData } from '@/lib/week-setup/normalize';

/**
 * normalizeWeekData is what keeps the "start of week" screen from crashing on a partial
 * answer (a proxy error page, a deploy mid-swap). Synthetic data only.
 */
describe('normalizeWeekData', () => {
  it.each([[{}], [null], [undefined], ['oops'], [[1, 2]]])('gives an empty week for %j', (raw) => {
    const d = normalizeWeekData(raw, '2026-12-13');
    expect(d.weekStart).toBe('2026-12-13');
    expect(d.plan).toEqual({ status: 'none', createdAt: null, newestStatus: 'none', delivered: null });
    expect(d.pdf).toEqual({ training: null, nutrition: null });
    expect(d.days).toEqual([]);
    expect(d.staff).toEqual([]);
    expect(d.log).toEqual([]);
    expect(d.mine).toEqual([]);
    expect(d.watches).toBeNull();
    expect(d.workoutHour).toBe(5);
    expect(d.qualityPicked).toBe(false);
    expect(d.me).toEqual({ id: null, admin: false, coach: false, approver: false });
    expect(d.readiness.done).toBeLessThan(d.readiness.total);
    expect(d.readiness.total).toBeGreaterThan(0);
  });

  it('keeps a full answer and fills only what is missing', () => {
    const d = normalizeWeekData(
      {
        weekStart: '2026-12-06',
        weekNumber: 3,
        workoutHour: 6,
        plan: { status: 'sent' },
        days: [{ date: '2026-12-06' }, { date: '2026-12-07', sessions: [{ id: 's1' }] }],
        me: { id: 'a1', admin: 1, coach: 0 },
        watches: { sent: 2 },
      },
      '2026-12-13',
    );
    expect(d.weekStart).toBe('2026-12-06');
    expect(d.weekNumber).toBe(3);
    expect(d.workoutHour).toBe(6);
    expect(d.plan).toEqual({ status: 'sent', createdAt: null, newestStatus: 'sent', delivered: null });
    expect(d.days[0]).toMatchObject({ date: '2026-12-06', sessions: [] });
    expect(d.days[1].sessions).toHaveLength(1);
    expect(d.me).toEqual({ id: 'a1', admin: true, coach: false, approver: false });
    expect(d.watches).toMatchObject({ sent: 2, failed: [] });
  });

  it('treats a non-positive readiness total as missing', () => {
    const empty = normalizeWeekData({}, 'w').readiness.total;
    expect(normalizeWeekData({ readiness: { done: 2, total: 0 } }, 'w').readiness).toMatchObject({ done: 2, total: empty });
    expect(normalizeWeekData({ readiness: { done: 2, total: 7, next: 'plan' } }, 'w').readiness).toMatchObject({ total: 7, next: 'plan' });
  });

  it('survives a null day entry', () => {
    const d = normalizeWeekData({ days: [null] }, 'w');
    expect(d.days).toHaveLength(1);
    expect(d.days[0].sessions).toEqual([]);
  });
});
