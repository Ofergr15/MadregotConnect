// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
// Plain stand-ins so the copy each one is handed is visible in the DOM.
vi.mock('@/components/ui', () => ({
  Spinner: () => <span>spin</span>,
  Switch: ({ ariaLabel }: { ariaLabel: string }) => <input type="checkbox" aria-label={ariaLabel} readOnly />,
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));
vi.mock('@/components/academy/CoachesPicker', () => ({
  CoachesPicker: ({ coaches, onChange }: { coaches: { coachId: string; coachName: string }[]; onChange: (ids: string[]) => void }) => (
    <ul>{coaches.map((c) => <li key={c.coachId}><button type="button" onClick={() => onChange([c.coachId])}>{c.coachName}</button></li>)}</ul>
  ),
}));
vi.mock('@/components/academy/MoveInPanel', () => ({ MoveInPanel: () => <div>move-in</div> }));

import {
  AddMemberSheet, AddTraineesToCoachSheet, BandSheet, ChangeCoachSheet,
} from '@/components/academy/ManageMembersSheets';

type Locale = 'he' | 'en';
const html = () => document.body.innerHTML;
const text = () => document.body.textContent ?? '';
const HEBREW = /[א-ת]/;
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;

async function mount(locale: Locale, node: React.ReactNode) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        {node}
      </NextIntlClientProvider>,
    );
  });
}

const member = (id: string, name: string, coachIds: string[] = [], coachNames: string[] = []) => ({
  athleteId: id, name, avatarUrl: null, approved: true, status: 'active',
  academyCoachId: coachIds[0] ?? null, academyCoachName: coachNames[0] ?? null,
  academyCoachIds: coachIds, academyCoachNames: coachNames,
}) as any;

const coaches = [
  { coachId: 'k1', coachName: 'Dana Levi', trainees: 2 },
  { coachId: 'k2', coachName: 'Guy Ziv', trainees: 1 },
] as any[];
const bands = [{ id: 'b1', name: 'Fast', trainees: 3 }, { id: 'b2', name: 'Easy', trainees: 1 }] as any[];
const addable = [{ athleteId: 'a1', name: 'Noa Bar', avatarUrl: null, createdAt: '2023-05-01T00:00:00Z', groupName: 'G1' }];

const noop = () => {};

function stubFetch(reply: object, status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(reply), { status })));
}

