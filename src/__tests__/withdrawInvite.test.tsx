// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
// The drawer is animation and portals; the question and its two buttons are what is tested.
vi.mock('@/components/ui/SheetDrawer', () => ({
  SheetDrawer: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
    open ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));

import { BoardLists, TestBoard } from '@/components/academy/TestBoard';
import { buildBoard, type BoardRow } from '@/lib/academy/testBoard';
import { withdrawInvitation } from '@/lib/academy/withdrawInvite';

const DAY = 24 * 3_600_000;
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const row = (id: string, more: Partial<BoardRow> = {}, invite: Partial<BoardRow['invite']> = {}): BoardRow => ({
  name: `Runner ${id}`,
  createdAt: iso(-3),
  updatedAt: iso(-1),
  invite: { id, athleteId: `p-${id}`, protocol: '30min', proposedSlots: [iso(2), iso(3)], status: 'proposed', ...invite } as BoardRow['invite'],
  ...more,
});

const wrap = (node: React.ReactNode) =>
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('withdrawInvitation', () => {
  const run = async (status: number | null, open: string[] | null) => {
    const openIds = vi.fn(async () => open);
    const outcome = await withdrawInvitation({ id: 'a', send: async () => status, openIds, wait: async () => {} });
    return { outcome, reads: openIds.mock.calls.length };
  };

  it('takes a clear answer as it is', async () => {
    expect(await run(200, null)).toEqual({ outcome: 'withdrawn', reads: 0 });
    expect(await run(409, null)).toEqual({ outcome: 'closed', reads: 0 });
    expect(await run(404, null)).toEqual({ outcome: 'closed', reads: 0 });
    expect(await run(403, null)).toEqual({ outcome: 'not_yours', reads: 0 });
    expect(await run(401, null)).toEqual({ outcome: 'failed', reads: 0 });
  });

  it.each([null, 500, 504])('reads the board before it claims anything after %s', async (status) => {
    expect(await run(status, ['b'])).toEqual({ outcome: 'gone', reads: 1 });
    expect(await run(status, ['a', 'b'])).toEqual({ outcome: 'failed', reads: 1 });
    expect(await run(status, null)).toEqual({ outcome: 'unknown', reads: 1 });
  });
});

describe('the withdraw button', () => {
  it('is on every open invitation of both lists; one whose result is in is not on the board', () => {
    const board = buildBoard([
      row('a', {}, { status: 'other' }),
      row('b'),
      row('c', { submittedAt: iso(-1) }, { status: 'confirmed', confirmedSlot: iso(-2) }),
    ], new Date().toISOString());
    wrap(<BoardLists board={board} onWithdraw={() => {}} />);
    expect(screen.getByLabelText('Withdraw the test invitation of Runner a')).toBeTruthy();
    expect(screen.getByLabelText('Withdraw the test invitation of Runner b')).toBeTruthy();
    expect(screen.queryByLabelText('Withdraw the test invitation of Runner c')).toBeNull();
  });

  const serve = (patchStatus: number) => {
    let rows = [row('a'), row('b')];
    const patches: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patches.push(JSON.parse(String(init.body)));
        if (patchStatus === 200) rows = rows.filter(r => r.invite.id !== 'a');
        return { ok: patchStatus === 200, status: patchStatus, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ rows, invitable: [] }) };
    }));
    return patches;
  };

  it('asks first, and keeps the invitation when the answer is no', async () => {
    const patches = serve(200);
    wrap(<TestBoard />);
    fireEvent.click(await screen.findByLabelText('Withdraw the test invitation of Runner a'));
    fireEvent.click(await screen.findByText('Keep it'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(patches).toEqual([]);
    expect(screen.getByText('Runner a')).toBeTruthy();
  });

  it('withdraws the one that was asked about and takes it off the board', async () => {
    const patches = serve(200);
    wrap(<TestBoard />);
    fireEvent.click(await screen.findByLabelText('Withdraw the test invitation of Runner a'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('It is worth letting them know the test is off.');
    fireEvent.click(dialog.querySelectorAll('button')[0]);
    await screen.findByText('The test invitation of Runner a was withdrawn.');
    expect(patches).toEqual([{ id: 'a', action: 'cancel' }]);
    expect(screen.queryByText('Runner a')).toBeNull();
    expect(screen.getByText('Runner b')).toBeTruthy();
  });

  it('says so when it is not their trainee, and leaves the row', async () => {
    serve(403);
    wrap(<TestBoard />);
    fireEvent.click(await screen.findByLabelText('Withdraw the test invitation of Runner a'));
    fireEvent.click((await screen.findByRole('dialog')).querySelectorAll('button')[0]);
    await screen.findByText("Only this trainee's coach can withdraw the invitation.");
    expect(screen.getByText('Runner a')).toBeTruthy();
  });
});
