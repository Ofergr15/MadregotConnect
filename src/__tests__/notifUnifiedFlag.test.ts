import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows = vi.hoisted(() => ({ value: [] as unknown[] | null, throws: false, reads: 0 }));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async (feature: string) => {
    rows.reads++;
    if (rows.throws) throw new Error('db down');
    return rows.value === null ? null : (rows.value as Array<{ feature: string }>).filter((r) => r.feature === feature);
  },
}));

import { FEATURES, PUBLIC_FEATURE_KEYS, isAdminOnlyFeature } from '@/lib/features/flags';
import { UNIFIED_SENDERS_FEATURE, resetUnifiedSendersCache, unifiedSendersOn } from '@/lib/notifications/unified-flag';

const club = (enabled: boolean) => ({ feature: 'notif_unified_senders', scope_type: 'club', scope_id: '*', enabled });

describe('notif_unified_senders (d0112)', () => {
  beforeEach(() => { resetUnifiedSendersCache(); rows.value = []; rows.throws = false; rows.reads = 0; });

  it('is a catalog row, default OFF, never readable signed out', () => {
    expect(UNIFIED_SENDERS_FEATURE).toBe('notif_unified_senders');
    expect(FEATURES.notif_unified_senders.defaultEnabled).toBe(false);
    expect(PUBLIC_FEATURE_KEYS).not.toContain('notif_unified_senders');
    expect(typeof isAdminOnlyFeature('notif_unified_senders')).toBe('boolean');
  });

  it('no row → off; a club row decides', async () => {
    expect(await unifiedSendersOn(0)).toBe(false);
    resetUnifiedSendersCache(); rows.value = [club(true)];
    expect(await unifiedSendersOn(0)).toBe(true);
    resetUnifiedSendersCache(); rows.value = [club(false)];
    expect(await unifiedSendersOn(0)).toBe(false);
  });

  it('club scope only: an athlete / squad / role row does not turn it on', async () => {
    rows.value = [
      { feature: 'notif_unified_senders', scope_type: 'athlete', scope_id: 'a1', enabled: true },
      { feature: 'notif_unified_senders', scope_type: 'role', scope_id: 'coach', enabled: true },
    ];
    expect(await unifiedSendersOn(0)).toBe(false);
  });

  it('fails CLOSED: missing table or a throw = off = the old path', async () => {
    rows.value = null;
    expect(await unifiedSendersOn(0)).toBe(false);
    resetUnifiedSendersCache(); rows.throws = true;
    expect(await unifiedSendersOn(0)).toBe(false);
  });

  it('cached for 30s (the scanner and the tick send in loops), then re-read', async () => {
    rows.value = [club(true)];
    await unifiedSendersOn(1_000);
    rows.value = [club(false)];
    expect(await unifiedSendersOn(20_000)).toBe(true);
    expect(rows.reads).toBe(1);
    expect(await unifiedSendersOn(31_001)).toBe(false);
    expect(rows.reads).toBe(2);
  });
});
