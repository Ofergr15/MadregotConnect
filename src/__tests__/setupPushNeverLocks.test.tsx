import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('next/navigation', () => ({ usePathname: () => '/feed', useRouter: () => ({ push: () => {}, replace: () => {} }) }));
const { PushStep } = await import('@/components/setup/SetupGate');
const draw = (error: string | null) => renderToStaticMarkup(
  <NextIntlClientProvider locale="he" messages={he}><PushStep onEnable={() => {}} onSkip={() => {}} busy={false} error={error} /></NextIntlClientProvider>);

describe('the notifications step of the first entry', () => {
  it('asks for notifications, with no way around them', () => {
    expect(draw(null)).not.toContain(he.setupGate.push_skip);
  });
  it('once they were refused or failed, there is a way into the app', () => {
    expect(draw(he.setupGate.push_blocked)).toContain(he.setupGate.push_skip);
  });
});
