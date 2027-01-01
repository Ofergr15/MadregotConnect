// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined }) }));

import { CandidateTimelineView, FunnelBoardView, NowCard, StageLine } from '@/components/academy/CandidateFunnel';
import { buildFunnel, candidateTimeline, placeCandidate } from '@/lib/academy/funnel';

const now = '2026-10-20T09:00:00Z';
const candidates = [
  { id: 'c1', name: 'Dana Levi', source: 'form', createdAt: '2026-10-14T09:00:00Z' },
  { id: 'c2', name: 'Noa Bar', source: 'instagram', createdAt: now },
  { id: 'c3', name: 'Tal Gil', source: 'instagram', createdAt: '2026-10-01T09:00:00Z', archivedAt: '2026-10-05T09:00:00Z' },
];
const events = [{ candidateId: 'c1', stage: 'form', occurredAt: '2026-10-14T09:00:00Z' }];

const show = (locale: 'he' | 'en', ui: React.ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {ui}
    </NextIntlClientProvider>,
  ).container;

const board = () => buildFunnel({ candidates, events, now });
const dana = () => placeCandidate(candidates[0], events, now);

afterEach(() => cleanup());

describe('CandidateFunnel copy', () => {
  it('keeps he and en keys in step', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) =>
      v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);
    expect(keys(en.candidateFunnel).sort()).toEqual(keys(he.candidateFunnel).sort());
  });

  it('the board reads in Hebrew as before the strings moved', () => {
    const text = show('he', <FunnelBoardView board={board()} onOpen={() => {}} onAdd={() => {}} onOpenRegistrations={() => {}} />).textContent;
    expect(text).toContain('2 מועמדים');
    expect(text).toContain('אחד תקוע');
    expect(text).toContain('מועמד חדש');
    expect(text).toContain('טפסי הרשמה');
    expect(text).toContain('ממתין לשיחת אפיון · יוסי');
    expect(text).toContain('טופס · 6 ימים בשלב');
    expect(text).toContain('אינסטגרם · היום');
    expect(text).toContain('תקוע');
    expect(text).toContain('אחד יצא מהתהליך');
    expect(text).toContain('ריקים: הרשמה לפלטפורמה');
  });

  it('the board speaks English around the stage names', () => {
    const text = show('en', <FunnelBoardView board={board()} onOpen={() => {}} onAdd={() => {}} onOpenRegistrations={() => {}} />).textContent;
    expect(text).toContain('2 candidates');
    expect(text).toContain('One stuck');
    expect(text).toContain('New candidate');
    expect(text).toContain('Registration forms');
    expect(text).toContain('· Yossi');
    expect(text).toContain('Form · 6 days in stage');
    expect(text).toContain('Instagram · today');
    expect(text).toContain('One left the process');
    expect(text).toContain('Empty: ');
  });

  it('the waiting card and the timeline, in both languages', () => {
    const heNow = show('he', <NowCard placed={dana()} ownerName="יוסי" onStep={() => {}} />).textContent;
    expect(heNow).toContain('של יוסי · ממתין 6 ימים (מעל הרגיל)');
    expect(heNow).toContain('סימנתי שבוצע');
    cleanup();
    const enNow = show('en', <NowCard placed={dana()} ownerName="Yossi" onStep={() => {}} />).textContent;
    expect(enNow).toContain('With Yossi · waiting 6 days (longer than usual)');
    expect(enNow).toContain('Mark as done');
    cleanup();

    const steps = candidateTimeline(candidates[0], events);
    const heLine = show('he', <CandidateTimelineView steps={steps} onStep={() => {}} onUnstep={() => {}} />);
    expect(heLine.textContent).toContain('מחכה ליוסי');
    expect(heLine.textContent).toContain('בוצע');
    expect(heLine.querySelector('[aria-label="בטל את מילא טופס הרשמה"]')).toBeTruthy();
    cleanup();
    const enLine = show('en', <CandidateTimelineView steps={steps} onStep={() => {}} onUnstep={() => {}} />);
    expect(enLine.textContent).toContain('Waiting for Yossi');
    expect(enLine.querySelector('[aria-label="Undo מילא טופס הרשמה"]')).toBeTruthy();
  });

  it('the seven dots name their state in the reader\'s language', () => {
    const steps = candidateTimeline(candidates[0], events);
    const heDots = show('he', <StageLine steps={steps} />);
    expect(heDots.querySelector('ol')!.getAttribute('aria-label')).toBe('שלבי הקבלה');
    expect(heDots.textContent).toContain('וואטסאפ');
    cleanup();
    const enDots = show('en', <StageLine steps={steps} />);
    expect(enDots.querySelector('[aria-label="שיחת אפיון: current step"]')).toBeTruthy();
    expect(enDots.textContent).toContain('Profile');
  });
});
