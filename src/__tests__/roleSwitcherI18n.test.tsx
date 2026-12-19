// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// The real drawer is a lazy import; this file is about the copy inside it.
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title?: ReactNode; children: ReactNode }) =>
    open ? <div role="dialog"><h2>{title}</h2>{children}</div> : null,
}));

import { RoleSwitcher, ViewMenuRow, ViewSwitchToast } from '@/components/RoleSwitcher';
import { VIEW_TOAST_KEY, type RoleView } from '@/lib/role-views';

type Locale = 'he' | 'en';
const VIEWS: RoleView[] = ['runner', 'coach', 'manager', 'admin'];
const ROLES = ['runner', 'coach', 'academy_manager', 'admin'];

const show = (locale: Locale, node: ReactNode) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {node}
    </NextIntlClientProvider>,
  );

/** The chip, then the sheet it opens. */
function openSheet(locale: Locale) {
  const { container } = show(locale, <RoleSwitcher roles={ROLES} role="admin" isSuper={false} />);
  fireEvent.click(container.querySelector('button')!);
  return container;
}

function menuRow(locale: Locale) {
  const { container } = show(locale, <ViewMenuRow views={VIEWS} current="coach" roles={ROLES} role="admin" />);
  return Array.from(container.querySelectorAll('[role="radio"]'));
}

function toast(locale: Locale, view: RoleView) {
  sessionStorage.setItem(VIEW_TOAST_KEY, view);
  return show(locale, <ViewSwitchToast />).container.textContent;
}

describe('RoleSwitcher copy', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const body = openSheet('he');
    for (const text of [
      'רץ', 'האימונים, הפיד והתוכנית שלי',
      'מאמן', 'המתאמנים שלי',
      'מנהל אקדמיה', 'כל האקדמיה, מצטרפים ומאמנים',
      'אדמין', 'הכול, כולל ניהול המועדון',
    ]) {
      expect(body.innerHTML).toContain(`>${text}</span>`);
    }
  });

  it('keeps the short chip text apart from the full name a screen reader gets', () => {
    const heRow = menuRow('he');
    expect(heRow.map(b => b.textContent)).toEqual(['רץ', 'מאמן', 'מנהל', 'אדמין']);
    expect(heRow.map(b => b.getAttribute('aria-label'))).toEqual(['רץ', 'מאמן', 'מנהל אקדמיה', 'אדמין']);
    cleanup();
    const enRow = menuRow('en');
    expect(enRow.map(b => b.textContent)).toEqual(['Runner', 'Coach', 'Manager', 'Admin']);
    expect(enRow.map(b => b.getAttribute('aria-label'))).toEqual(['Runner', 'Coach', 'Academy manager', 'Admin']);
  });

  it('names the view in the toast, in both languages', () => {
    expect(toast('he', 'manager')).toBe('עברת לתצוגת מנהל אקדמיה');
    cleanup();
    expect(toast('en', 'manager')).toBe('Switched to the Academy manager view');
  });

  it('reads in English with no Hebrew left', () => {
    const body = openSheet('en');
    expect(body.innerHTML).toContain('>The whole academy, new members and coaches</span>');
    expect(body.innerHTML).not.toMatch(/[א-ת]/);
  });
});
