// @vitest-environment happy-dom
// The shared way back: a swipe on the page goes back, one inside an open dialog does not (it lost a typed workout). And the import of the
// workouts into the book in the shared sheet: a name, Escape, and a new scan at every opening.
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { BackNav } from '@/components/ui/BackNav';
import { BookImport } from '@/components/academy/book/BookImport';
import { LIBRARY_KINDS } from '@/lib/academy/library';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const swipe = (el: Element) => {
  fireEvent.touchStart(el, { touches: [{ clientX: window.innerWidth - 5 }] });
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: window.innerWidth - 205 }] });
};

describe('BackNav', () => {
  const page = (nav: React.ReactNode) => render(<div>{nav}<p id="page">page</p><div role="dialog"><textarea id="typed" /></div></div>);
  it('a swipe on the page goes back; inside a dialog it does not', () => {
    const onBack = vi.fn();
    page(<BackNav label="Back" onBack={onBack} />);
    swipe(document.querySelector('#typed')!);
    expect(onBack).not.toHaveBeenCalled();
    swipe(document.querySelector('#page')!);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it('a swipe that starts on the page and ends in a dialog, after one in the dialog, still counts once', () => {
    const onBack = vi.fn();
    page(<BackNav label="Back" onBack={onBack} />);
    fireEvent.touchStart(document.querySelector('#page')!, { touches: [{ clientX: window.innerWidth - 5 }] });
    fireEvent.touchStart(document.querySelector('#typed')!, { touches: [{ clientX: window.innerWidth - 5 }] });
    fireEvent.touchEnd(document.querySelector('#typed')!, { changedTouches: [{ clientX: 100 }] });
    expect(onBack).not.toHaveBeenCalled();
  });
  it('swipe={false}: only a tap', () => {
    const onBack = vi.fn();
    page(<BackNav label="Back" onBack={onBack} swipe={false} />);
    swipe(document.querySelector('#page')!);
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('button')!);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  // A swipe there would lose what is being typed.
  it.each(['chat/[groupId]', 'dashboard/stories/[feature]', 'dashboard/birthdays'])('%s: the way back is a tap only', (page) => {
    const navs = readFileSync(`src/app/(app)/${page}/page.tsx`, 'utf8').match(/<BackNav[^>]*>/g) ?? [];
    expect(navs.length).toBeGreaterThan(0);
    for (const nav of navs) expect(nav).toContain('swipe={false}');
  });
  it('href: a real link, and the swipe presses it', () => {
    page(<BackNav label="Back" href="/feed" />);
    const a = document.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('/feed');
    const pressed = vi.fn((e: Event) => e.preventDefault());
    a.addEventListener('click', pressed, true);
    swipe(document.querySelector('#page')!);
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});

describe('BookImport', () => {
  it('asks nothing while closed; opens as a named dialog, Escape closes it, and every opening scans again', async () => {
    const ask = vi.fn(async () => new Response(JSON.stringify({ candidates: [], plansScanned: 3 }), { status: 200 }));
    vi.stubGlobal('fetch', ask);
    const onClose = vi.fn();
    const ui = (open: boolean) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><BookImport open={open} onClose={onClose} /></NextIntlClientProvider>;
    const r = render(ui(false));
    expect(ask).not.toHaveBeenCalled();
    await act(async () => { r.rerender(ui(true)); });
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeTruthy());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(he.workoutBook.import.title);
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    await act(async () => { r.rerender(ui(false)); });
    await act(async () => { r.rerender(ui(true)); });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('a chosen type is not lost by a slip: closing asks first, and a refusal keeps the sheet and the choice', async () => {
    const row = { key: 'k1', name: 'Hills', kind: LIBRARY_KINDS[0], status: 'new', saveable: true, uses: 1, reasons: [], sources: [], steps: null };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [row], plansScanned: 1 }), { status: 200 })));
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    const onClose = vi.fn();
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><BookImport open onClose={onClose} /></NextIntlClientProvider>);
    const escape = () => act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
    const types = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    await vi.waitFor(() => expect(types()).toHaveLength(LIBRARY_KINDS.length));
    await act(async () => { fireEvent.click(types()[1]); });
    await escape();
    expect(confirm.mock.calls).toEqual([[he.workoutBook.import.leaveAsk]]);
    expect(onClose).not.toHaveBeenCalled();
    expect(types()[1].getAttribute('aria-pressed')).toBe('true');
    confirm.mockReturnValue(true);
    await escape();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
