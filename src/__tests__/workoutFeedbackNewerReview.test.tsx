// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { WorkoutFeedbackPanel } from '@/components/academy/WorkoutFeedback';
import type { SegmentReport } from '@/lib/academy/segments';

/** R126-02: the review form never saves over a review it did not read, and asks before replacing another coach's newer one. */

vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
const wrap = (node: ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
const press = (label: string) => act(async () => { fireEvent.click(button(label)!); });
const T = he.academyWorkoutFeedback;
const REPORT: SegmentReport = { aligned: true, segments: [], gradedCount: 0, onTargetCount: 0 };
const review = (sentAt: string, note: string, mentorName?: string) => ({
  id: 'f', execution: ['on_target'], effort: 'right', action: 'keep', lapComments: [], note, rendered: `said: ${note}`, sentAt, mentorName,
});
let reads: Array<[number, object]> = [];
let saves: Array<[number, object]> = [];
let sent: Array<{ sentAt?: string | null; note: string }> = [];
beforeEach(() => {
  reads = []; saves = []; sent = [];
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)));
    const [status, body] = (init?.method === 'POST' ? saves : reads).shift()!;
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const open = () => act(async () => { render(wrap(<WorkoutFeedbackPanel athleteId="a1" date="2026-12-20" workoutName="Run" report={REPORT} />)); });
const note = () => document.querySelector('textarea') as HTMLTextAreaElement | null;
const saveButton = () => button(T.send) ?? button(T.update);

it('not read: says so, no form and no save, and trying again opens the review that is there', async () => {
  reads = [[503, { error: 'x' }], [200, { feedback: review('2026-12-20T10:00:00Z', 'mine') }]];
  await open();
  expect(text()).toContain(he.academy.workoutPlanSheet.reviewUnread);
  expect(note()).toBeNull();
  expect(saveButton()).toBeUndefined();
  await press(he.loadError.retry);
  expect(text()).not.toContain(he.academy.workoutPlanSheet.reviewUnread);
  expect(note()!.value).toBe('mine');
});

it('sends which review the form opened on, then the one it saved', async () => {
  reads = [[200, { feedback: review('2026-12-20T10:00:00Z', 'mine') }]];
  saves = [[200, { feedback: review('2026-12-20T11:00:00Z', 'mine') }], [200, { feedback: review('2026-12-20T12:00:00Z', 'mine') }]];
  await open();
  await act(async () => { fireEvent.click(saveButton()!); });
  await act(async () => { fireEvent.click(saveButton()!); });
  expect(sent.map((s) => s.sentAt)).toEqual(['2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z']);
});

it('another coach saved meanwhile: asks, keeps what was typed, and replaces only on a yes', async () => {
  reads = [[200, { feedback: review('2026-12-20T10:00:00Z', 'old') }]];
  saves = [
    [409, { error: 'x', code: 'newer_review', feedback: review('2026-12-20T11:00:00Z', 'theirs', 'Noa') }],
    [200, { feedback: review('2026-12-20T12:00:00Z', 'typed') }],
  ];
  await open();
  await act(async () => { fireEvent.change(note()!, { target: { value: 'typed' } }); });
  await act(async () => { fireEvent.click(saveButton()!); });
  expect(text()).toContain('Noa');
  expect(text()).toContain('said: theirs');
  expect(note()!.value).toBe('typed');
  expect(sent).toHaveLength(1);
  await press(T.newerReplace);
  expect(sent[1]).toMatchObject({ sentAt: '2026-12-20T11:00:00Z', note: 'typed' });
  expect(button(T.newerReplace)).toBeUndefined();
});

it('keeping theirs opens it in the form and sends nothing', async () => {
  reads = [[200, { feedback: review('2026-12-20T10:00:00Z', 'old') }]];
  saves = [[409, { error: 'x', code: 'newer_review', feedback: review('2026-12-20T11:00:00Z', 'theirs') }]];
  await open();
  await act(async () => { fireEvent.click(saveButton()!); });
  expect(text()).toContain(T.newerSomeone);
  await press(T.newerKeep);
  expect(note()!.value).toBe('theirs');
  expect(sent).toHaveLength(1);
});
