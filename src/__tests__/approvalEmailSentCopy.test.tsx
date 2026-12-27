import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { ApprovalEmailSent } from '@/components/onboarding/ApprovalEmailStep';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));

const card = (justSaved: boolean) => renderToStaticMarkup(
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
    <ApprovalEmailSent email="dana@example.com" justSaved={justSaved} onFix={() => {}} />
  </NextIntlClientProvider>,
);

describe('the address card on the waiting screen', () => {
  it('"didn\'t arrive?" only when a mail went just now; the way to fix the address always', () => {
    expect(card(true)).toContain(he.pendingEmail.sentHelp);
    expect(card(false)).not.toContain(he.pendingEmail.sentHelp);
    for (const c of [card(true), card(false)]) expect(c).toContain(he.pendingEmail.fix);
  });
});
