import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/components/ui', () => ({
  Sheet: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h2>{title}</h2>{children}</div>
  ),
}));

import { InviteToTestSheet } from '@/components/academy/InviteToTestSheet';

function html(locale: 'he' | 'en', target: { athleteId: string; name: string; invitationId?: string } | null, busy = false) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <InviteToTestSheet open onOpenChange={() => {}} target={target} onSend={() => {}} busy={busy} />
    </NextIntlClientProvider>,
  );
}

describe('InviteToTestSheet copy', () => {
  it('has the same keys in both locales', () => {
    expect(Object.keys(en.inviteToTestSheet).sort()).toEqual(Object.keys(he.inviteToTestSheet).sort());
  });

  it('new invitation: title, test picker, send button, pick-a-day hint', () => {
    const target = { athleteId: 'a1', name: 'Test Runner' };
    const out = html('en', target);
    expect(out).toContain('Invite to a test');
    expect(out).toContain('Which test');
    expect(out).toContain('Pick at least one day.');
    expect(out).toContain('Send invitation');
    expect(html('he', target)).toContain('הזמנה לטסט');
  });

  it('re-offer: no test picker, new-times wording, sending state', () => {
    const target = { athleteId: 'a1', name: 'Test Runner', invitationId: 'i1' };
    const out = html('en', target);
    expect(out).toContain('Offer new times');
    expect(out).toContain("The times offered didn&#x27;t work.");
    expect(out).not.toContain('Which test');
    expect(html('he', target)).toContain('שליחת זמנים חדשים');
    expect(html('en', target, true)).toContain('Sending…');
  });
});
