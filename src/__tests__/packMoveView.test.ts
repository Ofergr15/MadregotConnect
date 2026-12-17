import { describe, it, expect } from 'vitest';
import { moveRequest, watchLine, moveErrorKey, movableRunners } from '@/lib/groups/pack-move-view';
import type { MoveSummary } from '@/lib/groups/pack-move-api';

const summary = (reason: string, resendDays: number[]) =>
  ({ watch: { reason, resendDays, onWatchDays: [], paceVariantChanges: false } }) as unknown as MoveSummary;

describe('pack-move view', () => {
  it('moveRequest trims the reason and omits it when blank', () => {
    expect(moveRequest('a', 'g', true, '  new pace  ')).toEqual({ athleteId: 'a', toGroupId: 'g', dryRun: true, reason: 'new pace' });
    expect(moveRequest('a', null, false, '   ')).toEqual({ athleteId: 'a', toGroupId: null, dryRun: false });
    expect(moveRequest('a', 'g', false)).not.toHaveProperty('reason');
  });

  it('watchLine keys on the reason and only lists days for a resend', () => {
    expect(watchLine(summary('resend', [2, 4]))).toEqual({ key: 'watch_resend', days: [2, 4] });
    expect(watchLine(summary('no_plan', [2, 4]))).toEqual({ key: 'watch_no_plan', days: [] });
  });

  it('moveErrorKey maps statuses and messages', () => {
    expect(moveErrorKey(409, { error: 'migration-326' })).toBe('migration');
    expect(moveErrorKey(409, { error: 'Already in this pack' })).toBe('already');
    expect(moveErrorKey(409, { error: 'athlete removed' })).toBe('removed');
    expect(moveErrorKey(404, null)).toBe('notFound');
    expect(moveErrorKey(403, { error: 'viewing as someone' })).toBe('viewingAs');
    expect(moveErrorKey(403, { error: 'staff only' })).toBe('staffOnly');
    expect(moveErrorKey(401, null)).toBe('staffOnly');
    expect(moveErrorKey(400, null)).toBe('invalid');
    expect(moveErrorKey(409, { error: 'something else' })).toBe('failed');
    expect(moveErrorKey(500, null)).toBe('failed');
  });

  it('movableRunners drops removed and nameless rows, filters, and sorts by Hebrew name', () => {
    const roster = [
      { id: '1', name: 'תמר', status: 'active' },
      { id: '2', name: 'אבי', status: 'active' },
      { id: '3', name: 'גיל', status: 'removed' },
      { id: '4', name: '  ', status: 'active' },
      { id: '5', name: null },
      { id: '6', name: 'Dana', status: 'invited' },
    ];
    expect(movableRunners(roster, '').map((r) => r.id).sort()).toEqual(['1', '2', '6']);
    expect(movableRunners(roster.filter((r) => r.id !== '6'), '').map((r) => r.id)).toEqual(['2', '1']);
    expect(movableRunners(roster, ' DAN ').map((r) => r.id)).toEqual(['6']);
    expect(movableRunners(roster, 'zzz')).toEqual([]);
  });
});
