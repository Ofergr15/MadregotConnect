// "Not this week" on a repeating notification is said to be saved only when the server says it skipped. Nothing is sent.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
import { skipNotificationWeek } from '@/lib/week-setup/skip-notification';

const answers = (status: number, body: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
afterEach(() => { vi.unstubAllGlobals(); });

describe('skipNotificationWeek', () => {
  it.each([
    ['skipped', 200, '{"skipped":true}', true],
    ['an older server: 200, and nothing was skipped', 200, '{"notification":{"id":"n1"}}', false],
    ['skipped: false', 200, '{"skipped":false}', false],
    ['200 with no body', 200, '', false],
    ['an earlier send is waiting', 409, '{"error":"x","code":"earlier-send-waiting"}', false],
    ['the server failed', 500, '{"error":"x"}', false],
  ])('%s', async (_name, status, body, saved) => {
    answers(status, body);
    expect(await skipNotificationWeek('n1', '2026-12-20')).toBe(saved);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({ id: 'n1', skip_week: '2026-12-20' });
  });
  it('nothing came back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await skipNotificationWeek('n1', '2026-12-20')).toBe(false);
  });
  it('the week screen uses it, through `run`, which says "not saved" and loads the week again', () => {
    const src = readFileSync('src/components/week-setup/WeekSetup.tsx', 'utf8');
    expect(src).toContain('act(() => skipNotificationWeek(r.id, week))');
    expect(src).toContain('useSend(open, run, onClose)');
    expect(readFileSync('src/components/week-setup/editors.tsx', 'utf8')).toContain('if (await run(Promise.resolve(out))) onClose();');
    expect(src).not.toContain('skip_week');
    expect(src.slice(src.indexOf('const run = async'), src.indexOf('if (error) return'))).toMatch(/t\('failed'\)[\s\S]*await mutate\(\)/);
  });
});
