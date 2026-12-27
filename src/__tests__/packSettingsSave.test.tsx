// @vitest-environment happy-dom
// A pack's name, pace and marathon goal. The website sends only what was changed, so another coach's newer goal stays;
// the server saves nothing when the stored goal and pace were not read (they became '' and 0).
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const G = { id: 'g1', name: 'Pack 1', paceOffsetSeconds: 15, marathonGoal: '3:00:00', level: 'medium', athleteCount: 0, athletes: [] };
let db: ReturnType<typeof createMemoryDb>;
let failRead = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'c', isStaff: true } }) }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string) => ({ data: url === '/api/groups' ? { groups: [G] } : undefined, isLoading: false, mutate: async () => undefined }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div data-testid="sheet">{children}</div> : null),
}));
import GroupsPage from '@/app/(app)/dashboard/groups/page';
import { PUT } from '@/app/api/groups/route';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  failRead = false;
  db = createMemoryDb({ fail: (q) => (failRead && q.op === 'select' ? { message: 'timeout', code: '57014' } : null), schema: { groups: ['id', 'coach_id', 'name', 'pace_profile'] } });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'Pack 1', pace_profile: { offsetSeconds: 15, level: 'medium', marathonGoal: '3:00:00' } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the server', () => {
  const put = (b: object) => PUT(new Request('http://x/api/groups', { method: 'PUT', body: JSON.stringify({ id: 'g1', ...b }) }));
  it.each([[{ marathonGoal: '2:50:00' }], [{ paceOffsetSeconds: 0 }], [{ name: 'New', marathonGoal: '2:50:00' }]])('not read: %j is an error and nothing is written', async (body) => {
    failRead = true;
    expect((await put(body)).status).toBe(500);
    expect(db.log.filter((q) => q.op !== 'select')).toEqual([]);
    expect(db.tables.groups[0]).toMatchObject({ name: 'Pack 1', pace_profile: { offsetSeconds: 15, marathonGoal: '3:00:00' } });
  });
  it('one field sent, the others stay', async () => {
    expect((await put({ marathonGoal: '2:50:00' })).status).toBe(200);
    expect(db.tables.groups[0].pace_profile).toEqual({ offsetSeconds: 15, level: 'medium', marathonGoal: '2:50:00' });
    expect((await put({ name: 'New' })).status).toBe(200);
    expect(db.tables.groups[0]).toMatchObject({ name: 'New', pace_profile: { offsetSeconds: 15, marathonGoal: '2:50:00' } });
  });
});

describe('the website', () => {
  let sent: object[];
  const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  const sheet = () => document.querySelector('[data-testid="sheet"]');
  const submit = async () => { fireEvent.submit(sheet()!.querySelector('form')!); await flush(); };
  beforeEach(async () => {
    sent = [];
    vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return new Response('{}'); });
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><GroupsPage /></NextIntlClientProvider>);
    await flush();
    const edit = Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === he.groups.editGroup);
    fireEvent.click(edit!);
    await flush();
  });
  it('a new name sends the name alone', async () => {
    fireEvent.change(sheet()!.querySelectorAll('input')[0], { target: { value: 'Pack A' } });
    await submit();
    expect(sent).toEqual([{ id: 'g1', name: 'Pack A' }]);
  });
  it('a new goal sends the goal alone; an emptied one is sent as empty', async () => {
    fireEvent.change(sheet()!.querySelectorAll('input')[1], { target: { value: '' } });
    await submit();
    expect(sent).toEqual([{ id: 'g1', marathonGoal: '' }]);
  });
  it('nothing changed: nothing is sent, and it closes', async () => {
    await submit();
    expect(sent).toEqual([]);
    expect(sheet()).toBeNull();
  });
});
