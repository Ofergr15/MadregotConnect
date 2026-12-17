// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const answer = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: answer.value, error: undefined }), apiHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/feed' }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ auth: { getSession: () => Promise.resolve({ data: { session: null } }) } }),
}));
vi.mock('@/lib/view-as-person', () => ({ openViewAsChooser: () => {} }));

import { MaintenanceGate } from '@/components/MaintenanceGate';

const show = (locale: 'he' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <MaintenanceGate />
    </NextIntlClientProvider>,
  );

afterEach(() => cleanup());

describe('MaintenanceGate copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.maintenanceGate).sort()).toEqual(Object.keys(he.maintenanceGate).sort());
  });

  it('renders nothing when maintenance is off', () => {
    answer.value = { maintenance: false, allowed: true };
    const { container } = show('he');
    expect(container.textContent).toBe('');
  });

  it('shows the Hebrew screen unchanged, with the English echo line', () => {
    answer.value = { maintenance: true, allowed: false, identified: true, superUser: true };
    const { container } = show('he');
    const text = container.textContent ?? '';
    expect(text).toContain('בונים מחדש את המדרגות 🚧');
    expect(text).toContain('הצוות שלנו עובד על שדרוג. נחזור בקרוב!');
    expect(text).toContain("We're rebuilding the stairs — back soon.");
    expect(text).toContain('כבה מצב תחזוקה');
    expect(text).toContain('תצוגה כמשתמש אחר');
    expect(text).toContain('עדכון מערכת בתהליך');
    expect(container.querySelector('h1')?.getAttribute('dir')).toBe('rtl');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    answer.value = { maintenance: true, allowed: false, identified: false, superUser: false };
    const { container } = show('en');
    const text = container.textContent ?? '';
    expect(text).toContain('Rebuilding the stairs');
    expect(text).toContain('Sign in again');
    expect(text).toContain('System update in progress');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
    expect(container.querySelector('h1')?.getAttribute('dir')).toBe('ltr');
  });
});
