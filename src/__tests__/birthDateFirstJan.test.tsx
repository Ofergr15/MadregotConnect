// @vitest-environment happy-dom
// `birth_date_first_jan_check`: a 1 January that was just chosen is asked about once, and "yes" is taken. Off = as it was. Synthetic people only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ on: true, birth: null as string | null, puts: [] as Array<Record<string, unknown>>, asked: [] as string[],
  setup: { applicable: true, strava: true, garmin: true, push: true, browserChosen: true, birthDate: null as string | null, heightCm: 175, detailsConfirmed: false,
    sizes: { shoeSize: '42', shirtSize: 'M', pantsSize: 'M', tightsSize: 'S', socksSize: '39-42' } },
}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: h.setup, mutate: async () => {} }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/feed' }));
vi.mock('@/lib/install/use-computer', () => ({ useIsComputer: () => false }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAcademyMember: false, isAcademyOnly: false }) }));
vi.mock('@/lib/pwa', () => ({ isIosDevice: () => false, isStandalone: () => false, subscribeToPush: async () => ({ ok: true }) }));
vi.mock('@/lib/auth/install-key', () => ({ pointManifestAt: () => {} }));
vi.mock('@/lib/features/use-feature', async (orig) => ({ ...(await orig<object>()), useFeature: (k: string) => k === 'birth_date_first_jan_check' && h.on }));
import { PersonalInfo } from '@/components/PersonalInfo';
import { isFirstOfJanuary } from '@/components/FirstJanAsk';
import { SetupGate } from '@/components/setup/SetupGate';
import Page from '@/app/academy-register/page';

const w = he.firstJanAsk;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  h.on = true; h.birth = null; h.puts = []; h.asked = [];
  localStorage.clear(); sessionStorage.clear();
  window.history.replaceState(null, '', '/academy-register');
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    h.asked.push(url);
    if (url.startsWith('/api/academy/registration')) return json({ canRegister: true });
    if (url === '/api/features/public') return json({ features: { birth_date_first_jan_check: h.on } });
    if (init?.method === 'PUT') { h.puts.push(JSON.parse(init.body!)); return json({ athlete: h.puts.at(-1) }); }
    return json({ athlete: { name: 'Synthetic Member', birthDate: h.birth, discoverable: true } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = (ui: React.ReactElement) => act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); await flush(); };
const question = () => document.querySelector('[data-first-jan-ask]')?.getAttribute('aria-label') ?? null;

it('only a whole date of 1 January', () => {
  for (const yes of ['1990-01-01', '2004-01-01']) expect(isFirstOfJanuary(yes)).toBe(true);
  for (const no of ['', null, undefined, '-01-01', '1990-01-', '1990-01-10', '1990-10-01', '1990-11-01']) expect(isFirstOfJanuary(no), String(no)).toBe(false);
});

describe('personal details', () => {
  const choose = async (date: string) => {
    await show(<PersonalInfo athleteId="a1" />);
    await vi.waitFor(() => expect(document.getElementById('pi-birthDate')).toBeTruthy());
    await act(async () => { fireEvent.click(document.getElementById('pi-birthDate')!); });
    await vi.waitFor(() => expect(document.querySelector('input[type="date"]')).toBeTruthy());
    await act(async () => { fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: date } }); });
    await press(he.settings.saveChanges);
  };
  it('is asked, and "yes" saves the date as it is', async () => {
    await choose('1990-01-01');
    expect(question()).toBe(w.ask.replace('{year}', '1990'));
    expect(h.puts).toEqual([]);
    await press(w.yes);
    expect(h.puts).toEqual([{ id: 'a1', birthDate: '1990-01-01' }]);
  });
  it('"change" goes back to the picker with nothing saved', async () => {
    await choose('1990-01-01');
    await press(w.change);
    expect(question()).toBeNull();
    expect(h.puts).toEqual([]);
    expect(screen.getByRole('button', { name: he.settings.saveChanges })).toBeTruthy();
  });
  it('another date is saved at once; so is 1 January with the switch off', async () => {
    await choose('1990-01-02');
    expect(h.puts).toEqual([{ id: 'a1', birthDate: '1990-01-02' }]);
    cleanup(); h.puts = []; h.on = false;
    await choose('1990-01-01');
    expect(question()).toBeNull();
    expect(h.puts).toEqual([{ id: 'a1', birthDate: '1990-01-01' }]);
  });
  it('a 1 January that is already stored is not asked about', async () => {
    h.birth = '1990-01-01';
    await choose('1990-01-01');
    expect(question()).toBeNull();
    expect(h.puts).toEqual([]);
  });
});

