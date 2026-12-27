'use client';

import { notFound, useRouter, useSearchParams } from 'next/navigation';
import { DailySummary } from '@/components/quality-summary/DailySummary';
import { useFeatureState } from '@/lib/features/use-feature';
import { dayFrom } from '@/lib/quality-session/summary-view';
import { israelToday } from '@/lib/utils';

/**
 * ניהול ← כלי צוות ← סיכום יומי (?date=, the 08:00 push opens it on the day it is about). Behind `quality_summary_page`:
 * off = no such page. GET /api/quality-summary decides who may read it.
 */
export default function DailySummaryPage() {
  const on = useFeatureState('quality_summary_page');
  const router = useRouter();
  const date = dayFrom(useSearchParams().get('date'), israelToday());
  if (on === false) notFound();
  if (on === null) return <div aria-busy="true" className="h-48 animate-pulse rounded-card bg-card" />;
  return <DailySummary date={date} onDate={(d) => router.replace(`/dashboard/staff/daily-summary?date=${d}`, { scroll: false })} />;
}
