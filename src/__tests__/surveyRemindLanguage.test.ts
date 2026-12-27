import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationLocale } from '@/lib/notifications/locale';

/**
 * A poll's reminder to whoever has not answered: the question is the author's own words, the
 * sentence under it is ours and follows the reader's language. Sent by hand ("remind again")
 * or scheduled with the poll.
 */
type Copy = (locale: NotificationLocale) => { title: string; body: string };
const notify = vi.fn(async (_o: { copy: Copy }) => 2);
vi.mock('@/lib/surveys', async (orig) => ({
  ...(await orig<object>()),
  notifySurveyNonResponders: (o: { copy: Copy }) => notify(o),
}));
vi.mock('@/lib/auth/require-admin', () => ({ requireAdminCaller: async () => ({ denied: null, caller: { email: 'admin@example.test' } }) }));

const survey = { id: 's1', question_he: 'מגיעים?', options_he: ['כן', 'לא'], closes_at: null, created_at: '2026-12-01T10:00:00Z', audience_type: 'all', audience_id: null, created_by: null };
/** What the cron's reads of scheduled_notifications answer (the due rows, then the claimed one). */
let due: Array<Record<string, unknown>> = [];
const inserted: Array<{ table: string; row: unknown }> = [];
const db = {
  from: (table: string) => {
    const q = {
      select: () => q, eq: () => q, not: () => q, lte: () => q, order: () => q, update: () => q,
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === 'scheduled_notifications' ? due : [], error: null }).then(ok),
      maybeSingle: async () => ({ data: survey, error: null }),
      insert: async (row: unknown) => { inserted.push({ table, row }); return { error: null }; },
    };
    return q;
  },
};
vi.mock('@/lib/cron/auth', () => ({ cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, run: unknown) => run }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

import { POST } from '@/app/api/admin/content/surveys/[id]/route';
import { scheduleSurveyReminders } from '@/lib/surveys';
import { GET } from '@/app/api/cron/notifications/route';

beforeEach(() => { inserted.length = 0; due = []; notify.mockClear(); });

describe('a poll reminder speaks the reader\'s language', () => {
  it('"remind again": Hebrew as before, English to an English reader', async () => {
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'remind' }) }), { params: Promise.resolve({ id: 's1' }) });
    expect(await res.json()).toEqual({ ok: true, sent: 2 });
    const { copy } = notify.mock.calls[0][0];
    expect(copy('he')).toEqual({ title: 'מגיעים?', body: 'עוד לא ענית — לחצו לענות' });
    expect(copy('en')).toEqual({ title: 'מגיעים?', body: "You haven't answered yet. Tap to answer" });
    expect(inserted[0]).toMatchObject({ table: 'scheduled_notifications', row: { title_he: 'מגיעים?', body_he: 'עוד לא ענית — לחצו לענות', status: 'silent' } });
  });

  it('a reminder scheduled with the poll, sent by the minute cron', async () => {
    await scheduleSurveyReminders(db as never, survey, [{ key: 'day', at: '2026-12-02T10:00:00Z', skip: false }] as never, null);
    const [row] = inserted[0].row as Array<Record<string, unknown>>;
    due = [{ id: 'n1', ...row }];
    expect((await GET(new Request('http://x'))).status).toBe(200);
    const { copy } = notify.mock.calls[0][0];
    expect(copy('he')).toEqual({ title: 'מגיעים?', body: 'עוד לא ענית — לחצו לענות' });
    expect(copy('en')).toEqual({ title: 'מגיעים?', body: "You haven't answered yet. Tap to answer" });
  });
});
