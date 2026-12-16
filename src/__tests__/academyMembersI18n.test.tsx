// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const TODAY = '2026-12-16';
const PEOPLE = {
  pending: [
    { key: 'p0', athleteId: 'p0', candidateId: 'c0', name: 'Lior Katz', appliedAt: '2026-12-16', clubMember: false, deletable: true },
    { key: 'p1', athleteId: 'p1', candidateId: 'c1', name: 'Shahar Gil', appliedAt: '2026-12-15', clubMember: true, deletable: false },
    { key: 'p2', athleteId: 'p2', candidateId: 'c2', name: 'Amit Levy', appliedAt: '2026-12-14', clubMember: false, deletable: true },
    { key: 'p5', athleteId: 'p5', candidateId: 'c5', name: 'Dor Alon', appliedAt: '2026-12-11', clubMember: false, deletable: true },
  ],
  left: [
    { athleteId: 'l1', name: 'Tal Ben', avatarUrl: null, leftOn: '2026-11-19', joinedOn: null, previousCoachId: 'guy', previousCoachName: 'Guy Ziv', monthsIn: 4 },
    { athleteId: 'l2', name: 'Gal Oren', avatarUrl: null, leftOn: null, joinedOn: null, previousCoachId: null, previousCoachName: null, monthsIn: 1 },
  ],
  addable: [],
};
let people: object = PEOPLE;

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: people, mutate: async () => {} }) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
// Their own copy is still Hebrew-only; this file is about AcademyMembers'.
vi.mock('@/components/academy/AdmitSheets', () => ({ AcceptSheet: () => null }));
vi.mock('@/components/academy/CoachAvatarStack', () => ({ CoachAvatarStack: () => null }));
vi.mock('@/components/academy/ManageMembersSheets', () => ({
  AddMemberSheet: () => null, BandSheet: () => null, ChangeCoachSheet: () => null, MemberAvatar: () => null,
  postBulk: async () => ({ ok: true }),
}));
vi.mock('@/components/ui', () => ({
  Spinner: () => null,
  SkeletonList: () => null,
  EmptyState: (p: { title: string; description: string }) => <div><p>{p.title}</p><p>{p.description}</p></div>,
  ConfirmSheet: (p: { open: boolean; title: string; description: string; confirmLabel: string; cancelLabel: string; onConfirm: () => void }) =>
    (p.open ? <div data-confirm><p>{p.title}</p><p>{p.description}</p><button onClick={p.onConfirm}>{p.confirmLabel}</button><i>{p.cancelLabel}</i></div> : null),
  Sheet: (p: { open: boolean; title: string; children: React.ReactNode }) => (p.open ? <div data-sheet><p>{p.title}</p>{p.children}</div> : null),
}));

import { AcademyMembers } from '@/components/academy/AcademyMembers';

type Props = ComponentProps<typeof AcademyMembers>;
type Locale = 'he' | 'en';

const PACK = { id: 'b3', name: 'P3', bandNumber: 3, goal: null, paceProfile: null };
const member = (athleteId: string, name: string, coaches: Array<[string, string]>, over: object = {}) => ({
  athleteId, name, email: '', avatarUrl: null, approved: true, hasWatch: true, band: PACK,
  academyCoachId: coaches[0]?.[0] ?? null, academyCoachName: coaches[0]?.[1] ?? null,
  academyCoachIds: coaches.map((c) => c[0]), academyCoachNames: coaches.map((c) => c[1]),
  academyJoinedOn: '2026-07-01', daysSinceActivity: 1, totalRuns: 60, plannedCount: 4, completedCount: 3, ...over,
});
const DANA: [string, string] = ['dana', 'Dana Levi'];
const GUY: [string, string] = ['guy', 'Guy Ziv'];
const AVI: [string, string] = ['avi', 'Avi Peretz'];
const MEMBERS = [
  member('a', 'Noa Barak', [DANA]),
  member('b', 'Omer Segev', [DANA], { daysSinceActivity: 6, band: null }),
  member('c', 'Shira Amit', [DANA], { hasWatch: false }),
  member('d', 'Eden Paz', [DANA], { daysSinceActivity: null, totalRuns: 0 }),
  member('e', 'Maya Ron', [DANA], { plannedCount: 0 }),
  member('f', 'Ben Ezra', [DANA], { plannedCount: 0, academyJoinedOn: null }),
  member('g', 'Yoav Cohen', [DANA, GUY, AVI]),
  member('h', 'Raz Kedem', [], { academyJoinedOn: '2026-12-12', plannedCount: 0 }),
  member('i', 'Adi Nir', [], { academyJoinedOn: TODAY, plannedCount: 0 }),
];

function mount(locale: Locale, over: object = {}) {
  const props = {
    data: { members: MEMBERS, coaches: [], bands: [{ ...PACK, trainees: 8 }], scope: 'academy' },
    isLoading: false, onSelectMember: () => {}, isManager: true, onChanged: () => {}, onOpenFunnel: () => {}, ...over,
  } as unknown as Props;
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyMembers {...props} />
    </NextIntlClientProvider>,
  );
  const tap = (label: string) => {
    const b = Array.from(container.querySelectorAll('button')).find((x) => x.textContent?.startsWith(label) || x.getAttribute('aria-label') === label);
    if (!b) throw new Error(`no button "${label}"`);
    fireEvent.click(b);
  };
  return { html: () => container.innerHTML, text: () => container.textContent ?? '', tap };
}

const HEBREW = /[א-ת]/;
const copy = (l: Locale) => (l === 'he' ? he : en).academyMembers;

