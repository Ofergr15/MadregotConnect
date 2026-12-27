'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronLeft } from 'lucide-react';
import { useApi } from '@/lib/api';
import type { BirthdayStory } from '@/lib/birthday-year/server';
import { YearStory } from './YearStory';

/**
 * The birthday person's way into their story: one card at the top of their feed for the
 * week after their birthday, and the 7:00 push lands on /feed?birthdayYear=1, which opens
 * it straight away. Nothing for anybody else, and nothing while sending is off.
 */
/** viewed_at on the owner's own story (the admin's "4 צפו"). The server refuses a view-as. */
async function markViewed(feature: 'birthday' | 'annual', period: string) {
  try {
    const { apiHeaders } = await import('@/lib/api');
    await fetch('/api/stories/mark', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ feature, period, mark: 'viewed' }) });
  } catch { /* best-effort */ }
}

export function BirthdayYearCard() {
  const { data } = useApi<{ story: BirthdayStory | null }>('/api/birthday-year');
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const story = data?.story ?? null;
  const t = useTranslations('birthdayYearCard');
  useEffect(() => { if (story && params.get('birthdayYear') === '1') setOpen(true); }, [story, params]);
  useEffect(() => { if (open && story) void markViewed('birthday', story.birthday); }, [open, story]);
  if (!story) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="flex w-full min-h-[64px] items-center gap-3 rounded-[22px] bg-gradient-to-l from-brand to-[#0a1080] px-4 py-3 text-start text-white shadow-[0_10px_24px_-14px_rgba(21,37,255,.7)]">
        <span className="text-[28px]" aria-hidden>🎂</span>
        <span className="min-w-0 flex-1">
          <b className="block text-[16px] font-extrabold">{t('congrats', { name: story.name })}</b>
          <small className="block text-[13px] text-white/80">{t('preparedLead')} · <bdi>{story.stats.km.toLocaleString('en-US')}</bdi> {t('km')}</small>
        </span>
        <ChevronLeft className="h-5 w-5 shrink-0 text-white/70" />
      </button>
      {open && <YearStory story={story} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The annual story's way in ("השנה שלך", Dec 31 at its time until Jan 31): one card at the
 * top of the feed, and the push lands on /feed?annualStory=1. Only what the server gate
 * (/api/stories/annual) returns; nothing on any error. It plays the year story
 * over the calendar year, with its own opener and no birthday words (`annual`).
 */
export function AnnualStoryCard() {
  const params = useSearchParams();
  const [story, setStory] = useState<BirthdayStory | null>(null);
  const t = useTranslations('birthdayYearCard');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const { apiHeaders } = await import('@/lib/api');
        const res = await fetch('/api/stories/annual', { headers: await apiHeaders() });
        const d = res.ok ? await res.json() : null;
        if (live && d?.allowed && d.story) setStory(d.story as BirthdayStory);
      } catch { /* closed */ }
    })();
    return () => { live = false; };
  }, []);
  useEffect(() => { if (story && params.get('annualStory') === '1') setOpen(true); }, [story, params]);
  useEffect(() => { if (open && story) void markViewed('annual', story.birthday); }, [open, story]);
  if (!story) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="flex w-full min-h-[64px] items-center gap-3 rounded-[22px] bg-gradient-to-l from-[#6D28D9] to-[#2E1065] px-4 py-3 text-start text-white">
        <span className="text-[28px]" aria-hidden>🏁</span>
        <span className="min-w-0 flex-1">
          <b className="block text-[16px] font-extrabold">{t('annualTitle', { name: story.name })}</b>
          <small className="block text-[13px] text-white/80"><bdi>{story.stats.km.toLocaleString('en-US')}</bdi> {t('km')} · <bdi>{story.stats.runs}</bdi> {t('runs')}</small>
        </span>
        <ChevronLeft className="h-5 w-5 shrink-0 text-white/70" />
      </button>
      {open && <YearStory annual story={story} onClose={() => setOpen(false)} />}
    </>
  );
}
