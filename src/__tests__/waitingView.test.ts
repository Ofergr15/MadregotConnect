import { describe, it, expect } from 'vitest';
import { waitingRows, WAITING_HREF, type ManagerHome } from '@/lib/admin/waiting-view';

const home = (over: Partial<ManagerHome['waiting']> = {}, urgent: unknown[] = []): ManagerHome =>
  ({
    urgent,
    waiting: { join: 2, pain: 1, unpaid: 3, oldestDays: { join: 4, pain: 0, unpaid: 7 }, ...over },
    week: [],
    rules: { painHours: 24, requestHours: 48 },
    at: '2026-12-17T00:00:00Z',
  }) as unknown as ManagerHome;

describe('waitingRows', () => {
  it('orders pain, join, unpaid and points each at its existing screen', () => {
    const rows = waitingRows(home());
    expect(rows.map((r) => r.kind)).toEqual(['pain', 'join', 'unpaid']);
    expect(rows.map((r) => r.href)).toEqual([WAITING_HREF.pain, WAITING_HREF.join, WAITING_HREF.unpaid]);
    expect(rows.map((r) => r.count)).toEqual([1, 2, 3]);
  });

  it('leaves out unpaid for a caller with no money screen (null), but keeps a real 0', () => {
    expect(waitingRows(home({ unpaid: null, oldestDays: { join: 1, pain: 1, unpaid: null } })).map((r) => r.kind)).toEqual(['pain', 'join']);
    const zero = waitingRows(home({ unpaid: 0 }));
    expect(zero.find((r) => r.kind === 'unpaid')).toMatchObject({ count: 0, oldestDays: null });
  });

  it('oldestDays is null when nothing waits and never negative', () => {
    const rows = waitingRows(home({ join: 0, pain: 2, oldestDays: { join: 9, pain: -3, unpaid: 1 } }));
    expect(rows.find((r) => r.kind === 'join')!.oldestDays).toBeNull();
    expect(rows.find((r) => r.kind === 'pain')!.oldestDays).toBe(0);
  });

  it('urgentNames lists each name once, join takes the "request" kind', () => {
    const urgent = [
      { kind: 'pain', name: 'נועה' },
      { kind: 'pain', name: 'נועה' },
      { kind: 'pain', name: 'דן' },
      { kind: 'request', name: 'רוני' },
    ];
    const rows = waitingRows(home({}, urgent));
    expect(rows.find((r) => r.kind === 'pain')!.urgentNames).toEqual(['נועה', 'דן']);
    expect(rows.find((r) => r.kind === 'join')!.urgentNames).toEqual(['רוני']);
    expect(rows.find((r) => r.kind === 'unpaid')!.urgentNames).toEqual([]);
  });
});
