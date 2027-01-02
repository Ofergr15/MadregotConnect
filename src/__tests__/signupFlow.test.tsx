// @vitest-environment happy-dom
// The website's sign-up in the 31.12 design (`web_signup_v3`): the rules of each track, what is sent, what the club's route keeps, and
// one walk through the page. Synthetic people only; no mail leaves.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { randomUUID as uuid } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'athlete_id', 'created_at'],
    athletes: ['id', 'email', 'name', 'status', 'approved', 'is_academy', 'gender'],
    groups: ['id', 'name', 'coach_id'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
  },
  defaults: { signup_requests: () => ({ id: uuid(), created_at: new Date().toISOString() }) },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t) }) }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async () => ({ ok: true }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));

const session = vi.hoisted(() => ({ now: null as object | null }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: session.now } }) } }) }));

import { SignupFlow } from '@/components/join/SignupFlow';
import { wayOf } from '@/components/join/AfterSignup';
import { copySignupGender } from '@/lib/join/copy-gender';
import { EMPTY, academyBody, clubBody, problemsIn, raceTime, stepsOf, trackFromQuery, u21Body, type Answers } from '@/lib/join/signup-flow';
import { forgetSignupSwitches, signupFlowSwitches } from '@/lib/join/signup-flow-server';
import { addressProven, webJoinerLines } from '@/lib/join-flow/joiner';
import { cleanIntake } from '@/lib/join/intake';
import { POST } from '@/app/api/public/signup/route';

const TODAY = '2027-01-01';
const DANA: Answers = { ...EMPTY, first: 'dana', last: 'Cohen', day: '14', month: '3', year: '1994', gender: 'female', email: ' dana@example.test ', time: '2:41:20', pack: 'g2', heard: 'other', heardOther: 'friend' };
const wrong = (step: Parameters<typeof problemsIn>[0], track: Parameters<typeof problemsIn>[1], more: Partial<Answers> = {}) => problemsIn(step, track, { ...DANA, ...more }, TODAY);

describe('the rules', () => {
  it('a link names the track, and anything else leaves it to the person', () => {
    const q = (s: string) => trackFromQuery(new URLSearchParams(s));
    expect([q('onb=v2&path=club'), q('path=academy&track=teams'), q('path=academy&track=online'), q('path=u21')]).toEqual(['club', 'teams', 'online', 'u21']);
    expect([q(''), q('path=academy'), q('track=teams'), q('path=admin')]).toEqual([null, null, null, null]);
  });
  it('each track has its steps', () => {
    expect(stepsOf('club', false)).toEqual(['track', 'details', 'marathon', 'pack']);
    expect(stepsOf('club', true)[2]).toBe('fallback');
    expect(stepsOf('teams', false)).toEqual(['track', 'details', 'run', 'health']);
    expect(stepsOf('u21', false)).toEqual(['track', 'contact']);
  });
  it('the club: a Latin name, a real birth date from 16, a parent under 18, and the phone only if it is one', () => {
    expect(wrong('details', 'club')).toEqual({});
    expect(wrong('details', 'club', { gender: null })).toEqual({ gender: 'genderMissing' });
    expect(wrong('details', 'club', { first: 'דנה' })).toEqual({ first: 'nameLatin' });
    expect(wrong('details', 'club', { month: '' })).toEqual({ birth: 'birthMissing' });
    expect(wrong('details', 'club', { day: '31', month: '2' })).toEqual({ birth: 'birthNoSuchDay' });
    expect(wrong('details', 'club', { year: '2012' })).toEqual({ birth: 'birthUnder16' });
    expect(wrong('details', 'club', { year: '2009' })).toEqual({ parentPhone: 'parentMissing' });
    expect(wrong('details', 'club', { phone: '12' })).toEqual({ phone: 'phoneWrong' });
  });
  it('the academy: Hebrew is fine, and weight, height and city are asked', () => {
    expect(wrong('details', 'online', { first: 'דנה', last: 'כהן' })).toEqual({ weight: 'weightMissing', height: 'heightMissing', city: 'cityMissing' });
    expect(wrong('health', 'online', { health: 1 })).toEqual({ healthMore: 'healthMoreMissing' });
    expect(wrong('health', 'online', { health: 0 })).toEqual({});
  });
  it('a time nobody could run is asked again', () => {
    expect(raceTime('1:45', 'half')).toBeNull();
    expect(raceTime('1:45:00', 'half')).toBe(6300);
    expect(wrong('fallback', 'club', { time: '', noRace: true })).toEqual({});
  });
});

