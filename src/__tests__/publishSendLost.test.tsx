// @vitest-environment happy-dom
// What goes to the whole club: a send whose answer was lost was sent again by the second press. Synthetic words; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: undefined, mutate: async () => undefined }) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false }));
vi.mock('@/components/content/use-hub', () => ({ useContentLevels: () => ({ levels: null }) }));
vi.mock('@/components/FeedCard', () => ({ FeedCard: () => <article /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
import PublishPage from '@/app/(app)/dashboard/content/publish/page';
import { NotificationCenter } from '@/components/NotificationCenter';
import { findBroadcast, findCheer, findCircle, findMessage, findSurvey } from '@/lib/publish/find-sent';

const MESSAGE = '/api/admin/publish/message', LIST = '/api/notifications', CLUB = { audience_type: 'all', audience_id: null };
let lists: Record<string, unknown>, posts: string[], lands: boolean, answers: boolean, date: string | null;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const row = (over: object = {}) => ({ title_he: 'מדרגות', body_he: 'Track moved', ...CLUB, schedule_type: 'now', scheduled_at: null, next_run_at: null, status: 'sent', created_at: ago(0), ...over });
beforeEach(() => {
  lists = { [LIST]: { notifications: [] } }; posts = []; lands = true; answers = false; date = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(url);
      if (lands) lists[LIST] = { notifications: [row(url === LIST ? JSON.parse(init.body as string) : {}), ...(lists[LIST] as { notifications?: object[] })?.notifications ?? []] };
      if (!answers) throw new TypeError('offline');
      return Response.json({ sent: 1 });
    }
    const a = lists[url];
    if (a === undefined) throw new TypeError('offline');
    return typeof a === 'number' ? new Response('{}', { status: a }) : Response.json(a, date ? { headers: { date } } : undefined);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (node: React.ReactElement) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (name: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === name).at(-1);
const press = async (name: string) => { await vi.waitFor(() => expect(button(name), name).toBeTruthy()); fireEvent.click(button(name)!); await flush(); };
const text = () => document.body.textContent ?? '';

describe('a club message from the publish page', () => {
  const write = async () => { show(<PublishPage />); fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Track moved' } }); await press(he.publish.cta_message); };
  it('it went out: published, sent once', async () => {
    await write();
    expect(text()).toContain(he.publish.published);
    expect(posts).toEqual([MESSAGE]);
  });
  it('cannot be looked for: not known, and the second press looks first and sends nothing', async () => {
    lands = false; lists = {}; await write();
    expect(text()).toContain(he.publish.noAnswer);
    await press(he.publish.cta_message);
    expect(posts).toEqual([MESSAGE]);
    lists[LIST] = { notifications: [row()] };
    await press(he.publish.cta_message);
    expect(text()).toContain(he.publish.published);
    expect(posts).toEqual([MESSAGE]);
  });
  it('an older one with the same words does not count: the second press sends', async () => {
    lands = false; lists[LIST] = { notifications: [row({ created_at: ago(120_000) })] };
    await write();
    expect(text()).toContain(he.publish.noAnswer);
    answers = true; await press(he.publish.cta_message);
    expect(posts).toEqual([MESSAGE, MESSAGE]);
  });
});

describe('a broadcast from the settings', () => {
  const open = async () => {
    show(<NotificationCenter />); await flush();
    const start = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(he.notificationCenter.sendNotification));
    fireEvent.click(start!); await flush();
    await vi.waitFor(() => expect(document.querySelectorAll('textarea').length).toBeGreaterThan(0));
    fireEvent.change(document.querySelector('input[type="text"], input:not([type])')!, { target: { value: 'Title' } });
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Words' } });
  };
  // The button, then the "are you sure" of the same name.
  const sendIt = async () => { await press(he.notificationCenter.sendNow); await press(he.notificationCenter.sendNow); await flush(); };
  it('not read: not known; then found, and it was sent once', async () => {
    await open();
    delete lists[LIST]; lands = false; await sendIt();
    expect(text()).toContain(he.publish.noAnswer);
    lists[LIST] = { notifications: [row({ title_he: 'Title', body_he: 'Words' })] };
    await sendIt();
    expect(posts).toEqual([LIST]);
    expect(text()).not.toContain(he.publish.noAnswer);
  });
});

describe('was it sent', () => {
  const now = () => Date.now();
  const packs = (...groupIds: string[]) => ({ text: 'Track moved', push: true, scheduleAt: null, audience: { mode: 'groups' as const, groupIds, athleteIds: [] } });
  const pack = (id: string, over = {}) => row({ audience_type: 'group', audience_id: id, ...over });
  it('to packs: only when each of them has it', async () => {
    lists[LIST] = { notifications: [pack('g1')] };
    expect(await findMessage(packs('g1'), now())).toBe(true);
    expect(await findMessage(packs('g1', 'g2'), now())).toBeUndefined();
    expect(await findMessage(packs('g2'), now())).toBeUndefined();
  });
  it('still being sent to one pack: not known', async () => {
    lists[LIST] = { notifications: [pack('g1', { status: 'scheduled' })] };
    await expect(findMessage(packs('g1'), now())).rejects.toThrow();
  });
  it('who may not read the list sees the post of one audience; named people leave none', async () => {
    lists[LIST] = 403;
    lists['/api/admin/content'] = { recent: [{ kind: 'message', text: 'מדרגות', at: ago(0) }] };
    expect(await findMessage(packs('g1'), now())).toBe(true);
    await expect(findMessage(packs('g1', 'g2'), now())).rejects.toThrow();
    await expect(findMessage({ ...packs(), audience: { mode: 'people', groupIds: [], athleteIds: ['a'] } }, now())).rejects.toThrow();
  });
  it('without the push and for a cheer: the post, and posts that were not read are not "none"', async () => {
    lists['/api/admin/content'] = { recent: [{ kind: 'message', text: 'Track moved', at: ago(0) }, { kind: 'cheer', text: 'Well done Runner', at: ago(0) }] };
    expect(await findMessage({ ...packs('g1'), push: false }, now())).toBe(true);
    expect(await findCheer({ text: 'Well done @[Runner](11111111-1111-4111-8111-111111111111)\nmore' }, now())).toBe(true);
    lists['/api/admin/content'] = { recent: [], recentUnread: true };
    await expect(findCheer({ text: 'x' }, now())).rejects.toThrow();
  });
  it('a survey, a circle, a broadcast on its hour', async () => {
    lists['/api/admin/content/surveys'] = { surveys: [{ question: 'Coming?', createdAt: ago(0), options: [{ option: 'yes' }, { option: 'no' }] }] };
    expect(await findSurvey({ question_he: 'Coming? ', options_he: ['yes', 'no'] }, now())).toBe(true);
    expect(await findSurvey({ question_he: 'Coming?', options_he: ['yes', 'maybe'] }, now())).toBeUndefined();
    lists['/api/admin/celebrations'] = { items: [{ source: 'club', title: 'A · b', madeAt: ago(0) }, { source: 'club', title: 'Old', madeAt: ago(60_000) }] };
    expect(await findCircle({ title: 'A', text: 'b' }, now())).toBe(true);
    expect(await findCircle({ title: 'Old', text: '' }, now())).toBeUndefined();
    const hour = '2027-01-01T05:00:00.000Z', b = { title_he: 't', body_he: 'b', ...CLUB, schedule_type: 'once_at', scheduled_at: hour };
    lists[LIST] = { notifications: [row({ ...b, scheduled_at: '2027-01-01T05:00:00+00:00', next_run_at: hour, status: 'scheduled' })] };
    expect(await findBroadcast(b, now())).toBe(true);
    expect(await findBroadcast({ ...b, scheduled_at: '2027-01-02T05:00:00.000Z' }, now())).toBeUndefined();
  });
  it('a phone whose clock is an hour ahead finds it by the server\'s clock', async () => {
    date = new Date(Date.now() - 3_600_000).toUTCString();
    lists[LIST] = { notifications: [pack('g1', { created_at: ago(3_600_000) }), pack('g2', { created_at: ago(3_700_000) })] };
    expect(await findMessage(packs('g1'), now())).toBe(true);
    expect(await findMessage(packs('g2'), now())).toBeUndefined();
  });
});
