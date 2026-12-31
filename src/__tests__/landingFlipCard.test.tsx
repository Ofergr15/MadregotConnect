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

  it('the first screen has who we are and one button; the four tracks come next, each to its own sign-up', () => {
    const { container } = page();
    const hero = container.querySelector('.hero')!;
    expect(hero.textContent).toContain(he.landing.aboutToday);
    const links = (el: Element) => [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links(hero)).toEqual([LINKS.join]);
    expect(links(container.querySelector('.tracks')!)).toEqual([LINKS.club, LINKS.teams, LINKS.online, LINKS.u21]);
    expect(container.querySelector('.about')!.textContent).toContain(he.landing.visionLead);
  });

  it('a phone gets the long sections as closed rows that say who we are, the coach, the partners and business', () => {
    const { container } = page();
    const rows = [...container.querySelectorAll<HTMLDetailsElement>('.folds details')];
    expect(rows.map((r) => r.open)).toEqual([false, false, false, false]);
    const L = he.landing;
    [L.visionLead, L.academyCoach, 'HOKA', L.businessRow1].forEach((words, i) => expect(rows[i].textContent).toContain(words));
    expect(rows[3].querySelector('a')!.getAttribute('href')).toBe(LINKS.business);
  });

  it('every photo it names is in public/', () => {
    for (const { src } of Object.values(PHOTOS)) expect(existsSync(join(process.cwd(), 'public', src)), src).toBe(true);
  });
});