describe('what is sent', () => {
  it('the club: "not sure" sends no pack', () => {
    expect(clubBody(DANA, TODAY)).toMatchObject({ email: 'dana@example.test', groupId: 'g2', fullName: 'Dana Cohen', intake: { bestDistance: 'marathon', bestSeconds: 9680, heardWho: 'friend' }, personal: { birthDate: '1994-03-14', gender: 'female' } });
    expect(clubBody({ ...DANA, pack: 'unsure' }, TODAY)).not.toHaveProperty('groupId');
  });
  it('the academy: the words its own form stores', () => {
    expect(academyBody('teams', { ...DANA, dist: 'half', time: '1:45:00', health: 2, healthMore: 'x', heard: 'saw-us' }).intake).toMatchObject({
      focus: 'שילוב של תכנית און ליין עם מפגשים פיזיים', gender: 'אישה', birthDate: '1994-03-14', achievements: 'חצי מרתון 1:45:00 (בשנה האחרונה)', medicalHistory: 'נוטל תרופות באופן קבוע', medicalDetails: 'x', hearAbout: 'אחר', hearAboutOther: 'ראו אותנו רצים',
    });
  });
  it('U21: the four details alone', () => {
    expect(Object.keys(u21Body({ ...DANA, fullName: 'Noga', phone: '0501112222' }, TODAY))).toEqual(['fullName', 'birthDate', 'phone']);
    expect(u21Body({ ...DANA, year: '2010', parentPhone: '0503334444' }, TODAY)).toMatchObject({ parentPhone: '0503334444' });
  });
});

describe('the club\'s route', () => {
  let ip = 0;
  const send = async (body: object) => { const r = await POST(new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': `10.9.0.${++ip}` }, body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
  const row = () => db.tables.signup_requests.at(-1) as { id: string; intake: unknown };
  beforeEach(() => { db.tables.signup_requests.length = 0; db.tables.athletes.length = 0; vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); });

  it('keeps the birth date apart, proves nothing by it, and tells whoever approves the age and the parent', async () => {
    const year = String(new Date(Date.now() + 2 * 3_600_000).getUTCFullYear() - 17);
    expect((await send(clubBody({ ...DANA, year, month: '1', day: '1', parentPhone: '050-3334444' }, `${new Date(Date.now() + 2 * 3_600_000).getUTCFullYear()}-06-01`))).json).toMatchObject({ ok: true, state: 'new' });
    expect(cleanIntake(row().intake)).toMatchObject({ bestSeconds: 9680 });
    expect(JSON.stringify(cleanIntake(row().intake))).not.toContain(year);
    expect(addressProven(row().intake, 'dana@example.test')).toBe(false);
    expect(webJoinerLines(row().intake)).toEqual(['גיל 17', 'נייד של הורה: 050-3334444']);
  });
  it('refuses an age under 16, and a form with none of it is as before', async () => {
    expect(await send({ ...clubBody(DANA, TODAY), personal: { birthDate: '2020-01-01' } })).toEqual({ status: 400, json: { error: 'no-program', code: 'no-program' } });
    expect(db.tables.signup_requests).toEqual([]);
    const { personal: _p, ...old } = clubBody(DANA, TODAY);
    await send(old);
    expect(row().intake).not.toHaveProperty('joiner');
    expect(webJoinerLines(row().intake)).toEqual([]);
  });
  it('the gender goes onto the account only while it has none', async () => {
    await send(clubBody(DANA, TODAY));
    db.tables.athletes.push({ id: 'a1', gender: null }, { id: 'a2', gender: 'male' });
    await copySignupGender(db.client as never, row().id, 'a1');
    await copySignupGender(db.client as never, row().id, 'a2');
    expect(db.tables.athletes.map((x) => (x as { gender: string }).gender)).toEqual(['female', 'male']);
  });
});

describe('the switch', () => {
  it('is on, a club row that is off brings the old form back within half a minute, and U21 stays closed', async () => {
    forgetSignupSwitches();
    expect(await signupFlowSwitches(0)).toEqual({ on: true, u21: false });
    db.tables.feature_enablements.push({ feature: 'web_signup_v3', scope_type: 'club', scope_id: '*', enabled: false });
    expect((await signupFlowSwitches(1_000)).on).toBe(true);
    expect(await signupFlowSwitches(40_000)).toEqual({ on: false, u21: false });
  });
  it('a read that fails never brings the old form back', async () => {
    forgetSignupSwitches();
    const real = db.client;
    db.client = { from: () => { throw new Error('down'); } } as never;
    try { expect(await signupFlowSwitches(0)).toEqual({ on: true, u21: true }); } finally { db.client = real; }
  });
});

describe('the page', () => {
  const w = he.signupFlow;
  let posts: Array<[string, unknown]>;
  beforeEach(() => {
    posts = []; sessionStorage.clear(); window.history.replaceState(null, ''); window.scrollTo = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { posts.push([url, JSON.parse(String(init.body))]); return new Response(JSON.stringify({ ok: true, success: true, state: 'new' })); }
      return new Response(JSON.stringify(url.includes('groups') ? { groups: [0, 1, 2, 3].map((index) => ({ id: `g${index}`, name: 'P', index, marathonGoal: 'SUB 2:50' })) } : { canRegister: true }));
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const show = (track: Parameters<typeof SignupFlow>[0]['initialTrack'], u21 = false) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><SignupFlow initialTrack={track} u21={u21} /></NextIntlClientProvider>);
  const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
  const birth = (y: string) => { type(w.day, '14'); type(w.month, '3'); type(w.year, y); };

  it('U21 is offered only while its own form is open', () => {
    show(null); expect(screen.queryByText('UNDER 21')).toBeNull(); cleanup();
    show('u21'); expect(screen.getByText('MADREGOT CLUB')).toBeTruthy(); cleanup();
    show(null, true); expect(screen.getByText('UNDER 21')).toBeTruthy();
  });

  it('the club from the first tap to "we got it", with a fourth pack once the club has one', async () => {
    show(null);
    fireEvent.click(screen.getByText('MADREGOT CLUB'));
    press(w.next);
    expect(screen.getByRole('alert').textContent).toBe('חסרים 5 פרטים');
    press(w.female); type(/שם פרטי/, 'Dana'); type(/שם משפחה/, 'Cohen'); birth('1994'); type(/אימייל/, 'dana@example.test');
    press(w.next);
    type(w.marathonLabel, '24120');
    press(w.next);
    await waitFor(() => expect(screen.getByText('דבוקה 4')).toBeTruthy());
    expect(document.body.textContent).toContain('2:32–2:34');
    fireEvent.click(screen.getByText('דבוקה 2'));
    press(w.send);
    await waitFor(() => expect(screen.getByText(w.end.new.title)).toBeTruthy());
    expect(posts).toEqual([['/api/public/signup', expect.objectContaining({ groupId: 'g1', email: 'dana@example.test' })]]);
    expect(sessionStorage.getItem('signup-flow-draft')).toBeNull();
    // What comes next, and the guide behind one button. Neither has a download before the approval.
    expect(screen.getByTestId('signup-next').textContent).toContain(w.after.waitTitle);
    press(w.after.open);
    expect(screen.getByTestId('signup-guide').textContent).toContain(w.after.guideWhen);
    expect(screen.getByTestId('signup-guide').querySelector('a')).toBeNull();
    fireEvent.popState(window);
    await waitFor(() => expect(screen.getByText(w.end.new.title)).toBeTruthy());
  });

  it('keeps no health answer and no body number in the tab', () => {
    show('online');
    type(/שם פרטי/, 'דנה'); type(/משקל/, '62');
    const kept = sessionStorage.getItem('signup-flow-draft') ?? '';
    expect(kept).toContain('דנה');
    expect(kept).not.toMatch(/62|health|weight|history/);
  });

  it('a send that failed says so and keeps what was typed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => new Response('{}', { status: init?.method === 'POST' ? 500 : 200 })));
    show('u21', true);
    type(/שם מלא/, 'Noga Levi'); birth('1995'); type(/נייד/, '0501112222');
    press(w.sendDetails);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(w.failure.failed));
    expect((screen.getByLabelText(/שם מלא/) as HTMLInputElement).value).toBe('Noga Levi');
    expect(sessionStorage.getItem('signup-flow-draft')).toBeNull();
  });
});

