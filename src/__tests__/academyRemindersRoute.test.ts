import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/academy/reminders (Q-167 B4) — manager only, flag-gated, one reminder per
 * (kind, coach, plan week), never to a coach with nothing broken. The hub reader and the sender
 * are mocked; synthetic ids only.
 */

const MANAGER = 'aaaaaaaa-0000-4000-8000-000000000001';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const C2 = 'cccccccc-0000-4000-8000-000000000002';
const C3 = 'cccccccc-0000-4000-8000-000000000003';

const managerDenied = { current: false as false | 401 | 403 };
const flagOn = { current: true };
const readHub = vi.fn();
const sendNotification = vi.fn();

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireAcademyManager: async () => (managerDenied.current
    ? { denied: new Response('{}', { status: managerDenied.current }), caller: null }
    : { denied: null, caller: { athleteId: MANAGER } }),
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (key: string) => key === 'native_academy_hub' && flagOn.current,
}));
vi.mock('@/lib/academy/hub-server', () => ({ readHub: (...a: unknown[]) => readHub(...a) }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: (...a: unknown[]) => sendNotification(...a) }));

const { POST } = await import('@/app/api/academy/reminders/route');

const post = (body: unknown) => new Request('http://x/api/academy/reminders', {
  method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const row = (athleteId: string, coachIds: string[], p: Partial<{ plan: 'ready' | 'open' | 'late'; replyLate: boolean; contactLate: boolean }> = {}) =>
  ({ athleteId, coachIds, plan: p.plan ?? 'ready', replyLate: p.replyLate ?? false, contactLate: p.contactLate ?? false });

beforeEach(() => {
  managerDenied.current = false;
  flagOn.current = true;
  readHub.mockReset();
  sendNotification.mockReset();
  sendNotification.mockResolvedValue({ mode: 'members', recipients: 1, sent: 1, deduped: 0, notRouted: 0, dedupUnrecorded: false });
  readHub.mockResolvedValue({
    weekStart: '2026-12-13',
    trainees: [
      row('t1', [C1], { plan: 'late' }),
      row('t2', [C1, C2], { plan: 'open', replyLate: true }),
      row('t3', [C3], { contactLate: true }),
    ],
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/academy/reminders — gate', () => {
  it('passes the manager gate\'s 401 / 403 through and reads nothing', async () => {
    for (const s of [401, 403] as const) {
      managerDenied.current = s;
      expect((await POST(post({ kind: 'plan' }))).status).toBe(s);
    }
    expect(readHub).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('is 404 with native_academy_hub off, before reading or sending', async () => {
    flagOn.current = false;
    expect((await POST(post({ kind: 'plan' }))).status).toBe(404);
    expect(readHub).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('rejects a bad kind or a bad coachIds with 400', async () => {
    for (const b of [{}, { kind: 'pain' }, { kind: 'plan', coachIds: 'x' }, { kind: 'plan', coachIds: [1] }, { kind: 'plan', coachIds: [''] }, 'not json']) {
      expect((await POST(post(b))).status).toBe(400);
    }
    expect((await POST(post({ kind: 'plan', coachIds: Array.from({ length: 201 }, (_, i) => `c${i}`) }))).status).toBe(400);
    expect(sendNotification).not.toHaveBeenCalled();
  });
});

describe('POST /api/academy/reminders — who and what', () => {
  it('reads the whole academy (scope null) and reminds every coach with a broken promise of that kind', async () => {
    const body = await (await POST(post({ kind: 'plan' }))).json();
    expect(readHub).toHaveBeenCalledWith(expect.objectContaining({ scope: null, callerId: MANAGER }));
    expect(body).toEqual({ sent: 2, coachIds: [C1, C2], deduped: 0 });
    expect(sendNotification.mock.calls.map((c) => c[1])).toEqual([[C1], [C2]]);
  });

  it('keys each send on (kind, plan week) with a 7-day window, so a second press that week is deduplicated', async () => {
    // 'contact': only t3 (coach C3) is late, so exactly one send. ('reply' is t2, shared by C1 and
    // C2, and a shared trainee counts for each coach, so it sends twice by design.)
    await POST(post({ kind: 'contact' }));
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [kind, to, payload] = sendNotification.mock.calls[0];
    expect(kind).toBe('academy_service_reminder');
    expect(to).toEqual([C3]);
    expect(payload).toMatchObject({ objectId: 'contact:2026-12-13', dedupWindowMs: 7 * 24 * 60 * 60 * 1000, actorAthleteId: MANAGER });
  });

  it('reports a deduplicated coach as not sent', async () => {
    sendNotification.mockResolvedValue({ mode: 'members', recipients: 0, sent: 0, deduped: 1, notRouted: 0, dedupUnrecorded: false });
    expect(await (await POST(post({ kind: 'contact' }))).json()).toEqual({ sent: 0, coachIds: [], deduped: 1 });
  });

  it('coachIds narrows the list and never adds a coach who owes nothing of that kind', async () => {
    const body = await (await POST(post({ kind: 'plan', coachIds: [C2, C3] }))).json();
    expect(body.coachIds).toEqual([C2]);
    expect(sendNotification.mock.calls.map((c) => c[1])).toEqual([[C2]]);
  });

  it('the copy counts that coach\'s own trainees, in both languages', async () => {
    await POST(post({ kind: 'plan' }));
    const copyC1 = sendNotification.mock.calls[0][2].copy;
    expect(copyC1('he').body).toContain('2');
    expect(copyC1('en').body).toContain('2 of your trainees');
    const copyC2 = sendNotification.mock.calls[1][2].copy;
    expect(copyC2('en').body).toContain('1 of your trainees');
  });

  it('answers 500 when the hub read fails', async () => {
    readHub.mockRejectedValue(new Error('boom'));
    expect((await POST(post({ kind: 'plan' }))).status).toBe(500);
  });
});
