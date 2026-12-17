import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { AcademyCoachSummary, AcademyMember } from '@/components/academy/types';
import type { Suggestion } from '@/lib/academy/suggestions';

vi.mock('@/components/ui', () => ({
  Sheet: ({ title, children }: { title: string; children: React.ReactNode }) => <div><h2>{title}</h2>{children}</div>,
  Spinner: () => <span />,
}));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined }) }));
vi.mock('@/components/academy/ManageMembersSheets', () => ({ CoachAssignPanel: () => <div /> }));

import { PeopleSearchSheet, QuickActionSheet, SuggestionSheet } from '@/components/academy/AcademyQuickSheets';

const HEBREW = /[֐-׿]/;
const noop = () => {};
const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

const member = (athleteId: string, name: string, coach?: string) => ({
  athleteId, name, approved: true, academyCoachId: coach ?? null, academyCoachIds: coach ? [coach] : [],
  academyCoachName: coach ? 'Dana Levi' : null, academyCoachNames: coach ? ['Dana Levi'] : [], band: null,
}) as unknown as AcademyMember;
const coachRow = (coachId: string, coachName: string, trainees: number) => ({ coachId, coachName, trainees }) as unknown as AcademyCoachSummary;

const members = [member('a1', 'Amit Cohen', 'c1'), member('a2', 'Noa Bar')];
const coaches = [coachRow('c1', 'Dana Levi', 0), coachRow('c2', 'Guy Mor', 3)];

describe('AcademyQuickSheets copy', () => {
  it('the quick action menu, in both languages', () => {
    const node = <QuickActionSheet open onOpenChange={noop} members={members} coaches={coaches} capacity={8}
      onDone={noop} onAddTrainee={noop} onNewCoach={noop} onInvite={noop} />;
    const heOut = html('he', node);
    for (const s of ['מה לעשות?', 'אפשר גם לחפש שם ולבחור פעולה', 'שיבוץ מאמנים', 'מאמן אחד או כמה, לאחד או לכמה', 'קישור בוואטסאפ']) expect(heOut).toContain(s);
    const enOut = html('en', node);
    for (const s of ['What do you want to do?', 'Assign coaches', 'Invite to the form']) expect(enOut).toContain(s);
    expect(enOut).not.toMatch(HEBREW);
  });

  it('a pair suggestion keeps its numbers LTR-isolated and joins names', () => {
    const s: Suggestion = {
      key: 'k', kind: 'pair', title: '', sub: '', primary: '', coachId: 'c2',
      people: [{ id: 'a1', name: 'Amit Cohen' }, { id: 'a2', name: 'Noa Bar' }],
    };
    const node = <SuggestionSheet suggestion={s} onOpenChange={noop} members={members} coaches={coaches} capacity={8}
      onDone={noop} onOpenMember={noop} onOpenThread={noop} onOpenDispatch={noop} onSnooze={noop} onDismiss={noop} />;
    const heOut = html('he', node);
    for (const s2 of [
      'שיבוץ ל־Amit ול־Noa',
      'ההצעה: Guy Mor, הפנוי ביותר (<bdi dir="ltr">3</bdi> מתוך <bdi dir="ltr">8</bdi>)',
      'לשבץ כל אחד בנפרד', 'לפתוח את Noa Bar', 'דבוקה עוד לא נקבעה', 'להזכיר לי מחר', 'לא להציע את זה שוב',
    ]) expect(heOut).toContain(s2);
    const enOut = html('en', node);
    for (const s2 of ['Assigning Amit and Noa', '(<bdi dir="ltr">3</bdi> of <bdi dir="ltr">8</bdi>)', 'Open Noa Bar', 'Remind me tomorrow']) expect(enOut).toContain(s2);
    expect(enOut).not.toMatch(HEBREW);
  });

  it('write and resend suggestions', () => {
    const write: Suggestion = { key: 'w', kind: 'write', title: '', sub: 'x', primary: '', people: [{ id: 'a2', name: 'Noa Bar' }] };
    const resend: Suggestion = { key: 'r', kind: 'resend', title: '', sub: 'x', primary: '', people: [] };
    const props = { onOpenChange: noop, members, coaches, capacity: 8, onDone: noop, onOpenMember: noop, onOpenThread: noop, onOpenDispatch: noop, onSnooze: noop, onDismiss: noop };
    expect(html('he', <SuggestionSheet suggestion={write} {...props} />)).toContain('שיחה עם Noa');
    expect(html('en', <SuggestionSheet suggestion={write} {...props} />)).toContain('Conversation with Noa');
    expect(html('he', <SuggestionSheet suggestion={resend} {...props} />)).toContain('אימונים שלא הגיעו לשעון');
    expect(html('en', <SuggestionSheet suggestion={resend} {...props} />)).toContain('Workouts that didn&#x27;t reach the watch');
  });

  it('people search: groups and coach counts in both languages', () => {
    const node = <PeopleSearchSheet open onOpenChange={noop} members={members} coaches={coaches} isManager onPick={noop} />;
    const heOut = html('he', node);
    for (const s of ['מתאמן, מועמד או מאמן', '>מתאמנים<', '>מאמנים<', '>אין מתאמנים<', '>3 מתאמנים<', '>בלי מאמן<', 'אצל ']) expect(heOut).toContain(s);
    const enOut = html('en', node);
    for (const s of ['Trainee, candidate or coach', '>Trainees<', '>Coaches<', '>No trainees<', '>3 trainees<', '>No coach<', 'With ']) expect(enOut).toContain(s);
    expect(enOut).not.toMatch(HEBREW);
  });
});
