import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { helpWhatsAppHref } from '@/lib/help-whatsapp';

// Synthetic number (555-01xx is reserved for fiction), never the club's real help line.
const NUMBER = '15550100';

describe('helpWhatsAppHref', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_HELP_WHATSAPP', NUMBER);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('links to the configured number with the text prefilled', () => {
    expect(helpWhatsAppHref('hello')).toBe(`https://wa.me/${NUMBER}?text=hello`);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])('is null when the number is %s, so callers hide the link', (_label, value) => {
    vi.stubEnv('NEXT_PUBLIC_HELP_WHATSAPP', value);
    expect(helpWhatsAppHref('hello')).toBeNull();
  });

  it('reads the number on each call', () => {
    expect(helpWhatsAppHref('x')).toContain(`/${NUMBER}?`);
    vi.stubEnv('NEXT_PUBLIC_HELP_WHATSAPP', '15550199');
    expect(helpWhatsAppHref('x')).toContain('/15550199?');
  });

  it('still links when the text is empty', () => {
    expect(helpWhatsAppHref('')).toBe(`https://wa.me/${NUMBER}?text=`);
  });

  it.each([
    ['Hebrew', 'היי, הקוד במייל לא מגיע'],
    ['URL delimiters', 'a&text=b?c=d#e/f'],
    ['a literal plus and percent', '1+1 = 100%20'],
    ['line breaks', 'line one\nline two'],
    ['emoji', 'ריצה 🏃‍♀️'],
  ])('carries %s through as one intact text param', (_label, text) => {
    const url = new URL(helpWhatsAppHref(text)!);
    expect(url.origin).toBe('https://wa.me');
    expect(url.pathname).toBe(`/${NUMBER}`);
    expect(url.hash).toBe('');
    expect([...url.searchParams]).toEqual([['text', text]]);
  });

  it('encodes spaces as %20, not +', () => {
    expect(helpWhatsAppHref('a b')).toBe(`https://wa.me/${NUMBER}?text=a%20b`);
  });
});
