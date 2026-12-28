// @vitest-environment happy-dom
// The academy's form: the phone's back goes one page back, and what was typed stays for this tab, without the medical answers.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { JoinFlow } from '@/components/join/JoinFlow';
import Page from '@/app/academy-register/page';
import { JOIN_DRAFT_KEY, academyDraftKey, readDraft, saveDraft, withoutMedical } from '@/lib/form-draft';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

const Form = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>;
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });
const title = () => screen.getByRole('heading', { level: 1 }).textContent;

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/academy-register');
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ canRegister: true }), { headers: { 'Content-Type': 'application/json' } })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function toSecondPage() {
  render(<Form />);
  await flush();
  type('שם פרטי', 'Dana'); type('שם משפחה', 'Levi'); type('אימייל', 'dana@example.com');
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'המשך' }));
  await flush();
}

describe('the sign-up form', () => {
  it('phone back: the page before, with what was typed', async () => {
    await toSecondPage();
    expect(title()).toBe('קצת עליך');
    act(() => { window.history.replaceState(null, ''); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(title()).toBe('הפרטים שלך');
    expect((screen.getByLabelText('שם פרטי', { exact: false }) as HTMLInputElement).value).toBe('Dana');
  });

  it('a reload: the same page and the same answers', async () => {
    await toSecondPage();
    cleanup();
    render(<Form />);
    await flush();
    expect(title()).toBe('קצת עליך');
    fireEvent.click(screen.getByRole('button', { name: 'חזרה' }));
    await flush();
    expect((screen.getByLabelText('אימייל', { exact: false }) as HTMLInputElement).value).toBe('dana@example.com');
  });

  it('sent: the draft is gone', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('groups') ? { groups: [{ id: 'g1', name: 'Sub 3:30', index: 0 }] } : { state: 'new', features: {} }), { headers: { 'Content-Type': 'application/json' } })));
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><JoinFlow initialPath="club" /></NextIntlClientProvider>);
    await flush();
    const typeAt = (n: number, value: string) => fireEvent.change(document.querySelectorAll('input')[n], { target: { value } });
    const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await flush(); };
    typeAt(0, 'Dana'); typeAt(1, 'Levi'); typeAt(2, 'dana@example.com');
    await press(he.join.flow.continue);
    typeAt(0, '3:15:00');
    await press(he.join.flow.continue);
    expect(readDraft<{ first: string }>(JOIN_DRAFT_KEY)?.first).toBe('Dana');
    await press(he.join.flow.send);
    await vi.waitFor(() => expect(readDraft(JOIN_DRAFT_KEY)).toBeNull());
  });

  describe("the club's form", () => {
    const Join = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><JoinFlow initialPath="club" /></NextIntlClientProvider>;
    const typeAt = (n: number, value: string) => fireEvent.change(document.querySelectorAll('input')[n], { target: { value } });
    const toMarathon = async () => {
      render(<Join />); await flush();
      typeAt(0, 'Dana'); typeAt(1, 'Levi'); typeAt(2, 'dana@example.com');
      fireEvent.click(screen.getByRole('button', { name: he.join.flow.continue })); await flush();
      expect(screen.getByTestId('join-marathon')).toBeTruthy();
    };
    const pop = (steps: string[]) => act(() => { window.history.replaceState({ __formSteps: steps }, ''); window.dispatchEvent(new PopStateEvent('popstate')); });

    it('a reload keeps what was typed; opened anew it is empty, and so is the academy form after it', async () => {
      await toMarathon();
      cleanup(); render(<Join />); await flush();
      expect(screen.getByTestId('join-marathon')).toBeTruthy();
      cleanup();
      saveDraft(academyDraftKey(null), { values: { city: 'x' } }, ['x']);
      saveDraft(academyDraftKey('token'), { values: { city: 'x' } }, ['x']);
      window.history.replaceState(null, '');
      render(<Join />); await flush();
      expect(document.querySelectorAll('input')[0].value).toBe('');
      expect(readDraft(JOIN_DRAFT_KEY)).toBeNull();
      expect(readDraft(academyDraftKey(null))).toBeNull();
      expect(readDraft(academyDraftKey('token'))).not.toBeNull();
    });

    it('a reload on the first step keeps it too', async () => {
      render(<Join />); await flush();
      typeAt(0, 'Dana'); await flush();
      cleanup(); render(<Join />); await flush();
      expect(document.querySelectorAll('input')[0].value).toBe('Dana');
    });

    it("the browser's Forward: not past details that no longer check, and through once they do", async () => {
      const back = vi.spyOn(window.history, 'go').mockImplementation(() => {});
      await toMarathon();
      pop(['details']);
      typeAt(2, 'dana');
      pop(['details', 'marathon']);
      expect(screen.getByTestId('join-details')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toBe(he.join.flow.errEmail);
      pop(['details']);
      typeAt(2, 'dana@example.com');
      pop(['details', 'marathon', 'pack']);
      expect(screen.getByTestId('join-marathon')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toBe(he.join.flow.errMarathonTime);
      // The entries above the step shown are left again.
      expect(back.mock.calls).toEqual([[-1], [-1]]);
      back.mockRestore();
    });
  });

  it('medical answers are never kept, and an invitation has a draft of its own', () => {
    expect(withoutMedical({ city: 'x', medicalHistory: 'a', medicalDetails: 'b', stillHealthy: 'c', weight: '60', height: '170', runningHistory: 'd', achievements: 'e' })).toEqual({ city: 'x' });
    expect(academyDraftKey('one')).not.toBe(academyDraftKey('two'));
    saveDraft('k', { a: '' }, ['', false, null]);
    expect(readDraft('k')).toBeNull();
  });
});
