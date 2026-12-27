// R41-02: "remind everybody" said "5 reminders sent" also for whoever has no phone registered for notifications.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { academyMoveInNudgeCopy } from '@/lib/notifications/copy';
import { remindMissed } from '@/lib/academy/migration';

const h = vi.hoisted(() => ({ rows: [] as unknown[], notify: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/academy/pairing-server', () => ({ requireAcademyManager: async () => ({ denied: null, caller: { athleteId: 'mgr' } }) }));
vi.mock('@/lib/academy/migration-server', () => ({ loadMigrationBoard: async () => h.rows }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: unknown) => h.notify(o) }));

import { POST } from '@/app/api/academy/migration/remind/route';

const row = (athleteId: string, o: object = {}) => ({ athleteId, name: athleteId, step: 'watch', owner: 'trainee', stuck: true, ...o });
const post = async (body: object = {}) => (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).json();
const reach: Record<string, () => Promise<unknown>> = {
  phone: async () => ({ subscriptions: 2, delivered: 1 }),
  noPhone: async () => ({ subscriptions: 0, delivered: 0 }),
  muted: async () => ({ subscriptions: 1, delivered: 0 }),
  unknown: async () => ({ subscriptions: 1, delivered: null }),
  failed: async () => { throw new Error('x'); },
};

beforeEach(() => { h.notify.mockReset().mockImplementation((o: { athleteId: string }) => reach[o.athleteId]()); });

describe('POST /api/academy/migration/remind', () => {
  it('counts and lists only whoever a notification reached, and still writes to everybody', async () => {
    h.rows = Object.keys(reach).map((id) => row(id));
    expect(await post()).toEqual({ reminded: 1, athleteIds: ['phone'] });
    expect(h.notify).toHaveBeenCalledTimes(5);
  });

  it('nobody reached is 0 and an empty list, not an error', async () => {
    h.rows = [row('noPhone')];
    expect(await post({ athleteIds: ['noPhone'] })).toEqual({ reminded: 0, athleteIds: [] });
  });

  it('a step that is the coach\'s is still not reminded', async () => {
    h.rows = [row('phone', { step: 'test', owner: 'coach' })];
    expect(await post()).toEqual({ reminded: 0, athleteIds: [] });
    expect(h.notify).not.toHaveBeenCalled();
  });
});

it('the watch reminder promises neither how long it takes nor that Garmin lets them in', () => {
  const [he, en] = (['he', 'en'] as const).map((l) => Object.values(academyMoveInNudgeCopy(l, { step: 'watch' })).join(' '));
  expect(he).toContain('בהגדרות רואים מה אפשר לחבר'); // no screen name: it differs between app versions
  expect(he).not.toMatch(/דקה|לחיצה/);
  expect(en).not.toMatch(/minute|One step left/i);
});

it('the page names whoever was not reached; an answer without the list names nobody', () => {
  const asked = [row('phone'), row('noPhone')];
  expect(remindMissed(asked, ['phone']).map((r) => r.name)).toEqual(['noPhone']);
  expect(remindMissed(asked, undefined)).toEqual([]);
});
