// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import type { Usage } from '@/lib/admin/usage';

let api: { data?: Usage; error?: { status: number } } = {};
vi.mock('@/lib/api', () => ({ useApi: () => api }));
const { UsageTables } = await import('@/components/admin/UsageTables');
const c = { members: 9, today: 1, week: 2, month: 3, never: 4 };
const data: Usage = {
  at: '2026-12-28T10:00:00Z', totals: c, byRole: [{ key: 'runner', ...c }], byPack: [{ key: null, name: '', ...c }],
  byApp: [{ key: '1.0.10', members: 5 }], byWeb: [{ key: null, members: 9 }],
  people: [{ id: 'a', name: 'Runner One', role: 'runner', pack: 'Pack 1', lastSeenAt: '2026-12-28T09:00:00Z', webOpenedAt: null, push: true, app: '64' }],
  list: { shown: 1, more: 6, notNamed: 2, admins: 3 }, web: { days: 30, cut: true },
};
const show = (locale: 'he' | 'en') => render(<NextIntlClientProvider locale={locale} timeZone="Asia/Jerusalem" messages={locale === 'he' ? he : en}><UsageTables /></NextIntlClientProvider>);
afterEach(cleanup);

it.each(['he', 'en'] as const)('%s: the tables, and what is missing from them is said', (locale) => {
  api = { data };
  const { container } = show(locale);
  const words = (locale === 'he' ? he : en).usagePage;
  // Names: the whole page is kept out of recordings.
  for (const x of ['Runner One', '64', words.title]) expect(screen.getByText(x).closest('.ph-no-capture'), x).toBeTruthy();
  for (const [key, n] of [['more', 6], ['notNamed', 2], ['admins', 3], ['shown', 1]] as const) expect(container.textContent).toContain(words[key].replace('{n}', String(n)));
  expect(container.textContent).toContain(words.webCut);
  expect(container.textContent).not.toContain('usagePage.');
});
it('off and failed are two answers', () => {
  api = { error: { status: 404 } }; show('en');
  expect(screen.getByRole('alert').textContent).toBe(en.usagePage.off);
  cleanup();
  api = { error: { status: 500 } }; show('en');
  expect(screen.getByRole('alert').textContent).toBe(en.usagePage.failed);
});