describe('the way in that is shown after the form', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1', ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131', PC = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131';
  afterEach(() => vi.restoreAllMocks());
  it.each([
    [IPHONE, 30, false, 'iphone'], [IPHONE, null, false, 'iphone'], [ANDROID, 30, false, 'android'], [PC, 30, false, 'computer'],
    [IPHONE, 20, false, 'site'], [ANDROID, 20, false, 'site'], [PC, 20, false, 'site'],
    [ANDROID, 30, true, 'installed'], [ANDROID, 20, true, 'installed'], [IPHONE, 20, true, 'installed'], [IPHONE, 30, true, 'iphoneIcon'],
  ] as const)('%s, %s years, in the icon %s: %s', (ua, age, icon, way) => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: icon } as MediaQueryList);
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
    expect(wayOf(age)).toBe(way);
  });
});

describe('the form opened where a member is signed in, as the installed site does with a link', () => {
  const draw = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><SignupFlow initialTrack={null} u21 /></NextIntlClientProvider>);
  beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, ''); localStorage.setItem('athlete_id', 'a1'); localStorage.setItem('athlete_name', 'Dana Cohen'); vi.stubGlobal('fetch', vi.fn(async () => new Response('{}'))); });
  afterEach(() => { cleanup(); localStorage.clear(); session.now = null; vi.unstubAllGlobals(); });
  it('says so first, and the form is one tap away', async () => {
    session.now = {};
    draw();
    await waitFor(() => expect(screen.getByText(he.accountChoice.signupForm)).toBeTruthy());
    expect(document.body.textContent).toContain('Dana Cohen');
    expect(screen.queryByText('MADREGOT CLUB')).toBeNull();
    fireEvent.click(screen.getByText(he.accountChoice.signupForm));
    expect(screen.getByText('MADREGOT CLUB')).toBeTruthy();
  });
  it('a name left behind with no session: the form, as for everybody', async () => {
    draw();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('MADREGOT CLUB')).toBeTruthy();
  });
});