describe('ManageMembersSheets copy', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reads the coach sheet for one trainee in Hebrew', async () => {
    await mount('he', <ChangeCoachSheet open onOpenChange={noop} members={[member('m1', 'Noa', ['k1'], ['Dana'])]} coaches={coaches} onDone={noop} />);
    for (const s of [
      '<h2>שיבוץ מאמנים · Noa</h2>', 'אפשר לבחור אחד או יותר. כולם שווים. היום: ', '>להודיע<',
      'למתאמן ולמאמנים שנוספו או הוסרו', 'aria-label="להודיע"',
      'שיחה אחת למתאמן ולכל המאמנים שלו. מאמן שנוסף רואה את כל ההיסטוריה, והדבוקה והקצב לא משתנים.',
      'לשמור · מאמן אחד',
    ]) expect(html()).toContain(s);
  });

  it('reads the coach sheet for many trainees in Hebrew, and the no-schema error', async () => {
    stubFetch({ code: 'no_schema' }, 409);
    await mount('he', <ChangeCoachSheet open onOpenChange={noop} members={[member('m1', 'Noa Bar', ['k1'], ['Dana']), member('m2', 'Avi Cohen')]} coaches={coaches} onDone={noop} />);
    for (const s of [
      '<h2>שיבוץ מאמנים · 2 מתאמנים</h2>', 'aria-label="איך לשבץ"', '>להעביר<', '>להוסיף מאמן<',
      'להעביר: המאמנים שיש להם היום יורדים, ונשארים רק אלה שמסמנים.', 'לכל מתאמן, ולכל מאמן בהודעה אחת', 'בוחרים מאמן',
    ]) expect(html()).toContain(s);
    await act(async () => { fireEvent.click(button('Guy Ziv')); });
    expect(text()).toContain('להעביר 2 מתאמנים ל־Guy');
    await act(async () => { fireEvent.click(button('להעביר 2')); });
    expect(text()).toContain('כמה מאמנים למתאמן יעבדו אחרי עדכון מסד הנתונים. בינתיים אפשר מאמן אחד.');
  });

  it('reads the add-trainees sheet in Hebrew', async () => {
    await mount('he', <AddTraineesToCoachSheet coach={{ id: 'k2', name: 'Guy Ziv' }} onOpenChange={noop}
      members={[member('m1', 'Noa', ['k1'], ['Dana Levi']), member('m2', 'Avi')]} onDone={noop} />);
    for (const s of [
      '<h2>להוסיף מתאמנים ל־Guy Ziv</h2>', 'המאמנים שכבר יש להם נשארים. Guy מצטרף אליהם.', 'placeholder="חיפוש מתאמן"',
      'בלי מאמן', 'בוחרים מתאמנים',
    ]) expect(html()).toContain(s);
    expect(text()).toContain('אצל ');
    await act(async () => { fireEvent.click(button('Avi')); });
    expect(text()).toContain('להוסיף מתאמן אחד ל־Guy');
  });

  it('reads the band sheet in Hebrew', async () => {
    await mount('he', <BandSheet open onOpenChange={noop} members={[member('m1', 'Noa'), member('m2', 'Avi')]} bands={bands} onDone={noop} />);
    for (const s of ['<h2>דבוקה ל־2 מתאמנים</h2>', '>בלי דבוקה<', 'התאמת קצב אישית, למי שיש, נשארת כמו שהיא.', '3 מתאמנים', 'מתאמן אחד'])
      expect(html()).toContain(s);
    await act(async () => { fireEvent.click(button('Fast')); });
    expect(text()).toContain('לשבץ ב־Fast');
    await act(async () => { fireEvent.click(button('בלי דבוקה')); });
    expect(text()).toContain('להוריד את הדבוקה');
  });

  it('reads the add sheet in Hebrew, then adds a club member', async () => {
    stubFetch({ failed: 0 });
    await mount('he', <AddMemberSheet open onOpenChange={noop} addable={addable} coaches={coaches} bands={bands} onDone={noop} />);
    for (const s of [
      '<h2>הוספה לאקדמיה</h2>', 'חבר מועדון', 'מישהו חדש', 'כבר מתאמנים', 'placeholder="חיפוש במועדון"', 'איך מתחילים',
      '>מאמנים<', '>שיבוץ מאמנים<', '>דבוקה<', '>בלי דבוקה<', '>שלב<', '>ישר כמתאמן<', '>שינוי<',
      '״ישר כמתאמן״ מדלג על המשפך, ושולח לו ולמאמנים הודעה. או ״כמועמד״ כדי לעבור שיחה וטסט קודם.', 'לבחור מהרשימה',
    ]) expect(html()).toContain(s);
    expect(text()).toContain('במועדון מאז 2023');
    await act(async () => { fireEvent.click(button('Noa Bar')); });
    expect(text()).toContain('להוסיף את Noa');
    await act(async () => { fireEvent.click(button('להוסיף את Noa')); });
    expect(text()).toContain('Noa Bar באקדמיה, אצל Guy Ziv');
  });

  it('reads the new-person form in Hebrew', async () => {
    await mount('he', <AddMemberSheet open onOpenChange={noop} addable={addable} coaches={coaches} bands={bands} onDone={noop} />);
    await act(async () => { fireEvent.click(button('מישהו חדש')); });
    for (const s of ['>שם<', 'placeholder="שם מלא"', '>טלפון<', 'מייל (לא חובה)', 'ליצור קישור לטופס',
      'נפתח לו כרטיס במשפך, ומקבלים קישור אישי לטופס לשלוח בוואטסאפ או במייל. כשימלא, יופיע ב״ממתינים״.'])
      expect(html()).toContain(s);
  });

  it('has no Hebrew left in English', async () => {
    await mount('en', <ChangeCoachSheet open onOpenChange={noop} members={[member('m1', 'Noa', ['k1', 'k2'], ['Dana', 'Guy'])]} coaches={coaches} onDone={noop} />);
    expect(html()).toContain('<h2>Assign coaches · Noa</h2>');
    expect(text()).toContain('Save · 2 coaches');
    expect(text()).toContain('Today: \u2068Dana\u2069 and \u2068Guy\u2069');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    stubFetch({ failed: 2 });
    await mount('en', <ChangeCoachSheet open onOpenChange={noop} members={[member('m1', 'Noa Bar', ['k1'], ['Dana']), member('m2', 'Avi Cohen')]} coaches={coaches} onDone={noop} />);
    await act(async () => { fireEvent.click(button('Guy Ziv')); });
    expect(text()).toContain('Move 2 trainees to Guy');
    await act(async () => { fireEvent.click(button('Move 2')); });
    expect(text()).toContain('2 were not updated');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    await mount('en', <AddTraineesToCoachSheet coach={{ id: 'k2', name: 'Guy Ziv' }} onOpenChange={noop}
      members={[member('m1', 'Noa', ['k1'], ['Dana Levi']), member('m2', 'Avi')]} onDone={noop} />);
    expect(html()).toContain('<h2>Add trainees to Guy Ziv</h2>');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    await mount('en', <BandSheet open onOpenChange={noop} members={[member('m1', 'Noa')]} bands={bands} onDone={noop} />);
    expect(html()).toContain('<h2>Pack for Noa</h2>');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    stubFetch({ failed: 0 });
    await mount('en', <AddMemberSheet open onOpenChange={noop} addable={addable} coaches={coaches} bands={bands} onDone={noop} />);
    expect(text()).toContain('In the club since 2023');
    await act(async () => { fireEvent.click(button('Noa Bar')); });
    await act(async () => { fireEvent.click(button('Add Noa')); });
    expect(text()).toContain('Noa Bar is in the academy, coached by Guy Ziv');
    expect(html()).not.toMatch(HEBREW);
    await act(async () => { fireEvent.click(button('Someone new')); });
    expect(text()).toContain('Create a form link');
    expect(html()).not.toMatch(HEBREW);
  });
});
