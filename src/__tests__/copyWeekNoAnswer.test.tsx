// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** R126-04: copying a week says which week it goes over; no answer and "changed meanwhile" are not called a failure. */

const api = vi.hoisted(() => ({ data: undefined as unknown, mutate: vi.fn(async () => {}) }));
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: api.data, mutate: api.mutate }) }));
vi.mock('@/components/tour/Hotspot', () => ({ Hotspot: ({ children }: { children: ReactNode }) => <>{children}</> }));
const { CopyWeekFlow } = await import('@/components/academy/tools/CopyWeekFlow');
const { GroupWeek } = await import('@/components/academy/book/WeekBoard');
const wrap = (node: ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
const press = (label: string) => act(async () => { fireEvent.click(button(label)!); });
let answer: () => Promise<Response>;
let sent: Array<Record<string, unknown>> = [];
const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const DOUBT: Array<[string, () => Promise<Response>]> = [
  ['the network dropped', async () => { throw new TypeError('x'); }],
  ['a gateway gave up', async () => new Response('<html>', { status: 504 })],
  ['the answer was cut', async () => new Response('', { status: 200 })],
];
beforeEach(() => {
  sent = [];
  api.mutate.mockClear();
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return answer(); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('to trainees', () => {
  const NEXT = '2026-12-20';
  const who = (id: string, name: string, v: string) => ({ id, name, thresholdSec: 250, adjust: {}, existing: {}, weekVersions: { [NEXT]: v }, hasGarmin: true });
  const payload = (v: string) => ({
    source: { id: 'a1', name: 'Dana', weekStart: '2026-12-13', thresholdSec: 240, workouts: [{ dayOfWeek: 1, name: 'Easy', steps: [], workoutType: 'easy' }] },
    candidates: [who('a1', 'Dana', v), who('a2', 'Noa', v)], weeks: [NEXT], today: '2026-12-14', keepsPassedDays: true,
  });
  const plain = (s: string) => s.replace(/<[^>]+>/g, '').split('{')[0].trim();
  const onDone = vi.fn();
  const view = () => wrap(<CopyWeekFlow athleteId="a1" weekStart="2026-12-13" only={['a1', 'a2']} onClose={() => {}} onDone={onDone} />);
  const go = async () => {
    onDone.mockClear();
    api.data = payload('v1');
    const r = render(view());
    await press(plain(he.academyTools.copy.continue));
    api.data = payload('v2'); // read again behind the review
    r.rerender(view());
    return r;
  };
  const submit = () => press(plain(he.academyTools.copy.go));

  it('sends the weeks as they were on the first step, not as read behind the review', async () => {
    answer = json(200, { results: [{ athleteId: 'a1', status: 'sent' }, { athleteId: 'a2', status: 'sent' }] });
    await go(); await submit();
    expect(sent[0].weekVersions).toEqual({ a1: { [NEXT]: 'v1' }, a2: { [NEXT]: 'v1' } });
  });

  it.each(DOUBT)('%s: not known, never "failed", and the board is read again', async (_n, a) => {
    answer = a;
    await go(); await submit();
    const said = document.querySelector('[role="status"]')!.textContent;
    expect(said?.trim()).toBe(he.workoutBook.error.noAnswer);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('one week changed meanwhile: named, not counted as failed, and read again for that trainee alone', async () => {
    answer = json(200, { results: [{ athleteId: 'a1', status: 'sent' }, { athleteId: 'a2', status: 'failed', code: 'week_changed' }] });
    const r = await go(); await submit();
    const said = document.querySelector('[role="status"]')!.textContent!;
    expect(said).toContain(he.academyTools.copy.doneChanged.replace('{names}', 'Noa'));
    expect(document.querySelector('[role="status"] svg')).toBeTruthy();
    await press(he.academyTools.copy.readAgain);
    expect(api.mutate).toHaveBeenCalledTimes(1);
    r.rerender(view());
    sent = [];
    await press(plain(he.academyTools.copy.continue)); await submit();
    expect(sent[0]).toMatchObject({ recipients: ['a2'], weekVersions: { a2: { [NEXT]: 'v2' } } });
  });

  it('one changed and one failed: both are ticked again', async () => {
    answer = json(200, { results: [{ athleteId: 'a1', status: 'failed' }, { athleteId: 'a2', status: 'failed', code: 'week_changed' }] });
    await go(); await submit();
    await press(he.academyTools.copy.readAgain);
    sent = [];
    await press(plain(he.academyTools.copy.continue)); await submit();
    expect(sent[0].recipients).toEqual(['a1', 'a2']);
  });

  it('all of them changed (409): the same words', async () => {
    const results = ['a1', 'a2'].map((athleteId) => ({ athleteId, status: 'failed', code: 'week_changed' }));
    answer = json(409, { error: 'x', code: 'week_changed', results });
    await go(); await submit();
    expect(document.querySelector('[role="status"]')!.textContent).toContain(he.academyTools.copy.doneChanged.replace('{names}', 'Dana, Noa'));
  });
});

describe("the club's week", () => {
  const T = he.weekBoard;
  const onDone = vi.fn();
  const view = (v: string) => wrap(<GroupWeek athleteId="a1" weekStart="2026-12-13" days={[]} today="2026-12-14" name="Dana" replaces weekVersion={v} onTake={() => {}} onDone={onDone} />);
  const yes = () => act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === T.replace)!); });
  const go = async () => {
    onDone.mockClear();
    const r = render(view('v1'));
    await press(T.wholeWeek);
    r.rerender(view('v2'));
    await yes();
    return r;
  };

  it('sends the week the question was about', async () => {
    answer = json(200, { results: [{ status: 'sent' }] });
    await go();
    expect(sent[0]).toMatchObject({ fromClub: true, weekVersion: 'v1' });
  });
  it.each(DOUBT)('%s: not known, and the board is read again', async (_n, a) => {
    answer = a;
    await go();
    expect(text()).toContain(he.workoutBook.error.noAnswer);
    expect(text()).not.toContain(T.failed);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
  it('changed meanwhile: said, read again, and the next copy asks again about the new week', async () => {
    answer = json(409, { error: 'x', code: 'week_changed', days: [] });
    await go();
    expect(text()).toContain(T.changed);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
    await press(T.wholeWeek);
    expect(sent).toHaveLength(1);
    await yes();
    expect(sent[1]).toMatchObject({ weekVersion: 'v2' });
  });
});
