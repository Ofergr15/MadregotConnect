// @vitest-environment happy-dom
// The staff's report screen with a row whose category it has no chip for (a deletion request is `account`): drawn as a
// general one, in the list and when opened. FIXTURE only.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()), Sheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div data-testid="sheet">{children}</div> : null),
}));
const { FeedbackAdmin } = await import('@/components/FeedbackAdmin');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['account', 'toString', null])('category %s: the list and the open report are drawn', async (category) => {
  const row = { id: 'f1', athlete_id: 'm1', athlete_name: 'Fixture Runner', athlete_email: null, group_name: null, message: 'בקשה למחיקת חשבון', category, status: 'new', priority: 'high', admin_notes: null, created_at: new Date().toISOString(), context: { kind: 'delete-account' }, has_image: false };
  vi.stubGlobal('fetch', async () => Response.json({ feedback: [row] }));
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><FeedbackAdmin /></NextIntlClientProvider>);
  await waitFor(() => expect(screen.getAllByText(/בקשה למחיקת חשבון/).length).toBeGreaterThan(0));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Fixture' } }); // the list by status, with its chips
  await waitFor(() => expect(screen.getAllByText(he.settings.general).length).toBeGreaterThan(0));
  fireEvent.click(screen.getAllByText(/בקשה למחיקת חשבון/)[0]);
  await waitFor(() => expect(screen.getByTestId('sheet').textContent).toContain(he.settings.general));
});
