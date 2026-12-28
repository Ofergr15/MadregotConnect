// @vitest-environment happy-dom
// "Returned to you" on the website: what was refused is listed with its reason, opens filled in, and leaves the list once it was sent.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { localField, returnedStart, returnedText, type Returned } from '@/lib/publish/returned';

const h = vi.hoisted(() => ({ on: true, returned: [] as unknown[], asked: [] as Array<string | null>, sent: [] as Array<{ url: string; body: Record<string, unknown> }>, status: {} as Record<string, number>, tracks: false, counts: undefined as unknown }));
const MINE = '/api/admin/content/drafts/mine';
vi.mock('@/lib/api', async (orig) => {
  const { useMemo } = await import('react');
  return {
    ...(await orig<object>()), apiHeaders: async () => ({}),
    useApi: (key: string | null) => { h.asked.push(key); return { data: useMemo(() => (key === '/api/admin/content/drafts/mine' ? { returned: h.returned } : key === '/api/academy/track-audience' ? h.counts : undefined), [key, h.counts]), mutate: async () => undefined }; },
  };
});
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => (k === 'native_draft_returned' && h.on) || (k === 'academy_track_audience' && h.tracks) }));
vi.mock('@/components/content/use-hub', () => ({ useContentLevels: () => ({ levels: { messages: 2, cheers: 2, surveys: 2, circle: 1 } }) }));
// The sheet itself is animated in a portal; here it is plain.
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  ConfirmSheet: ({ open, title, description, confirmLabel, onConfirm, children }: { open: boolean; title: string; description?: string; confirmLabel: string; onConfirm: () => void; children?: React.ReactNode }) => (open
    ? <div role="alertdialog"><h2>{title}</h2><p>{description}</p>{children}<button onClick={onConfirm}>{confirmLabel}</button></div> : null),
}));
vi.mock('@/components/FeedCard', () => ({ FeedCard: () => <article /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
import { DraftsReturned } from '@/components/content/DraftsReturned';
import PublishPage from '@/app/(app)/dashboard/content/publish/page';

const t = he.draftsReturned;
const row = (path: Returned['path'], body: object, more: object = {}): Returned => ({ id: 'r1', kind: 'x', path, body, title: '', at: '2026-12-20T08:00:00Z', returnedAt: '2026-12-21T08:00:00Z', reason: 'ארוך מדי', ...more });
const MESSAGE = row('/api/admin/publish/message', { text: 'מחר בשש', audience: { mode: 'groups', groupIds: ['g1'], athleteIds: [] }, push: false });
const show = (ui: React.ReactElement) => act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); });
const tap = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
const openWith = (d: Returned) => { h.returned = [d]; window.history.replaceState(null, '', '/dashboard/content/publish?returned=r1'); return show(<PublishPage />); };

