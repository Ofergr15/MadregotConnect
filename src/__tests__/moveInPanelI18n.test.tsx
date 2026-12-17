// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { AddableMember } from '@/lib/academy/manage';
import type { AcademyBand, AcademyCoachSummary } from '@/components/academy/types';

vi.mock('@/components/ui', () => ({ Spinner: () => <span /> }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined }) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/components/academy/CoachesPicker', () => ({ CoachesPicker: () => <div /> }));
vi.mock('@/components/academy/InviteMailFailed', () => ({ InviteMailFailed: () => <div /> }));

import { MoveInPanel } from '@/components/academy/MoveInPanel';

type Locale = 'he' | 'en';
const HEBREW = /[א-ת]/;
const html = () => document.body.innerHTML;
const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;
const click = async (label: string) => { await act(async () => { fireEvent.click(button(label)); }); };
const type = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };

const addable = [
  { athleteId: 'a1', name: 'Amit Cohen', avatarUrl: null, createdAt: null, groupName: 'Pack 1', openCard: true, hasWatch: false },
  { athleteId: 'a2', name: 'Noa Bar', avatarUrl: null, createdAt: null, groupName: null, wasAcademy: true, isStaff: true },
  { athleteId: 'a3', name: 'Guy Mor', avatarUrl: null, createdAt: null, groupName: null, hasWatch: true },
] as AddableMember[];
const coaches = [{ coachId: 'c1', coachName: 'Dana Levi', trainees: 2 }] as unknown as AcademyCoachSummary[];
const bands = [] as AcademyBand[];

const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const fetchMock = vi.fn();

async function mount(locale: Locale, list: AddableMember[] = addable) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <MoveInPanel addable={list} coaches={coaches} bands={bands} onDone={() => {}} />
      </NextIntlClientProvider>,
    );
  });
}

