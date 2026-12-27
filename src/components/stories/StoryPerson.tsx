'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { LoadError, Switch } from '@/components/ui';
import { CheerCirclePreview, FeedPreview, LockPreview, PreviewStage, draftItem, type Place } from '@/components/publish/PublishPreview';
import { BirthdayPrep } from '@/components/birthday/BirthdayPrep';
import { birthdayBody } from '@/lib/feed/birthday';
import { DURATIONS, dayWord, durationOf, saveBody, shortDate, type Duration } from '@/lib/stories/area';
import { israelWallToUtc, PLACEMENTS, type Placement } from '@/lib/stories/instances';
import type { BirthdayConfig } from '@/lib/birthday-year/server';
import type { StoryFeature, StoryState } from '@/lib/stories/gate';
import { cn } from '@/lib/utils';
import { comingSaturday } from '@/lib/week-story/coming-saturday';
import { WatchWeekStory } from '@/components/stories/WatchWeekStory';

// One person's story — Content › stories v5 (mockup stories-area, Ofer 10-20): the same
// screen as publishing a cheer. Birthday has the public part (post / circle) and the prep;
// weekly and annual are the person's own story and its push, nothing public. On top, how it will look in each place it reaches (the
// feed's own cards and circles); below, where it shows, how long, the push, and what is
// inside. "שמירה" goes out at its time; "לפרסם עכשיו" only on the day itself.
//
// Copy lives in messages/{he,en}.json under `storyPerson` (i18n sweep 4). The day words and
// short dates still come from lib/stories/area (`dayWord`, `shortDate`), as on the hub.

type PersonT = ReturnType<typeof useTranslations<'storyPerson'>>;

interface Person {
  name: string | null; avatarUrl: string | null; state: StoryState; today: string; pushed: boolean;
  effective: { on: boolean; reason: string | null; publishAt: string; until: string; displayDays: number; feedPost: boolean; placement: Placement; sendPush: boolean; manualUntil: boolean };
  settings: { feed_post: boolean; send_push: boolean };
  push: { title: string; body: string } | null;
  instance: { skipped?: boolean } | null;
}
interface Prep { athleteId: string; name: string | null; birthday: string; config: BirthdayConfig }

const VARS: Record<StoryFeature, CSSProperties> = {
  birthday: { '--c': '#e0306e', '--c2': '#fde8ef', '--ci': '#a01d4c' } as CSSProperties,
  weekly: { '--c': '#1f6feb', '--c2': '#e8f0fe', '--ci': '#174ea6' } as CSSProperties,
  annual: { '--c': '#7638FA', '--c2': '#f1e8ff', '--ci': '#4c1d95' } as CSSProperties,
};
/** ISO → the datetime-local value, Israel wall clock. */
const toInput = (iso: string) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso));
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? '00';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
};
const fromInput = (v: string) => (v ? israelWallToUtc(v.slice(0, 10), v.slice(11, 16)).toISOString() : null);
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });


