import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: [] as unknown[] | null, throws: false, failed: false }));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => { if (h.throws) throw new Error('x'); return h.rows; },
  readEnablementRows: async () => { if (h.throws) throw new Error('x'); return { rows: h.rows, failed: h.failed }; },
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

describe('youthNoAi: a switch that was not read is said, not taken for off', () => {
  const row = (enabled: boolean, scope_type = 'club', scope_id = '*') => ({ feature: 'youth_no_ai', scope_type, scope_id, enabled });
  it.each([
    ['no row', [], false, false, 'off'], ['a club row on', [row(true)], false, false, 'on'], ['a club row off', [row(false)], false, false, 'off'],
    ['a row for one person only', [row(true, 'athlete', 'a1')], false, false, 'off'], ['no table yet', null, false, false, 'on'],
    ['an error or a time limit', [], true, false, 'unread'], ['a throw', [], false, true, 'unread'],
  ] as const)('%s', async (_n, rows, failed, throws, want) => {
    const { youthNoAi } = await import('@/lib/youth/flag-guard');
    Object.assign(h, { rows, failed, throws });
    expect(await youthNoAi({} as never)).toBe(want);
  });
});
