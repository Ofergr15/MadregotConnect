// @vitest-environment happy-dom
// The board's reminder is asked about, with the number, before it goes to more than one person.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ rows: [] as unknown[], sent: [] as unknown[][] }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: { rows: h.rows, summary: { done: 0, onTheWay: 0, stuck: h.rows.length } }, mutate: async () => {} }) }));
vi.mock('@/components/academy/completion/shared', async (orig) => ({
  ...(await orig<typeof import('@/components/academy/completion/shared')>()),
  sendJson: async (...a: unknown[]) => { h.sent.push(a); return { reminded: 0, athleteIds: [] }; },
}));
const { MigrationBoard } = await import('@/components/academy/MigrationBoard');

const row = (athleteId: string, over: object = {}) => ({
  athleteId, name: `Runner ${athleteId}`, avatarUrl: null, phone: null, inviteUrl: null, email: null,
  at: 2, step: 'watch', owner: 'trainee', daysSinceMove: 7, stuck: true, ...over,
});
const show = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><MigrationBoard onClose={() => {}} onSelect={() => {}} /></NextIntlClientProvider>);
afterEach(() => { cleanup(); h.sent = []; });

describe('the reminder on the move-in board', () => {
  it('more than one: nothing goes out before the number is agreed to, and then to exactly those people', async () => {
    h.rows = [row('a'), row('b', { step: 'questions' }), row('c', { stuck: false })];
    const ui = show();
    fireEvent.click(ui.getByText('להזכיר ל־2 התקועים'));
    expect(ui.getByRole('alertdialog').textContent).toContain('לשלוח תזכורת ל־2 אנשים?');
    expect(h.sent).toEqual([]);
    fireEvent.click(ui.getByText('ביטול'));
    expect(ui.queryByRole('alertdialog')).toBeNull();
    expect(h.sent).toEqual([]);
    fireEvent.click(ui.getByText('להזכיר ל־2 התקועים'));
    fireEvent.click(ui.getByText('לשלוח'));
    await waitFor(() => expect(h.sent).toEqual([['POST', '/api/academy/migration/remind', { athleteIds: ['a', 'b'] }]]));
  });
  it('one person: sent on the tap, as before', async () => {
    h.rows = [row('a')];
    const ui = show();
    fireEvent.click(ui.getByText('להזכיר לRunner'));
    expect(ui.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(h.sent).toHaveLength(1));
  });
});
