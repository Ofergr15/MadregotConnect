// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import he from '../../messages/he.json';
import { NewHome } from '@/components/landing/NewHome';
import { LINKS } from '@/components/landing/links';
import { PHOTOS } from '@/components/landing/photos';
import { IphoneAppStrip } from '@/components/install/IphoneAppStrip';

const page = () =>
  render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}><NewHome /></NextIntlClientProvider>);

afterEach(cleanup);

describe('landing page', () => {
  it('the values are still prints: a photo and its word, nothing to press or turn', () => {
    const { container } = page();
    const cards = [...container.querySelectorAll('.values li')];
    const L = he.landing;
    expect(cards.map((c) => c.textContent)).toEqual([L.excellenceTitle, L.teamTitle, L.professionalTitle, L.innovationTitle, L.inspirationTitle]);
    expect(container.querySelectorAll('.values img')).toHaveLength(5);
    expect(container.querySelector('.values button, .values a')).toBeNull();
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

describe('the iPhone app download', () => {
  const config = (body: unknown, ok = true) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok, json: async () => body })));
  afterEach(() => vi.unstubAllGlobals());
  const LINK = 'https://testflight.apple.com/join/abc';

  it('appears beside the join button once /api/config has a link, and says who it is for', async () => {
    config({ updateUrl: LINK });
    const { container } = page();
    await waitFor(() => expect(container.querySelector('.app a')?.getAttribute('href')).toBe(LINK));
    expect(container.querySelector('.app')!.textContent).toContain(he.landing.getAppWho);
  });

  it('with no link, another site, or a failure there is nothing', async () => {
    for (const [body, ok] of [[{}, true], [{ updateUrl: 'https://example.com/x' }, true], [{ updateUrl: LINK }, false]] as const) {
      config(body, ok);
      const { container } = page();
      await waitFor(() => expect(fetch).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 10));
      expect(container.querySelector('.app')).toBeNull();
      cleanup();
    }
  });

  it('on Android it is not offered and not even asked for', async () => {
    config({ updateUrl: LINK });
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15)');
    page();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetch).not.toHaveBeenCalled();
    ua.mockRestore();
  });

  it('a signed-in member gets a strip on an iPhone only; × puts it away', async () => {
    config({ updateUrl: LINK });
    localStorage.clear();
    const strip = () => render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}><IphoneAppStrip /></NextIntlClientProvider>);
    strip();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetch).not.toHaveBeenCalled();
    cleanup();
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)');
    const { container, findByText, getByLabelText } = strip();
    expect((await findByText(he.install.iphoneAppGet)).getAttribute('href')).toBe(LINK);
    fireEvent.click(getByLabelText(he.install.stripHide));
    expect(container.innerHTML).toBe('');
    cleanup();
    expect(strip().container.innerHTML).toBe('');
    ua.mockRestore();
  });
});
