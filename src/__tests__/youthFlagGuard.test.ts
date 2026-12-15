import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: [] as unknown[] | null, throws: false }));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => { if (h.throws) throw new Error('x'); return h.rows; },
}));

describe('youthGuardOn: club scope, default off, fails closed', () => {
  it('no row → the default (off); a club row on → on; missing table / throw → on', async () => {
    const { youthGuardOn } = await import('@/lib/youth/flag-guard');
    h.rows = [];
    expect(await youthGuardOn({} as never, 'youth_no_ai')).toBe(false);
    h.rows = [{ feature: 'youth_no_ai', scope_type: 'club', scope_id: '*', enabled: true }];
    expect(await youthGuardOn({} as never, 'youth_no_ai')).toBe(true);
    h.rows = null;
    expect(await youthGuardOn({} as never, 'youth_no_ai')).toBe(true);
    h.rows = []; h.throws = true;
    expect(await youthGuardOn({} as never, 'youth_no_ai')).toBe(true);
  });
});
