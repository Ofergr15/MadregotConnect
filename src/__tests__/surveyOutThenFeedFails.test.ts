// A survey that went out is a success also when its feed card or the pin fails: "failed" would have it sent to everybody twice.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const SCHEMA = { feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'pinned_until'] };
let refuse: (q: { table: string; op: string }) => boolean = () => false;
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/access/publish-gate', () => ({ publishGate: async () => ({ denied: null, user: { email: 'a@x.test', athleteId: 'me', name: 'Admin' } }) }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => true }));
const out = vi.hoisted(() => vi.fn(async () => ({ survey: { id: 's1' }, sent: 3 })));
vi.mock('@/lib/surveys', async (orig) => ({ ...(await orig<object>()), createAndSendSurvey: out, scheduleSurveyReminders: async () => 0, dayBeforePushSoon: async () => null }));

const { POST } = await import('@/app/api/admin/surveys/route');
const { CLUB_WIDE_NOTICE, SURVEY_OUT } = await import('@/lib/publish/reach');
const send = async (extra: Record<string, unknown> = {}) => {
  const r = await POST(new Request('https://x.test/api/admin/surveys', { method: 'POST', body: JSON.stringify({ question_he: 'שאלה', options_he: ['א', 'ב'], feed: true, pin: 'day', ...extra }) }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA, fail: (q) => (refuse(q) ? { message: 'refused' } : null) });
  refuse = () => false;
  out.mockClear();
});

describe('a survey with a card on the feed', () => {
  it('all well: pinned, and nothing to say', async () => {
    const r = await send();
    expect(r).toMatchObject({ status: 200, body: { sent: 3, visibleTo: 'club' } });
    expect(r.body).not.toHaveProperty('pinned');
    expect(r.body).not.toHaveProperty('notice');
    expect(mem.tables.feed_items.map((p) => !!p.pinned_until)).toEqual([true]);
  });
  it('the pin is refused: a success that says it, and not to send again', async () => {
    refuse = (q) => q.op === 'update';
    expect(await send()).toMatchObject({ status: 200, body: { survey: { id: 's1' }, sent: 3, pinned: false, notice: SURVEY_OUT.notPinned } });
    expect(mem.tables.feed_items).toHaveLength(1);
    expect(out).toHaveBeenCalledTimes(1);
  });
  it('for one pack: both notices are kept', async () => {
    refuse = (q) => q.op === 'update';
    expect((await send({ audience_type: 'group', audience_id: 'g1' })).body.notice).toBe(`${CLUB_WIDE_NOTICE} ${SURVEY_OUT.notPinned}`);
  });
  it('the card is refused: also a success, and nobody is told there is a post', async () => {
    refuse = (q) => q.op === 'insert';
    expect(await send()).toMatchObject({ status: 200, body: { feedItemId: null, visibleTo: 'none', pinned: false, notice: SURVEY_OUT.noCard } });
    expect((await send({ pin: undefined })).body).not.toHaveProperty('pinned');
  });
  it('nothing went out: still a failure', async () => {
    out.mockRejectedValueOnce(new Error('down'));
    expect((await send()).status).toBe(500);
  });
});
