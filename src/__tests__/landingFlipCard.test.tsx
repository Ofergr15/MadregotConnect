// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import he from '../../messages/he.json';
import { NewHome } from '@/components/landing/NewHome';
import { LINKS } from '@/components/landing/links';
import { PHOTOS } from '@/components/landing/photos';

const page = () =>
  render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}><NewHome /></NextIntlClientProvider>);
const card = (name: RegExp) => screen.getByRole('button', { name });
const isOpen = (el: HTMLElement) => el.getAttribute('aria-expanded') === 'true';
const press = (el: HTMLElement, pointerType: string) => {
  // The type is set by hand so the same press works in any test DOM.
  const down = new Event('pointerdown', { bubbles: true });
  Object.defineProperty(down, 'pointerType', { value: pointerType });
  fireEvent(el, down);
  fireEvent.click(el);
};

afterEach(cleanup);

describe('landing page', () => {
  it('a tap turns a card, and turning another turns the first one back', () => {
    page();
    const first = card(/מצוינות/);
    const second = card(/השראה/);
    press(first, 'touch');
    expect(isOpen(first)).toBe(true);
    press(second, 'touch');
    expect([isOpen(first), isOpen(second)]).toEqual([false, true]);
    press(second, 'touch');
    expect(isOpen(second)).toBe(false);
  });

  it('a mouse click leaves the card to the hover; the keyboard turns it and Escape turns it back', () => {
    page();
    const first = card(/מצוינות/);
    press(first, 'mouse');
    expect(isOpen(first)).toBe(false);
    fireEvent.click(first);
    expect(isOpen(first)).toBe(true);
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(isOpen(first)).toBe(false);
  });

  it('the academy names its head coach before its tracks', () => {
    const { container } = page();
    const text = container.querySelector('#academy')!.textContent!;
    expect(text.indexOf(he.landing.coachName)).toBeGreaterThan(-1);
    expect(text.indexOf(he.landing.coachName)).toBeLessThan(text.indexOf(he.landing.teamsName));
  });

  it('the first screen says who, why and what, with a way to sign up for each', () => {
    const { container } = page();
    const hero = container.querySelector('.hero')!;
    for (const key of ['aboutToday', 'visionLead', 'seniorName', 'teamsName', 'onlineName', 'u21Name'] as const) {
      expect(hero.textContent).toContain(he.landing[key]);
    }
    expect([...hero.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      LINKS.join, LINKS.club, LINKS.teams, LINKS.online, LINKS.u21,
    ]);
  });

  it('every photo it names is in public/', () => {
    for (const { src } of Object.values(PHOTOS)) expect(existsSync(join(process.cwd(), 'public', src)), src).toBe(true);
  });
});
