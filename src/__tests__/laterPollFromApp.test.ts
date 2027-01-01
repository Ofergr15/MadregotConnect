// A poll from the app that goes up later: what was chosen is kept, goes out with it, and the Saturday screen can't drop it. Synthetic data; nothing is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ sends: 0 }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, canApprove: true, email: 'a@x.test' } }) }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async () => { h.sends++; return { sent: 1 }; } }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), resolveAudience: async () => [] }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {}, whoOf: async () => ({ name: 'Coach' }) }));
const { POST } = await import('@/app/api/week-setup/polls/route');
const { loadPlannedPolls, sendDuePolls } = await import('@/lib/week-setup/planned-polls-server');
const { laterPolls } = await import('@/lib/week-setup/planned-polls');

const ID = '3f2b8c1a-5d4e-4f60-9a7b-0c1d2e3f4a5b';
const POLL = { id: ID, question: 'מי בא?', options: ['כן', 'לא'], closesAt: '2026-12-29T18:00:00.000Z', audienceType: 'academy', sendAt: '2026-12-28T06:00:00.000Z' };
const APP = { ...POLL, push: false, pinned: true, reminders: { picked: ['hour'], custom: [], who: 'answered', text: 'נפגשים ב-6' } };
const ask = async (poll: object) => {
  const r = await POST(new Request('http://x/api/week-setup/polls', { method: 'POST', body: JSON.stringify({ week: '2026-12-27', poll }) }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
const later = async () => laterPolls(await loadPlannedPolls(db.client as never));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-26T18:00:00Z'), toFake: ['Date'] });
  h.sends = 0;
  db = createMemoryDb({
    schema: {
      surveys: ['id', 'question_he', 'question_en', 'options_he', 'options_en', 'audience_type', 'audience_id', 'created_by', 'closes_at', 'multi_answer', 'anonymous'],
      scheduled_notifications: ['id', 'kind', 'survey_id', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'scheduled_at', 'next_run_at', 'status', 'last_sent_at', 'sent_count', 'created_by', 'updated_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'group_id', 'visibility', 'occurred_at', 'pinned_until', 'deleted_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'name', 'coach_id', 'status', 'role', 'group_id', 'is_academy'],
    },
    unique: { surveys: [['id']], app_settings: [['key']] },
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('a poll that goes up later', () => {
  it('waits with everything chosen, and nobody\'s address is in the list', async () => {
    expect(await ask(APP)).toEqual({ status: 200, body: { ok: true, id: ID } });
    expect(await later()).toEqual([{ week: '2026-12-27', ...APP, multi: false, anonymous: false, audienceId: null }]);
    expect([h.sends, db.tables.surveys.length]).toEqual([0, 0]);
  });
  it('goes up in its time: no push, first on the feed until it closes, and its notification waits for whoever answered', async () => {
    await ask(APP);
    vi.setSystemTime(new Date('2026-12-28T06:00:00Z'));
    expect(await sendDuePolls(db.client as never, new Date())).toBe(1);
    expect(h.sends).toBe(0);
    expect(db.tables.surveys).toMatchObject([{ id: ID, audience_type: 'academy', closes_at: POLL.closesAt }]);
    expect(db.tables.feed_items).toMatchObject([{ payload: { surveyId: ID }, pinned_until: POLL.closesAt }]);
    expect(db.tables.scheduled_notifications.filter((r) => r.status === 'scheduled')).toMatchObject([{ kind: 'survey_reminder_answered', body_he: 'נפגשים ב-6', next_run_at: '2026-12-29T17:00:00.000Z' }]);
    expect(await later()).toEqual([]);
  });
  it('changed on the Saturday screen, which doesn\'t know these fields: they stay', async () => {
    await ask(APP);
    await ask({ ...POLL, question: 'מי מגיע?' });
    expect(await later()).toMatchObject([{ question: 'מי מגיע?', push: false, pinned: true, reminders: APP.reminders }]);
  });
  it('for whoever answered with no words: refused, and nothing is kept', async () => {
    expect(await ask({ ...APP, reminders: { picked: ['hour'], who: 'answered' } })).toMatchObject({ status: 400, body: { code: 'reminder_text_required' } });
    expect(await later()).toEqual([]);
  });
  it('a poll from before: with its push, not pinned, no additional notification', async () => {
    await ask(POLL);
    expect(await later()).toMatchObject([{ push: true, pinned: false, reminders: null }]);
  });
});