export function StoryPerson({ feature, athleteId, period, backHref }: { feature: StoryFeature; athleteId: string; period: string; backHref: string }) {
  const t = useTranslations('storyPerson');
  const router = useRouter();
  const title = t(`title_${feature}`);
  const isBirthday = feature === 'birthday';
  const [watching, setWatching] = useState(false);
  const key = `athleteId=${encodeURIComponent(athleteId)}&feature=${feature}&period=${period}`;
  const { data: p, error, mutate } = useApi<Person>(`/api/admin/stories/person?${key}`);
  const { data: prep, error: prepError, mutate: rePrep } = useApi<{ rows: Prep[] }>(isBirthday ? '/api/admin/birthdays' : null);
  const row = prep?.rows.find((r) => r.athleteId === athleteId && r.birthday === period);

  const [placement, setPlacement] = useState<Placement>('both');
  const [duration, setDuration] = useState<Duration>(3);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [push, setPush] = useState(true);
  const [prepOpen, setPrepOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);

  useEffect(() => {
    if (!p) return;
    setPlacement(p.effective.placement);
    setDuration(durationOf(p.effective));
    setFrom(toInput(p.effective.publishAt));
    setTo(toInput(p.effective.until));
    setPush(p.effective.sendPush);
  }, [p]);

  const first = (row?.config.displayName || p?.name || '').trim().split(/\s+/)[0];
  const body = birthdayBody(first || t('someone'), athleteId);
  const publicOn = isBirthday && !!p?.settings.feed_post;
  const places: Place[] = [];
  if (publicOn && placement !== 'circle') places.push('feed');
  if (publicOn && placement !== 'feed') places.push('circle');
  if (push && p?.settings.send_push) places.push('push');

  const startIso = duration === 'manual' ? fromInput(from) : p?.effective.publishAt ?? null;
  const endIso = duration === 'manual' ? fromInput(to)
    : startIso ? new Date(new Date(startIso).getTime() + (duration as number) * 86_400_000).toISOString() : null;
  const isToday = !!p && period === p.today;
  const live = p?.state === 'testers' || p?.state === 'all';
  const skipped = !!p?.instance?.skipped;

  const patch = async (extra: Record<string, unknown>, done: string) => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch('/api/admin/stories/person', { method: 'PATCH', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, feature, period, ...extra }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error === 'publish_at in the past' || json.error === 'until_at in the past' ? t('timePast') : json.error === 'until_at before publish_at' ? t('endBeforeStart') : t('saveFailed'));
      setMsg({ text: json.warning ? t('savedPartly', { done }) : done });
      await mutate();
    } catch (e) {
      setMsg({ text: (e as Error).message, bad: true });
    } finally { setBusy(false); }
  };

  const save = (now = false) => {
    const b = saveBody({ placement, duration, from: fromInput(from), to: fromInput(to), push });
    if (!isBirthday) delete b.placement;
    // The week story's window is fixed: only the push and skipping are per person.
    if (feature === 'weekly') { delete b.display_days; delete b.until_at; delete b.publish_at; }
    // The start only when it was moved by hand — an unchanged past start would be refused.
    if (duration !== 'manual' || (p && from === toInput(p.effective.publishAt))) delete b.publish_at;
    return patch(now ? { ...b, action: 'publish_now' } : b, now ? t('published') : t('saved'));
  };

  if (error) return <p className="p-4 text-sm font-bold text-accent-red-ink" dir="rtl">{t('loadFailed')}</p>;

  return (
    <div style={VARS[feature]} className="pb-2" dir="rtl">
      <div className="flex h-11 items-center justify-between">
        <Link href={backHref} className="inline-flex min-h-[44px] items-center text-[17px] text-[#007aff]">‹ {title}</Link>
        <span className="text-13 text-ink-400">{first}{period ? ` · ${p ? dayWord(period, p.today) : ''} ${shortDate(period)}` : ''}</span>
      </div>

      {feature === 'weekly' && (
        // The story itself, as this person will get it — opened right here (see WatchWeekStory).
        <button type="button" onClick={() => setWatching(true)}
          className="mb-2.5 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[16px] text-[16px] font-extrabold text-white" style={{ background: 'var(--c)' }}>
          {first ? t('watchStory', { name: first }) : t('watchStoryWeek')}
        </button>
      )}
      {watching && <WatchWeekStory athleteId={athleteId} at={comingSaturday(p?.today ?? period)} onClose={() => setWatching(false)} />}

      {p && (
        <PreviewStage places={places}>
          {(at) => at === 'feed'
            ? <FeedPreview item={draftItem({ body, payload: { birthdayOf: athleteId, honoreeId: athleteId, date: period } })} pinnedUntil={null} />
            : at === 'circle'
              ? <CheerCirclePreview name={first} type="birthday" text={body.replace(/@\[([^\]]+)\]\([0-9a-f-]{36}\)/gi, '@$1')} />
              : <LockPreview title={p.push?.title ?? ''} body={p.push?.body ?? ''} />}
        </PreviewStage>
      )}
      {p && places.length === 0 && (
        <p className="rounded-[18px] bg-card px-4 py-3 text-13 text-ink-400">{t('nowhere')}</p>
      )}

      <div className="mt-2.5 overflow-hidden rounded-[18px] bg-card">
        {isBirthday && <div className="border-b-[0.5px] border-black/[0.08] px-4 pb-3 pt-3">
          <b className="block text-[15px] text-ink-900">{t('whereTitle')}</b>
          {publicOn ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {PLACEMENTS.map((pl) => <Chip key={pl} on={placement === pl} onClick={() => setPlacement(pl)}>{t(`placement_${pl}`)}</Chip>)}
            </div>
          ) : <small className="block text-13 text-ink-400">{t('publicOff')}</small>}
        </div>}
        {feature !== 'weekly' && <div className="px-4 pb-3 pt-3">
          <b className="block text-[15px] text-ink-900">{t('howLong')}</b>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {DURATIONS.map(([d]) => <Chip key={String(d)} on={duration === d} onClick={() => setDuration(d)}>{t(`duration_${d}`)}</Chip>)}
          </div>
          {duration === 'manual' && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="block"><span className="mb-1 block text-12 font-bold text-ink-400">{t('starts')}</span>
                <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} dir="ltr" className="min-h-[44px] w-full rounded-xl bg-page px-2 text-[14px] font-bold" /></label>
              <label className="block"><span className="mb-1 block text-12 font-bold text-ink-400">{t('ends')}</span>
                <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} dir="ltr" className="min-h-[44px] w-full rounded-xl bg-page px-2 text-[14px] font-bold" /></label>
            </div>
          )}
        </div>}
        <div className="flex min-h-[60px] items-center gap-3 border-t-[0.5px] border-black/[0.08] px-4 py-2">
          <span className="min-w-0 flex-1">
            <b className="block text-[15px] text-ink-900">{first ? t('pushTo', { name: first }) : t('push')}</b>
            <small className="block truncate text-13 text-ink-400">
              {p?.settings.send_push === false ? t('pushOffClub') : p ? t('pushLine', { when: feature === 'weekly' ? t('saturdayNoon') : `${dayWord(dayOf(p.effective.publishAt), p.today)} ${clock(p.effective.publishAt)}`, title: p.push?.title ?? '' }) : ''}
            </small>
          </span>
          <Switch checked={push && p?.settings.send_push !== false} onChange={setPush} disabled={p?.settings.send_push === false} activeColor="bg-[#1FA55B]" ariaLabel={t('push')} />
        </div>
      </div>

      {startIso && endIso && (
        <div className="mt-2.5 rounded-[18px] bg-card px-4 py-3 text-[13.5px] leading-[1.8] text-ink-700">
          {places.includes('circle') && <div>{t('circleLine', { range: rangeLabel(t, startIso, endIso, p!.today) })}</div>}
          {places.includes('feed') && <div>{t('feedLine', { range: rangeLabel(t, startIso, endIso, p!.today) })}</div>}
          {places.includes('push') && <div>{t('pushLineTo', { name: first, when: feature === 'weekly' ? t('saturdayNoon') : `${dayWord(dayOf(startIso), p!.today)} ${clock(startIso)}` })}</div>}
          <div className="text-ink-400">{t(publicOn && placement !== 'feed' ? 'audienceWithCircle' : 'audience', { kind: feature, name: first })}</div>
        </div>
      )}

      {isBirthday && <div className="mt-2.5 overflow-hidden rounded-[18px] bg-card">
        <button type="button" onClick={() => setPrepOpen(!prepOpen)} className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2 text-start">
          <span className="min-w-0 flex-1">
            <b className="block text-[15px] text-ink-900">{t('insideTitle')} <span className="text-13 font-semibold text-ink-400">{t('optional')}</span></b>
            <small className="block text-13 text-ink-400">
              {row ? t('insideSummary', { photos: Object.keys(row.config.photos || {}).length, message: row.config.message ? 'yes' : 'no' }) : t('insideClosed')}
            </small>
          </span>
          <span className="text-13 font-bold" style={{ color: 'var(--c)' }}>{prepOpen ? t('close') : t('prepare')}</span>
        </button>
        {prepOpen && row && <BirthdayPrep row={row} />}
        {prepOpen && !prep && prepError && <LoadError className="py-6" onRetry={() => { void rePrep(); }} />}
      </div>}

      <button type="button" disabled={busy} onClick={() => void patch({ action: skipped ? 'unskip' : 'skip_year' }, skipped ? t('unskipped') : t('skippedYear'))}
        className="mt-3 block w-full py-2 text-center text-13 text-ink-400">{skipped ? t('sendAnyway') : first ? t('skipTo', { name: first, kind: feature }) : t('skip', { kind: feature })}</button>

      {msg && <p role="status" className={cn('mt-1 text-center text-13 font-bold', msg.bad ? 'text-accent-red-ink' : 'text-[#15803d]')}>{msg.text}</p>}

      {/* Sticky in the page's own scroller, like the publish screen: a fixed bar sat behind the tab bar. */}
      <div className="sticky bottom-0 z-20 -mx-1 mt-3 rounded-t-[20px] border-t border-[#E6E6EC] bg-page/95 px-1 pb-3 pt-3 backdrop-blur">
        <div className="flex gap-2">
          <button type="button" disabled={busy || !p || skipped} onClick={() => void save()}
            className="min-h-[52px] flex-1 rounded-[16px] bg-card text-[16px] font-extrabold disabled:opacity-50" style={{ color: 'var(--c)' }}>{t('save')}</button>
          {isBirthday && isToday && live && !p?.pushed && !skipped && (
            <button type="button" disabled={busy} onClick={() => void save(true)}
              className="min-h-[52px] flex-1 rounded-[16px] text-[16px] font-extrabold text-white disabled:opacity-50" style={{ background: 'var(--c)' }}>{t('publishNow')}</button>
          )}
        </div>
        {!live && p && <p className="mt-1 text-center text-12 text-ink-400">{t.rich('notLive', { title, state: p.state === 'off' ? 'off' : 'self', on: (chunks) => <button type="button" onClick={() => router.push(backHref)} className="font-bold underline">{chunks}</button> })}</p>}
      </div>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn('min-h-[36px] rounded-full px-3 text-13 font-bold', on ? 'bg-ink-900 text-white' : 'bg-page text-ink-600')}>{children}</button>
  );
}

/** Today or tomorrow — the two days `dayWord` names in words rather than by weekday. */
function isNear(day: string, today: string): boolean {
  if (day === today) return true;
  const next = new Date(`${today}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  return day === next.toISOString().slice(0, 10);
}

/** "היום 06:00 עד ה׳ 23.10 20:00": a far day with its date. */
function rangeLabel(t: PersonT, a: string, b: string, today: string) {
  const d = (iso: string) => { const day = dayOf(iso); return isNear(day, today) ? dayWord(day, today) : shortDate(day); };
  return t('range', { from: `${d(a)} ${clock(a)}`, to: `${d(b)} ${clock(b)}` });
}
