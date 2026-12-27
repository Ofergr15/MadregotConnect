// @vitest-environment happy-dom
// The practice videos could not be read. The server says so instead of answering the six built-in ones, and the website
// offers no editing before the club's list arrived: a save from the built-in ones replaces that list.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let failRead = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireMember: async () => null }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
import PracticePage from '@/app/(app)/dashboard/practice/page';
import { GET, PUT } from '@/app/api/practice-videos/route';

const OURS = [{ id: 'v1', title: 'Hill drills', description: '', driveId: 'PLACEHOLDER', duration: '5 min', category: 'Power' }];
const stored = () => db.tables.app_settings.find((r) => r.key === 'practice_videos')?.value;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  failRead = false;
  db = createMemoryDb({ fail: (q) => (failRead && q.op === 'select' ? { message: 'timeout', code: '57014' } : null), schema: { app_settings: ['key', 'value', 'updated_at'] } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('the server', () => {
  const get = () => GET(new Request('http://x/api/practice-videos'));
  const put = (b: object) => PUT(new Request('http://x/api/practice-videos', { method: 'PUT', body: JSON.stringify(b) }));
  it('not read is an error, without a list', async () => {
    failRead = true;
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty('videos');
  });
  it('nobody saved a list yet: the built-in six, as before; a saved one is answered as it is', async () => {
    expect((await (await get()).json()).videos).toHaveLength(6);
    expect((await put({ videos: OURS })).status).toBe(200);
    expect((await (await get()).json()).videos).toEqual(OURS);
  });
  it('a save without a list does not put the built-in six in its place', async () => {
    await put({ videos: OURS });
    expect((await put({})).status).toBe(400);
    expect(JSON.parse(String(stored()))).toEqual(OURS);
  });
});

describe('the website', () => {
  let answers: Array<(r: Response) => void>;
  const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  const open = async () => {
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><PracticePage /></NextIntlClientProvider>);
    await flush();
  };
  const answer = async (body: object, status = 200) => { answers.shift()!(new Response(JSON.stringify(body), { status })); await flush(); };
  beforeEach(() => {
    answers = []; localStorage.setItem('coach_email', 'coach@example.test');
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { answers.push(resolve); }));
  });

  it('no editing until the list arrived, and then on that list', async () => {
    await open();
    expect(button(he.practice.editVideos)).toBeUndefined();
    await answer({ videos: OURS });
    fireEvent.click(button(he.practice.editVideos)!);
    await flush();
    expect(Array.from(document.querySelectorAll('input')).map((i) => i.value)).toContain('Hill drills');
    expect(document.querySelectorAll('textarea')).toHaveLength(1);
  });
  it('not read: no editing, a reason and another try', async () => {
    await open();
    await answer({ error: 'x' }, 503);
    expect(button(he.practice.editVideos)).toBeUndefined();
    fireEvent.click(button(he.loadError.retry)!);
    await flush();
    await answer({ videos: OURS });
    expect(button(he.practice.editVideos)).toBeDefined();
    expect(button(he.loadError.retry)).toBeUndefined();
  });
});