describe('MoveInPanel copy', () => {
  beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('the club list, the move and its result read in Hebrew as before', async () => {
    await mount('he');
    for (const s of [
      'מהמועדון', 'עוד לא באפליקציה', 'מי שכבר מתאמן איתנו ועובר לאפליקציה: בלי טופס, בלי שיחות, ישר כמתאמן.',
      'placeholder="חיפוש במועדון"', 'aria-label="חיפוש במועדון"', 'בלי דבוקה',
      'יש לו כרטיס במשפך · ייסגר כמתאמן קיים', 'היה באקדמיה · יחזור למאמן הקודם', '>בלי שעון מחובר<',
      'צוות · יראה את מרכז האקדמיה, לא את מסך המתאמן', 'איך מתחילים', 'מאמנים', 'המאמן הקודם / בלי', 'שיבוץ',
      'דבוקה באקדמיה', 'לפי הטסט', 'שינוי', 'מתאמנים אצלנו מאז', 'לבחור מהרשימה',
    ]) expect(html()).toContain(s);

    await click('Amit Cohen');
    expect(text()).toContain('להעביר את Amit לאקדמיה');
    await click('Noa Bar');
    await click('Guy Mor');
    expect(text()).toContain('לכל ה־3 · אפשר לשנות לכל אחד אחר כך');
    expect(text()).toContain('להעביר 3 לאקדמיה');

    fetchMock.mockResolvedValueOnce(respond(200, { results: [
      { athleteId: 'a1', ok: true }, { athleteId: 'a2', ok: false, error: 'pairing_failed' }, { athleteId: 'a3', ok: true },
    ] }));
    await click('להעביר 3 לאקדמיה');
    for (const s of [
      '2 עברו לאקדמיה',
      'כל אחד קיבל ״האקדמיה עוברת לאפליקציה״, וכל מאמן שקיבל מתאמנים — הודעה אחת. השעון שלהם לא משתנה עד שבוע אישי ראשון.',
      'בלי שעון מחובר · בלי שעון אין לאן לשלוח שבוע', 'נכנס, אבל המאמנים לא נשמרו', 'הבא: טסט, דבוקה ומאמן — ב״השלמת פרטים״',
    ]) expect(text()).toContain(s);

    fetchMock.mockResolvedValueOnce(respond(200, { results: [] }));
    await click('ביטול ההעברה');
    expect(text()).toContain('ההעברה בוטלה');
    expect(text()).toContain('הכל חזר כמו שהיה. ההודעה שכבר נשלחה להם לא נמחקת.');
  });

  it('one moved, an unknown row error and a failed request', async () => {
    await mount('he');
    await click('Guy Mor');
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await click('להעביר את Guy לאקדמיה');
    expect(text()).toContain('ההעברה נכשלה');

    fetchMock.mockResolvedValueOnce(respond(200, { results: [{ athleteId: 'a3', ok: true }, { athleteId: 'a1', ok: false, error: 'weird' }] }));
    await click('להעביר את Guy לאקדמיה');
    expect(text()).toContain('אחד עבר לאקדמיה');
    expect(text()).toContain('לא הועבר');
  });

  it('the empty list, in both languages', async () => {
    await mount('he', []);
    expect(text()).toContain('כל חברי המועדון כבר באקדמיה');
    cleanup();
    await mount('en', []);
    expect(text()).toContain('Every club member is already in the academy');
  });

  it('the invitation reads in Hebrew as before', async () => {
    await mount('he');
    await click('עוד לא באפליקציה');
    for (const s of ['>שם<', 'placeholder="שם מלא"', '>מייל<', 'ההתחברות לאפליקציה היא עם המייל — בלי מייל אי אפשר להזמין.',
      'טלפון (לוואטסאפ)', 'מה שכבר ידוע', '>בלי<', 'הדבוקה וסוג הליווי — אצל המאמן, בטופס ההתאמה, אחרי שהמתאמן מילא את הפרטים.',
      'לשלוח טופס פרטים']) expect(html()).toContain(s);
    expect(text()).not.toContain('דבוקה באקדמיה');

    const [name, email] = Array.from(document.querySelectorAll('input'));
    await type(name, 'Noa Bar');
    expect(html()).toContain('כבר יש במועדון <bdi dir="auto">Noa Bar</bdi>');
    expect(text()).toContain('אם זה אותו אדם, מעבירים אותו מהמועדון — הזמנה תפתח לו חשבון שני.');
    expect(text()).toContain('להעביר אותו מהמועדון');
    await type(name, 'Yael Tal');
    await type(email, 'yael@example.com');
    expect(text()).toContain('לשלוח לYael טופס פרטים');

    fetchMock.mockResolvedValueOnce(respond(409, { error: 'already_in_app', name: 'Yael Tal' }));
    await click('לשלוח לYael טופס פרטים');
    expect(text()).toContain('Yael Tal כבר באפליקציה — מעבירים מהלשונית "מהמועדון".');

    fetchMock.mockResolvedValueOnce(respond(200, { url: 'https://x.test/f/1', emailed: true }));
    await click('לשלוח לYael טופס פרטים');
    for (const s of [
      'טופס הפרטים של <bdi dir="auto">Yael</bdi> נשלח',
      '📧 נשלח מייל ל־<bdi dir="ltr">yael@example.com</bdi> עם הקישור לטופס.',
      'כשימלא — תקבל התראה, והכרטיס יחכה לאישור במשפך (המאמן כבר נבחר). אחרי האישור יוצא אליו מייל ההתקנה.',
      'וואטסאפ', 'העתקת ההודעה', 'מופיע במשפך, בשלב ״טופס נשלח״, עד שימלא.',
    ]) expect(html()).toContain(s);
    const wa = decodeURIComponent(document.querySelector('a')!.getAttribute('href')!);
    expect(wa).toContain('היי Yael 👋 האקדמיה של מדרגות עוברת לאפליקציה. לפני זה — כמה פרטים עליך, 3 דקות:\nhttps://x.test/f/1\nאחרי שנעבור עליהם יגיע אליך מייל עם הקישור לאפליקציה.');
  });

  it('an invitation whose email did not go out', async () => {
    await mount('he');
    await click('עוד לא באפליקציה');
    const [name, email] = Array.from(document.querySelectorAll('input'));
    await type(name, 'Yael Tal');
    await type(email, 'yael@example.com');
    fetchMock.mockResolvedValueOnce(respond(200, { url: 'https://x.test/f/1', emailed: false }));
    await click('לשלוח לYael טופס פרטים');
    expect(html()).toContain('ההזמנה של <bdi dir="auto">Yael</bdi> נוצרה — המייל לא נשלח');
    expect(text()).toContain('אפשר לשלוח שוב, או את הקישור בוואטסאפ.');
  });

  it('has no Hebrew of its own left in English', async () => {
    await mount('en');
    for (const s of ['From the club', 'Not in the app yet', 'Search the club', 'No pack', 'Has a card in the funnel',
      'How they start', 'Previous coach / none', 'Academy pack', 'Training with us since', 'Pick from the list']) expect(html()).toContain(s);
    expect(text()).not.toMatch(HEBREW);

    await click('Amit Cohen');
    expect(text()).toContain('Move Amit to the academy');
    await click('Guy Mor');
    expect(text()).toContain('For all 2 · you can change each one later');
    fetchMock.mockResolvedValueOnce(respond(200, { results: [{ athleteId: 'a1', ok: true }, { athleteId: 'a3', ok: false, error: 'not_club_member' }] }));
    await click('Move 2 to the academy');
    expect(text()).toContain('One moved to the academy');
    expect(text()).toContain('No watch connected · without a watch');
    expect(text()).toContain('Not an approved club member yet');
    expect(text()).toContain('Undo the move');
    expect(text()).not.toMatch(HEBREW);
    cleanup();

    await mount('en');
    await click('Not in the app yet');
    const [name, email] = Array.from(document.querySelectorAll('input'));
    await type(name, 'Yael Tal');
    await type(email, 'yael@example.com');
    expect(text()).toContain('Send Yael a details form');
    expect(text()).not.toMatch(HEBREW);
    fetchMock.mockResolvedValueOnce(respond(200, { url: 'https://x.test/f/1', emailed: true }));
    await click('Send Yael a details form');
    expect(html()).toContain('<bdi dir="auto">Yael</bdi>\'s details form was sent');
    expect(html()).toContain('<bdi dir="ltr">yael@example.com</bdi>');
    expect(text()).not.toMatch(HEBREW);
    expect(decodeURIComponent(document.querySelector('a')!.getAttribute('href')!)).toContain('Hi Yael 👋 The Madregot academy is moving to the app.');
  });
});