beforeEach(() => {
  h.on = true; h.tracks = false; h.counts = undefined; h.returned = []; h.asked = []; h.sent = []; h.status = {};
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => { h.sent.push({ url, body: JSON.parse(init?.body ?? '{}') }); return Response.json({ draft: true }, { status: h.status[url] ?? 200 }); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('the list', () => {
  it('off: nothing is drawn and nothing is asked', async () => {
    h.on = false; h.returned = [MESSAGE];
    await show(<DraftsReturned />);
    expect(document.querySelector('section')).toBeNull();
    expect(h.asked).not.toContain(MINE);
  });

  it('the words, the reason, a way to correct it, and removing asks first', async () => {
    h.returned = [MESSAGE, row('/api/admin/club-stories', { title: 'כותרת', text: 'טקסט' }, { id: 'r2', reason: null })];
    await show(<DraftsReturned />);
    expect(screen.getByText('מחר בשש')).toBeTruthy();
    expect(screen.getByText('הסיבה: ארוך מדי')).toBeTruthy();
    expect(screen.getByText(t.noReason)).toBeTruthy();
    // The second kind is view only for this account.
    expect(screen.getAllByText(t.edit).map((a) => a.getAttribute('href'))).toEqual(['/dashboard/content/publish?returned=r1']);
    await tap(screen.getAllByText(t.remove)[0]);
    expect(h.sent).toEqual([]);
    expect(screen.getByText(t.removeAsk)).toBeTruthy();
    await tap(screen.getAllByText(t.remove).at(-1)!);
    expect(h.sent).toEqual([{ url: MINE, body: { id: 'r1', action: 'clear' } }]);
  });
});

describe('correcting it', () => {
  it('a message opens as it was; it leaves the list only after it was sent', async () => {
    await openWith(MESSAGE);
    const box = screen.getByDisplayValue('מחר בשש');
    expect(h.sent).toEqual([]);
    fireEvent.change(box, { target: { value: 'מחר בשבע' } });
    await tap(screen.getByText('לשלוח לאישור'));
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[0]).toMatchObject({ url: '/api/admin/publish/message', body: { text: 'מחר בשבע', push: false, audience: { mode: 'groups', groupIds: ['g1'] } } });
    expect(h.sent[1]).toEqual({ url: MINE, body: { id: 'r1', action: 'clear' } });
  });

  it('a send that failed: it stays on the list', async () => {
    h.status['/api/admin/publish/message'] = 500;
    await openWith(MESSAGE);
    await tap(screen.getByText('לשלוח לאישור'));
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(h.sent.map((x) => x.url)).toEqual(['/api/admin/publish/message']);
  });

  it('a cheer and a survey keep their own words', async () => {
    await openWith(row('/api/admin/cheers', { athleteId: 'a1', reason: 'record', text: 'כל הכבוד @[Runner One](a1)', push: false, days: 3 }));
    await tap(screen.getByText('לשלוח לאישור'));
    await vi.waitFor(() => expect(h.sent.length).toBeGreaterThan(0));
    expect(h.sent[0].body).toEqual({ athleteId: 'a1', reason: 'record', text: 'כל הכבוד @[Runner One](a1)', push: false, days: 3 });
    cleanup(); h.sent = [];
    await openWith(row('/api/admin/surveys', { question_he: 'מתי?', options_he: ['א', 'ב', 'ג'], closesAt: null, audience_type: 'academy', push: true, multi: true, anonymous: true, reminders: { picked: ['day'], custom: [] } }));
    await tap(screen.getByText('לשלוח לאישור'));
    await vi.waitFor(() => expect(h.sent.length).toBeGreaterThan(0));
    expect(h.sent[0].body).toMatchObject({ question_he: 'מתי?', options_he: ['א', 'ב', 'ג'], closesAt: null, audience_type: 'academy', multi: true, anonymous: true, reminders: { picked: ['day'] } });
  });

  // Who it was for is not known, or can't be chosen here: nobody is chosen, and it is not sent until somebody is.
  const POLL = { question_he: 'מתי?', options_he: ['א', 'ב'], closesAt: null, push: true };
  const sendIt = () => tap(screen.getByText('לשלוח לאישור'));
  const COUNTS = { teams: 4, online: 2, unmarked: 1 };
  it.each([
    ['a survey with an unknown audience', row('/api/admin/surveys', { ...POLL, audience_type: 'someday' })],
    ['a survey with none', row('/api/admin/surveys', POLL)],
    ['a message with an unknown audience', row('/api/admin/publish/message', { text: 'x', audience: { mode: 'someday', groupIds: ['g1'] } })],
    ['a message with none', row('/api/admin/publish/message', { text: 'x' })],
    ['a survey to a track, tracks off', row('/api/admin/surveys', { ...POLL, audience_type: 'academy_online' })],
  ])('%s: nobody is chosen; everybody only when picked', async (_n, d) => {
    h.counts = COUNTS;
    await openWith(d);
    await sendIt();
    expect(h.sent).toEqual([]);
    await tap(screen.getByText(he.publish.audAll));
    await sendIt();
    await vi.waitFor(() => expect(h.sent.length).toBeGreaterThan(0));
    expect(h.sent[0].body).toMatchObject(d.path === '/api/admin/surveys' ? { audience_type: 'all' } : { audience: { mode: 'all' } });
  });
  it('a survey to a track whose numbers did not load, or that this account may not use: nobody is chosen', async () => {
    h.tracks = true;
    await openWith(row('/api/admin/surveys', { ...POLL, audience_type: 'academy_teams' }));
    expect(h.asked).toContain('/api/academy/track-audience');
    await sendIt();
    expect(h.sent).toEqual([]);
  });
  it.each(['academy_teams', 'academy_online'])('%s with its numbers: that track is chosen, and goes again as it was', async (audience_type) => {
    h.tracks = true; h.counts = COUNTS;
    await openWith(row('/api/admin/surveys', { ...POLL, audience_type }));
    await sendIt();
    await vi.waitFor(() => expect(h.sent.length).toBeGreaterThan(0));
    expect(h.sent[0].body).toMatchObject({ audience_type, feed: false });
  });

  it('one that is not there any more says so', async () => {
    h.returned = [];
    window.history.replaceState(null, '', '/dashboard/content/publish?returned=r1');
    await show(<PublishPage />);
    expect(screen.getByText(t.gone)).toBeTruthy();
  });
});

describe('the kept request as the page reads it', () => {
  const now = Date.parse('2026-12-26T10:00:00Z');
  it('an hour that passed is an hour from now, and never "now"', () => {
    const at = (scheduleAt: string | null) => { const s = returnedStart(row('/api/admin/publish/message', { text: 'x', scheduleAt }), now); return s.kind === 'message' ? s.at : ''; };
    expect(at('2026-12-20T10:00:00Z')).toBe(localField(now + 3_600_000));
    expect(at('2026-12-28T10:00:00Z')).toBe(localField(Date.parse('2026-12-28T10:00:00Z')));
    expect(at(null)).toBeNull();
  });
  it('a close that passed is to be picked again, and past reminders are left out', () => {
    const s = returnedStart(row('/api/admin/surveys', { question_he: 'q', options_he: ['a'], closesAt: '2026-12-22T10:00:00Z', reminders: { picked: [], custom: ['2026-12-21T10:00:00Z', '2026-12-27T10:00:00Z'] } }), now);
    expect(s).toMatchObject({ kind: 'survey', closesAt: 'past', options: ['a', ''], reminders: { picked: [], custom: ['2026-12-27T12:00'] } });
  });
  it('a circle of one line has no title of its own', () => {
    expect(returnedText(row('/api/admin/club-stories', { title: 'מדרגות', text: 'שורה' }))).toBe('שורה');
    expect(returnedText(row('/api/admin/club-stories', { title: 'א', text: 'ב' }))).toBe('א\nב');
  });
});
