import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/components/ui', () => ({
  Sheet: ({ title, children }: { title: string; children: React.ReactNode }) => <div><h2>{title}</h2>{children}</div>,
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  InsetSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  InsetRow: ({ label, sublabel, trailing }: { label: string; sublabel?: string; trailing?: React.ReactNode }) => (
    <div><b>{label}</b><i>{sublabel}</i>{trailing}</div>
  ),
  Switch: ({ ariaLabel }: { ariaLabel: string }) => <button aria-label={ariaLabel} />,
}));

const coach = (id: string, trainees: number) => ({ id, name: id, avatarUrl: null, trainees });
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({
    mutate: async () => {},
    data: url === '/api/academy/coaches' ? { coaches: [coach('Avi', 0), coach('Guy', 1), coach('Dana', 6)], candidates: [] }
      : url === '/api/academy/registration' ? { open: true }
        : url === '/api/academy/summary' ? { inFunnel: 0 } : undefined,
  }),
}));
vi.mock('@/lib/impersonation', () => ({ useIsSuperUser: () => true }));
vi.mock('@/lib/view-as-person', () => ({ openViewAsChooser: () => {} }));

import { AcademyAdminButton, AcademyTestScript, CoachesSheet } from '@/components/academy/AcademyAdmin';

const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);
const noop = () => {};

describe('AcademyAdmin copy', () => {
  it('the management sheet, in both languages', () => {
    const node = <AcademyAdminButton onOpenCoaches={noop} onOpenSettings={noop} onOpenPayments={noop} canEditRoles />;
    const heOut = html('he', node);
    for (const s of ['ניהול האקדמיה', 'ההרשמה לאקדמיה פתוחה', 'הוראות קבע ושכר מאמנים · רק אתה', 'העתקה']) expect(heOut).toContain(s);
    const enOut = html('en', node);
    expect(enOut).toContain('Academy registration is open');
    expect(enOut).not.toMatch(/[֐-׿]/);
  });

  it('a coach row counts none, one and many', () => {
    const node = <CoachesSheet open onOpenChange={noop} members={[]} onSelectMember={noop} />;
    const heOut = html('he', node);
    for (const s of ['>אין מתאמנים<', '>מתאמן אחד ›<', '>6 מתאמנים ›<']) expect(heOut).toContain(s);
    const enOut = html('en', node);
    for (const s of ['>No trainees<', '>1 trainee ›<', '>6 trainees ›<']) expect(enOut).toContain(s);
    expect(enOut).not.toMatch(/[֐-׿]/);
  });

  it('the test script keeps its numbers LTR-isolated', () => {
    const node = <AcademyTestScript open onOpenChange={noop} members={[]} onGoTab={noop} onViewAs={noop} />;
    expect(html('he', node)).toContain('<bdi dir="ltr">2</bdi> מתוך <bdi dir="ltr">8</bdi>');
    const enOut = html('en', node);
    expect(enOut).toContain('<bdi dir="ltr">2</bdi> of <bdi dir="ltr">8</bdi>');
    expect(enOut).not.toMatch(/[֐-׿]/);
  });
});
