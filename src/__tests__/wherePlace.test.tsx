// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { WherePlace } from '@/components/admin/WherePlace';
import { answerIsPlace, approvalFetch } from '@/lib/onboarding/approval-fetch';

const asked = { error: 'waits_for_academy', code: 'waits_for_academy', message: 'm', academy: { name: 'דנה', since: '2027-01-01T16:00:00Z', from: 'form', sure: false } };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const net = vi.fn();
vi.stubGlobal('fetch', net);
afterEach(() => { cleanup(); net.mockReset(); });
const show = () => render(<NextIntlClientProvider locale="he" messages={he as never} timeZone="Asia/Jerusalem"><WherePlace /></NextIntlClientProvider>);
const send = () => { let p!: Promise<Response>; act(() => { p = approvalFetch('/a', { method: 'POST', body: JSON.stringify({ id: 'r' }) }); }); return p; };

describe('where does this person belong', () => {
  it('no question, or no sheet on the screen: the answer as it came', async () => {
    net.mockResolvedValueOnce(json({ ok: true }));
    expect((await approvalFetch('/a', { body: '{}' })).status).toBe(200);
    net.mockResolvedValueOnce(json(asked, 409));
    expect((await approvalFetch('/a', { body: '{}' })).status).toBe(409);
    expect(net).toHaveBeenCalledTimes(2);
  });
  it('club: sent again with the choice, and the approval is the answer', async () => {
    show();
    net.mockResolvedValueOnce(json(asked, 409)).mockResolvedValueOnce(json({ status: 'approved' }));
    const p = send();
    await waitFor(() => screen.getByText('לאן להכניס את דנה?'));
    expect(document.body.textContent).toContain('מ-1.1');
    expect(document.body.textContent).toContain('לפי השם בלבד');
    fireEvent.click(screen.getByRole('button', { name: 'למועדון' }));
    expect((await p).status).toBe(200);
    expect(JSON.parse(net.mock.calls[1][1].body)).toEqual({ id: 'r', place: 'club' });
  });
  it('academy: done, but never reads as an approval', async () => {
    show();
    net.mockResolvedValueOnce(json(asked, 409)).mockResolvedValueOnce(json({ ok: true, placed: 'academy' }));
    const p = send();
    fireEvent.click(await screen.findByRole('button', { name: 'לאקדמיה' }));
    const res = await p;
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(answerIsPlace(body)).toBe(true);
    expect(body.message).toContain('עבר לאקדמיה');
  });
  it('cancel: nothing is sent', async () => {
    show();
    net.mockResolvedValueOnce(json(asked, 409));
    const p = send();
    fireEvent.click(await screen.findByRole('button', { name: 'ביטול' }));
    expect((await p).status).toBe(409);
    expect(net).toHaveBeenCalledTimes(1);
  });
});
