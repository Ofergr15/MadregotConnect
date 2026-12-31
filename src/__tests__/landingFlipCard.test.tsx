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

  it('the first screen has who we are and one button; the four tracks come next, each to its own sign-up', () => {
    const { container } = page();
    const hero = container.querySelector('.hero')!;
    expect(hero.textContent).toContain(he.landing.heroLine);
    const links = (el: Element) => [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links(hero)).toEqual([LINKS.join]);
    expect(links(container.querySelector('.tracks')!)).toEqual([LINKS.club, LINKS.teams, LINKS.online, LINKS.u21]);
    // The wide page keeps the rest: the vision, the packs, the head coach of both, business teams.
    const L = he.landing;
    for (const words of [L.visionLead, L.proofValenciaText, L.academyCoach]) {
      expect(container.querySelector('main')!.textContent).toContain(words);
    }
    // Roi's order, 1.1.2027: who we are, the vision, the values, the activity, its details, the partners.
    const heads = [...container.querySelectorAll('main h2')].map((h) => h.textContent);
    expect(heads.slice(0, 7)).toEqual([L.aboutTitle, L.visionTitle, L.valuesTitle, L.activityTitle, L.seniorName, L.academyName, L.academySupport]);
    expect(container.querySelector('#business a')!.getAttribute('href')).toBe(LINKS.business);
  });

  it('a phone gets the long sections as one closed row: who we are, the coach, the partners, business', () => {
    const { container } = page();
    const fold = container.querySelector<HTMLDetailsElement>('.fold')!;
    expect(fold.open).toBe(false);
    const L = he.landing;
    for (const words of [L.aboutFounded, L.coachName, 'HOKA', L.businessName]) expect(fold.textContent).toContain(words);
    expect(fold.querySelector('a')!.getAttribute('href')).toBe(LINKS.business);
  });

  it('every photo it names is in public/', () => {
    for (const { src } of Object.values(PHOTOS)) expect(existsSync(join(process.cwd(), 'public', src)), src).toBe(true);
  });
});
