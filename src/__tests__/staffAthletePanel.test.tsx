// @vitest-environment happy-dom
/**
 * Task 254 — the athlete page's staff-only part: private coach notes (#302) and pain
 * follow-ups (#283). The headline guarantee: a member can never see them.
 *   1. The panel renders nothing — and requests nothing but /api/auth/me — unless the
 *      viewer's own /api/auth/me says staff, and never on the viewer's own page.
 *   2. Every API behind it refuses a plain member, through the real gates (requireSession
 *      mocked to a member session), before the notes or follow-up tables are read. The
 *      runner themselves may READ the notes about them (owner decision E1, 19.12) and
 *      nothing else: every write, other athletes' notes and the follow-ups stay 403.
 * Plus the staff flows: list, add, edit only your own, status change, the runner filter.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { followupsFor, showStaffPanel, viewerIsStaff, type FollowupItem } from '@/lib/coach/staff-athlete-view';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, keys: [] as Array<string | null> }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => { h.keys.push(k); return { mutate: async () => undefined, ...((k && h.byKey[k]) || {}) }; },
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));

const { StaffAthletePanel } = await import('@/components/staff/StaffAthletePanel');
afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; vi.unstubAllGlobals(); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

const RUNNER = '11111111-1111-4111-8111-111111111111';
const COACH = '22222222-2222-4222-8222-222222222222';
const notesKey = `/api/coach/athlete/${RUNNER}/notes`;
const fu = (id: string, athleteId: string, createdAt: string, followupStatus: FollowupItem['followupStatus'] = 'open'): FollowupItem =>
  ({ id, athleteId, areaLabel: 'ברך', severity: 6, createdAt, followupStatus, followupUpdatedAt: null });

describe('who sees the panel', () => {
  it('strict: unknown / member is not staff; staff roles and the super user are', () => {
    expect(viewerIsStaff(undefined)).toBe(false);
    expect(viewerIsStaff({ role: 'runner', roles: ['runner'] })).toBe(false);
    expect(viewerIsStaff({ role: 'viewer' })).toBe(false);
    for (const r of ['admin', 'coach', 'academy_coach', 'academy_manager']) expect(viewerIsStaff({ role: 'runner', roles: ['runner', r] })).toBe(true);
    expect(viewerIsStaff({ role: 'runner', isSuper: true })).toBe(true);
  });
  it('never on the viewer\'s own page — a coach is not shown notes about themselves', () => {
    expect(showStaffPanel({ role: 'coach' }, RUNNER, RUNNER)).toBe(false);
    expect(showStaffPanel({ role: 'coach' }, COACH, RUNNER)).toBe(true);
  });

  it.each([
    ['still loading', undefined],
    ['a member', { role: 'runner', roles: ['runner'] }],
    ['a signed-out viewer', { role: 'viewer', membership: 'none' }],
  ])('%s: renders nothing and asks for no notes or follow-ups', (_l, me) => {
    if (me) h.byKey['/api/auth/me'] = { data: me };
    // Even if a cache somehow held staff data, a member must not see it.
    h.byKey[notesKey] = { data: { notes: [{ id: 'n1', body: 'SECRET NOTE', createdAt: '2026-11-27T08:00:00Z', editedAt: null, authorName: 'Coach', canEdit: true }] } };
    h.byKey['/api/pain-reports/followups'] = { data: { items: [fu('p1', RUNNER, '2026-11-27T08:00:00Z')] } };
    const { container } = render(<StaffAthletePanel athleteId={RUNNER} viewerId="someone" />);
    expect(container.innerHTML).toBe('');
    expect(h.keys.filter((k) => k && k !== '/api/auth/me')).toEqual([]);
  });

  it('the runner on their own page, even when staff: nothing', () => {
    h.byKey['/api/auth/me'] = { data: { role: 'coach', roles: ['coach'] } };
    const { container } = render(<StaffAthletePanel athleteId={RUNNER} viewerId={RUNNER} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the panel for staff', () => {
  const seed = () => {
    h.byKey['/api/auth/me'] = { data: { role: 'coach', roles: ['coach'] } };
    h.byKey[notesKey] = { data: { notes: [
      { id: 'n1', body: 'Knee was sore after Thursday', createdAt: '2026-11-27T08:00:00Z', editedAt: null, authorName: 'Coach A', canEdit: true },
      { id: 'n2', body: 'Racing Valencia', createdAt: '2026-11-20T08:00:00Z', editedAt: '2026-11-21T08:00:00Z', authorName: 'Coach B', canEdit: false },
    ] } };
    h.byKey['/api/pain-reports/followups'] = { data: { items: [fu('p1', RUNNER, '2026-11-26T08:00:00Z', 'contacted'), fu('p2', 'other', '2026-11-27T08:00:00Z')] } };
  };

  it('lists notes; edit and delete only on your own', () => {
    seed();
    const { container, getByTestId } = render(<StaffAthletePanel athleteId={RUNNER} viewerId={COACH} />);
    expect(getByTestId('staff-athlete-panel').textContent).toContain('לצוות בלבד');
    const [own, other] = [...container.querySelectorAll('li[data-note]')];
    expect(own.textContent).toContain('עריכה');
    expect(other.textContent).not.toContain('עריכה');
    expect(other.textContent).toContain('נערך');
  });

  it('adding a note posts its body to this runner\'s notes', async () => {
    seed();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const { getByLabelText, getAllByRole } = render(<StaffAthletePanel athleteId={RUNNER} viewerId={COACH} />);
    fireEvent.change(getByLabelText('הערה חדשה'), { target: { value: 'Easy week' } });
    fireEvent.click(getAllByRole('button', { name: 'הוספה' })[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual([notesKey, 'POST', { body: 'Easy week' }]);
  });

  it('pain follow-ups: only this runner\'s, and a status tap posts the new status', async () => {
    seed();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { container, getByRole } = render(<StaffAthletePanel athleteId={RUNNER} viewerId={COACH} />);
    expect([...container.querySelectorAll('li[data-report]')].map((li) => li.getAttribute('data-report'))).toEqual(['p1']);
    expect(getByRole('radio', { name: 'דיברנו' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(getByRole('radio', { name: 'סגור' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, JSON.parse(String(init.body))]).toEqual(['/api/pain-reports/p1/followup', { status: 'closed' }]);
  });

  it('before the migrations it says so instead of an empty list', () => {
    h.byKey['/api/auth/me'] = { data: { role: 'admin' } };
    h.byKey[notesKey] = { data: { notes: [], migrationPending: true } };
    h.byKey['/api/pain-reports/followups'] = { data: { items: [], migrationPending: true } };
    const text = render(<StaffAthletePanel athleteId={RUNNER} viewerId={COACH} />).container.textContent ?? '';
    expect(text).toContain('מיגרציה 353');
    expect(text).toContain('מיגרציה 351');
  });

  it('a coach out of scope (403) sees no notes block at all', () => {
    h.byKey['/api/auth/me'] = { data: { role: 'academy_coach' } };
    h.byKey[notesKey] = { error: Object.assign(new Error('403'), { status: 403 }) };
    const text = render(<StaffAthletePanel athleteId={RUNNER} viewerId={COACH} />).container.textContent ?? '';
    expect(text).not.toContain('הערות מאמן');
  });

  it('the client note cap equals the server\'s', async () => {
    const view = await import('@/lib/coach/staff-athlete-view');
    const server = await import('@/lib/coach/notes');
    expect(view.NOTE_MAX).toBe(server.NOTE_MAX);
  });

  it('followupsFor narrows to the runner, newest first', () => {
    expect(followupsFor([fu('a', RUNNER, '2026-11-01T00:00:00Z'), fu('b', 'x', '2026-11-02T00:00:00Z'), fu('c', RUNNER, '2026-11-03T00:00:00Z')], RUNNER).map((r) => r.id)).toEqual(['c', 'a']);
  });
});

// ── The APIs, through the real gates ─────────────────────────────────────────────
const reads: string[] = [];
const dbWrites: string[] = [];
const fakeDb = () => ({
  from: (t: string) => {
    reads.push(t);
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit']) q[m] = () => q;
    for (const m of ['insert', 'update']) q[m] = () => { dbWrites.push(t); return q; };
    const row = t === 'pain_reports' ? { id: 'p1', athlete_id: RUNNER } : t === 'athletes' ? { is_academy: false } : null;
    q.maybeSingle = async () => ({ data: row, error: null });
    q.single = async () => ({ data: row, error: null });
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
    return q;
  },
});
const as = (athleteId: string) => {
  vi.doMock('@/lib/auth-session', () => ({
    requireSession: async () => ({ ok: true, user: { email: 'm@x.test', isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', roles: ['runner'], isCoreRunner: false } }),
    authError: () => new Response('no', { status: 401 }),
  }));
  vi.doMock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
  vi.doMock('@/lib/supabase/server', () => ({ createServerClient: fakeDb }));
};
const req = (url: string, method = 'GET', body?: unknown) => new Request(`http://x${url}`, { method, headers: { authorization: 'Bearer m' }, body: body ? JSON.stringify(body) : undefined });
const P = (id: string) => ({ params: Promise.resolve({ id }) });

describe('members can never read or write them (real gates)', () => {
  afterEach(() => { vi.doUnmock('@/lib/auth-session'); vi.doUnmock('@/lib/maintenance'); vi.doUnmock('@/lib/supabase/server'); reads.length = 0; dbWrites.length = 0; });

  const NP = (id: string) => ({ params: Promise.resolve({ id, noteId: 'n1' }) });
  it('a plain member: every route answers 403, and no notes / follow-up table is touched', async () => {
    vi.resetModules(); as('member-9');
    const notes = await import('@/app/api/coach/athlete/[id]/notes/route');
    const note = await import('@/app/api/coach/athlete/[id]/notes/[noteId]/route');
    const queue = await import('@/app/api/pain-reports/followups/route');
    const one = await import('@/app/api/pain-reports/[id]/followup/route');
    const statuses = [
      (await notes.GET(req(notesKey), P(RUNNER))).status,
      (await note.GET(req(`${notesKey}/n1`), NP(RUNNER))).status,
      (await notes.POST(req(notesKey, 'POST', { body: 'x' }), P(RUNNER))).status,
      (await note.PATCH(req(`${notesKey}/n1`, 'PATCH', { body: 'x' }), NP(RUNNER))).status,
      (await note.DELETE(req(`${notesKey}/n1`, 'DELETE'), NP(RUNNER))).status,
      (await queue.GET(req('/api/pain-reports/followups'))).status,
      (await one.GET(req('/api/pain-reports/p1/followup'), P('p1'))).status,
      (await one.POST(req('/api/pain-reports/p1/followup', 'POST', { note: 'x' }), P('p1'))).status,
    ];
    expect(statuses).toEqual([403, 403, 403, 403, 403, 403, 403, 403]);
    expect(reads.filter((t) => t === 'athlete_coach_notes' || t === 'pain_report_followups')).toEqual([]);
    expect(dbWrites).toEqual([]);
  }, 120_000);   // imports the real route modules; slow on a loaded machine

  it('the runner themselves (E1 19.12): may GET their own notes; writes, another athlete\'s notes and the follow-ups stay 403', async () => {
    vi.resetModules(); as(RUNNER);
    const notes = await import('@/app/api/coach/athlete/[id]/notes/route');
    const note = await import('@/app/api/coach/athlete/[id]/notes/[noteId]/route');
    const queue = await import('@/app/api/pain-reports/followups/route');
    const one = await import('@/app/api/pain-reports/[id]/followup/route');
    const own = await notes.GET(req(notesKey), P(RUNNER));
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ notes: [], readOnly: true });
    const otherKey = '/api/coach/athlete/member-9/notes';
    reads.length = 0;
    const statuses = [
      (await notes.GET(req(otherKey), P('member-9'))).status,
      (await note.GET(req(`${otherKey}/n1`), NP('member-9'))).status,
      (await notes.POST(req(notesKey, 'POST', { body: 'x' }), P(RUNNER))).status,
      (await note.PATCH(req(`${notesKey}/n1`, 'PATCH', { body: 'x' }), NP(RUNNER))).status,
      (await note.DELETE(req(`${notesKey}/n1`, 'DELETE'), NP(RUNNER))).status,
      (await queue.GET(req('/api/pain-reports/followups'))).status,
      (await one.GET(req('/api/pain-reports/p1/followup'), P('p1'))).status,
      (await one.POST(req('/api/pain-reports/p1/followup', 'POST', { note: 'x' }), P('p1'))).status,
    ];
    expect(statuses).toEqual([403, 403, 403, 403, 403, 403, 403, 403]);
    expect(reads.filter((t) => t === 'athlete_coach_notes' || t === 'pain_report_followups')).toEqual([]);
    expect(dbWrites).toEqual([]);
  }, 120_000);
});
