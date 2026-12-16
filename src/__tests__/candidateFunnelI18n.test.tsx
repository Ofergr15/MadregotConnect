import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FunnelBoardView, NowCard } from '@/components/academy/CandidateFunnel';
import { buildFunnel, placeCandidate, type CandidateRow } from '@/lib/academy/funnel';

/**
 * The candidates board reads its words from messages/: the Hebrew is what the hardcoded
 * strings used to render, and the counted lines keep their singular and their isolated number.
 */

const NOW = '2026-10-20T08:00:00Z';
const row = (id: string, createdAt: string, extra: Partial<CandidateRow> = {}): CandidateRow =>
  ({ id, name: `Runner ${id}`, createdAt, ...extra });

const render = (locale: 'he' | 'en', ui: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}>{ui}</NextIntlClientProvider>,
  );

const now = (locale: 'he' | 'en', createdAt: string) =>
  render(locale, <NowCard placed={placeCandidate(row('a', createdAt), [], NOW)} ownerName="Noa" />);

const board = (locale: 'he' | 'en', candidates: CandidateRow[]) =>
  render(locale, <FunnelBoardView board={buildFunnel({ candidates, events: [], now: NOW })} onOpen={() => {}} />);

describe('CandidateFunnel messages', () => {
  it('says whose step it is and since when, with the number isolated', () => {
    expect(now('he', NOW)).toContain('של <bdi>Noa</bdi> · ממתין מהיום</span>');
    expect(now('he', '2026-10-19T08:00:00Z')).toContain('ממתין מאתמול</span>');
    expect(now('he', '2026-10-14T08:00:00Z')).toContain('ממתין <bdi dir="ltr">6</bdi> ימים (מעל הרגיל)</span>');
    expect(now('en', '2026-10-14T08:00:00Z')).toContain('With <bdi>Noa</bdi> · waiting <bdi dir="ltr">6</bdi> days (longer than usual)</span>');
  });

  it('spells out one and counts from two up', () => {
    const one = [row('a', '2026-10-14T08:00:00Z')];
    const two = [...one, row('b', '2026-10-13T08:00:00Z', { source: 'form' })];
    expect(board('he', one)).toContain('>מועמד אחד</span>');
    expect(board('he', one)).toContain('>אחד תקוע</span>');
    expect(board('he', one)).toContain('אינסטגרם · 6 ימים בשלב');
    expect(board('he', two)).toContain('<bdi dir="ltr">2</bdi> מועמדים</span>');
    expect(board('he', two)).toContain('<bdi dir="ltr">2</bdi> תקועים</span>');
    expect(board('en', one)).toContain('>One candidate</span>');
    expect(board('en', two)).toContain('<bdi dir="ltr">2</bdi> candidates</span>');
  });
});