describe('the details of the setup', () => {
  const save = async (stored: string | null, date: string) => {
    h.setup.birthDate = stored;
    await show(<SetupGate />);
    await act(async () => { fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: date } }); });
    await press(he.setup.confirmAllRight);
  };
  it('a chosen one is asked about, one that is stored is not', async () => {
    await save(null, '1990-01-01');
    expect([question(), h.puts.length]).toEqual([w.ask.replace('{year}', '1990'), 0]);
    await press(w.yes);
    expect(h.puts).toMatchObject([{ birthDate: '1990-01-01', heightCm: 175 }]);
    cleanup(); h.puts = [];
    await save('1990-01-01', '1990-01-01');
    expect([question(), h.puts.length]).toEqual([null, 1]);
  });
  it('a field that is emptied while the question is up is not saved: "yes" waits until it is filled again', async () => {
    await save(null, '1990-01-01');
    const height = (value: string) => act(async () => { fireEvent.change(screen.getByLabelText(he.setupGate.height), { target: { value } }); });
    await height('');
    const yes = screen.queryByRole('button', { name: w.yes });
    if (yes) { await act(async () => { fireEvent.click(yes); }); await flush(); }
    expect(h.puts).toEqual([]);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'נשאר 1 · שמירה' }).disabled).toBe(true);
    await height('180');
    expect(question()).toBe(w.ask.replace('{year}', '1990'));
    await press(w.yes);
    expect(h.puts).toMatchObject([{ birthDate: '1990-01-01', heightCm: 180 }]);
  });
});

describe('the academy sign-up', () => {
  const toBirth = async (y: string, m: string, d: string) => {
    await show(<Page />);
    await flush();
    for (const [label, value] of [['שם פרטי', 'Dana'], ['שם משפחה', 'Levi'], ['אימייל', 'dana@example.com']]) fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });
    fireEvent.click(screen.getAllByRole('radio')[0]);
    await press('המשך');
    expect(screen.getByText('קצת עליך')).toBeTruthy();
    for (const [label, value] of [['משקל', '70'], ['גובה', '175'], ['מקום מגורים', 'Haifa']]) fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });
    for (const [label, value] of [['יום', d], ['חודש', m], ['שנה', y]]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    await flush();
    await press('המשך');
  };
  const onBirthPage = () => !!screen.queryByLabelText('חודש');
  it('is asked on the page of the date, "yes" goes on, and it is not asked again', async () => {
    await toBirth('1990', '01', '01');
    expect(question()).toBe(w.ask.replace('{year}', '1990'));
    await press(w.yes);
    expect([onBirthPage(), question()]).toEqual([false, null]);
    await press('חזרה');
    await press('המשך');
    expect([onBirthPage(), question()]).toEqual([false, null]);
  });
  it('another date goes on, and the switch is not even read', async () => {
    await toBirth('1990', '02', '01');
    expect([onBirthPage(), question()]).toEqual([false, null]);
    expect(h.asked).not.toContain('/api/features/public');
  });
  it('switch off: goes on as before', async () => {
    h.on = false;
    await toBirth('1990', '01', '01');
    expect([onBirthPage(), question()]).toEqual([false, null]);
  });
});