describe('AcademyMembers copy', () => {
  beforeEach(() => {
    people = PEOPLE;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date(`${TODAY}T10:00:00Z`) });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = mount('he').html();
    for (const s of [
      'מתאמנים · <bdi dir="ltr">9</bdi>', '</span> הוספה', 'placeholder="חיפוש לפי שם"', 'aria-label="סינון לפי דבוקה"',
      'פעילים<', 'ממתינים<', 'עזבו<', 'בלי מאמן · <bdi dir="ltr">2</bdi>', '>שיבוץ מאמנים<', '>בחירה<',
      '>מאז יולי · <bdi dir="ltr">3/4</bdi> השבוע<', '>לא רץ <bdi dir="ltr">6</bdi> ימים<', '>בלי שעון מחובר<',
      '>עוד לא רץ באקדמיה<', '>מאז יולי<', '>בלי תוכנית השבוע<', '>הצטרף לפני <bdi dir="ltr">4</bdi> ימים<', '>הצטרף היום<',
      '>גם אצל ‏⁨Guy⁩ ו־⁨Avi⁩<', '>משותף<', '>בלי דבוקה<',
    ]) expect(out).toContain(s);
  });

  it('reads in English with no Hebrew left', () => {
    const out = mount('en').html();
    expect(out).not.toMatch(HEBREW);
    for (const s of [
      'Trainees · <bdi dir="ltr">9</bdi>', '>Since July · <bdi dir="ltr">3/4</bdi> this week<', '>No run for <bdi dir="ltr">6</bdi> days<',
      '>Joined <bdi dir="ltr">4</bdi> days ago<', '>Also with Guy and Avi<',
    ]) expect(out).toContain(s);
  });

  it('keeps the pending and left lists', () => {
    const p = mount('he');
    p.tap('ממתינים');
    for (const s of [
      'ממתינים לאישור · <bdi dir="ltr">4</bdi>', '>מילא טופס היום · לא חבר מועדון<', '>מילא טופס אתמול · חבר מועדון<',
      '>מילא טופס לפני יומיים · ', '>מילא טופס לפני <bdi dir="ltr">5</bdi> ימים · ', '>מהמועדון<', '>לקבל<', '>למשפך<', '״למחוק״ קיים רק',
    ]) expect(p.html()).toContain(s);
    p.tap('עזבו');
    expect(p.html()).toContain('עזב ב־<bdi dir="ltr">19.11</bdi>');
    expect(p.text()).toContain('עזב ב־19.11 · היה אצל Guy · 4 חודשים');
    expect(p.text()).toContain('עזב · חודש');
  });

  it.each(['he', 'en'] as const)('asks before taking out and deleting (%s)', (l) => {
    const c = copy(l);
    const p = mount(l);
    const seen = [];
    p.tap(c.filterByPack); seen.push(p.text()); p.tap(c.allPacks);
    p.tap(c.select); seen.push(p.text());
    p.tap('Noa'); seen.push(p.text());
    p.tap(c.takeOut); seen.push(p.text());
    p.tap('Omer'); seen.push(p.text());
    p.tap(c.takeOut); seen.push(p.text());
    p.tap(c.cancel);
    p.tap(c.filterPending);
    p.tap(c.deleteApplication); seen.push(p.text());
    p.tap(c.continue);
    act(() => { vi.advanceTimersByTime(400); });
    seen.push(p.text());
    p.tap(c.filterLeft); seen.push(p.text());
    const all = seen.join('\n');
    if (l === 'en') {
      expect(all).not.toMatch(HEBREW);
      for (const s of ['1 selected', '1 trainee', '2 trainees', 'Take Noa Barak out of the academy?', 'Take 2 trainees out of the academy?',
        "Delete Lior Katz's application?", "Lior Katz's application will be deleted for good"]) expect(all).toContain(s);
    } else {
      for (const s of ['בחרת 1', '1 מתאמנים', 'להוציא את Noa Barak מהאקדמיה?', 'להוציא 2 מתאמנים מהאקדמיה?',
        'למחוק את הבקשה של Lior Katz?', 'הבקשה של Lior Katz תימחק לגמרי, עם התשובות שלו בטופס.']) expect(all).toContain(s);
    }
  });

  it.each(['he', 'en'] as const)('says who came back, and to whom (%s)', async (l) => {
    const p = mount(l);
    p.tap(copy(l).filterLeft);
    await act(async () => { p.tap(copy(l).bringBack); });
    expect(p.text()).toContain(l === 'he' ? 'Tal Ben חזר לאקדמיה, אצל Guy Ziv' : 'Tal Ben is back in the academy, with Guy Ziv');
  });

  it('has an empty state for a manager and for a coach, in both languages', () => {
    people = { pending: [], left: [], addable: [] };
    const none = { data: { members: [], coaches: [], bands: [], scope: 'academy' } };
    expect(mount('he', none).text()).toContain('אין עדיין מתאמנים');
    cleanup();
    expect(mount('he', { ...none, isManager: false }).text()).toContain('אין לך עדיין מתאמנים');
    cleanup();
    expect(mount('en', { ...none, isManager: false }).html()).not.toMatch(HEBREW);
    cleanup();
    const p = mount('en', none);
    for (const tab of [en.academyMembers.filterPending, en.academyMembers.filterLeft]) {
      expect(p.html()).not.toMatch(HEBREW);
      p.tap(tab);
    }
    expect(p.html()).not.toMatch(HEBREW);
  });
});
