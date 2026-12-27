// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** F-12 on the website: applicants that were not read are said to be so, with a retry, and never "nobody is waiting". */
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
const { AcademyRegistrations } = await import('@/components/AcademyRegistrations');

const T = he.academyRegistrations as unknown as Record<string, string>;
const text = () => document.body.textContent ?? '';
const open = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyRegistrations /></NextIntlClientProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('AcademyRegistrations: the list', () => {
  it('a failed read is said, and the retry brings the people', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let down = true;
    vi.stubGlobal('fetch', vi.fn(async () => (down
      ? new Response(JSON.stringify({ error: 'x' }), { status: 500 })
      : new Response(JSON.stringify({ registrations: [{ id: 'a', name: 'Applicant One', email: 'a@x', phone: null, approved: false }] }), { status: 200 }))));
    open();
    await waitFor(() => expect(text()).toContain(he.loadError.title));
    expect(text()).not.toContain(T.emptyPending);
    down = false;
    fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === he.loadError.retry)!);
    await waitFor(() => expect(text()).toContain('Applicant One'));
    expect(text()).not.toContain(he.loadError.title);
  });

  it('really nobody is still "nobody is waiting"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ registrations: [] }), { status: 200 })));
    open();
    await waitFor(() => expect(text()).toContain(T.emptyPending));
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});
