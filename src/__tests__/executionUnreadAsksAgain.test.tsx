// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExecutionScoreProvider, useExecutionSummary } from '@/components/activity/execution-context';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
const fetched = vi.fn();
beforeEach(() => { vi.useFakeTimers(); fetched.mockReset(); vi.stubGlobal('fetch', fetched); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const answer = (more: object) => ({ ok: true, json: async () => ({ summaries: [{ activityId: 'a', status: 'ungraded', score: null, direction: 'unknown', workoutName: null, ...more }] }) });
const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });
function Card() { const s = useExecutionSummary('a', true); return <p>{s === undefined ? 'loading' : String(s?.score ?? 'none')}</p>; }

it('a run whose score could not be read: none now, no request after request, and the next card asks again', async () => {
  fetched.mockResolvedValueOnce(answer({ unread: true })).mockResolvedValue(answer({ status: 'graded', score: 88, direction: 'on_target' }));
  const page = (n: number) => <ExecutionScoreProvider><Card key={n} /></ExecutionScoreProvider>;
  const { container, rerender } = render(page(1));
  await wait(); await wait();
  expect(container.textContent).toBe('none');
  expect(fetched).toHaveBeenCalledTimes(1);
  rerender(page(2));
  await wait();
  expect(container.textContent).toBe('88');
  rerender(page(3));
  await wait();
  expect(fetched).toHaveBeenCalledTimes(2);
});
