'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { israelDateTime } from '@/lib/survey-reminders';
import { Empty, Group, SectionHead, typeVars } from '@/components/content/hub-ui';
import { cn } from '@/lib/utils';

// ═════════════════════════════════════════════════════════════════════════════
// One poll, for the staff (mockup ~/.cache/madregot/polls-proposal.html, "תוצאות חיות, מי
// לא ענה, ותזכורות"): live bars with who chose what, who hasn't answered by pack, every
// reminder and what it did, a reminder now, the no-push names to paste into WhatsApp, and
// closing it. GET/POST /api/admin/content/surveys/[id].
// ═════════════════════════════════════════════════════════════════════════════

export interface SurveyResultsData {
  survey: { id: string; question: string; closesAt: string | null; createdAt: string; open: boolean; audience: string; pack: string | null; multi: boolean; anonymous: boolean; postId: string | null };
  asked: number;
  answered: number;
  /** `count` = people who picked it; `people` is empty on an anonymous poll (never named, task 212). */
  options: Array<{ option: string; count?: number; people: Array<{ id: string; name: string }> }>;
  waiting: Array<{ pack: string | null; people: Array<{ id: string; name: string; push: boolean }> }>;
  push: { status: string; sent: number; at: string | null } | null;
  reminders: Array<{ id: string; at: string | null; state: 'scheduled' | 'sent' | 'cancelled'; sent: number; after: number | null }>;
}

const DAY_KEYS = ['day0', 'day1', 'day2', 'day3', 'day4', 'day5', 'day6'] as const;
const ltr = (chunks: ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

// A malformed timestamp gives '' (not "undefined NaN.NaN"): days[NaN] is undefined (QA 11-17).
// `days` = the seven short day names, Sunday first (surveyResults.day0…day6).
export const when = (iso: string | null | undefined, days: readonly string[]) => {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  const x = israelDateTime(iso);
  return `${days[x.dow]} ${Number(x.date.slice(8, 10))}.${Number(x.date.slice(5, 7))} · ${x.time}`;
};

export function SurveyResultsView({ data, busy, note, confirmClose, onAskClose, onRemind, onClose, onCopy, readOnly = false }: {
  data: SurveyResultsData; busy: 'remind' | 'close' | null; note: string | null; confirmClose: boolean;
  onAskClose: () => void; onRemind: () => void; onClose: () => void; onCopy: (names: string[]) => void;
  /** Sees the surveys part but does not publish in it (הרשאות): no close, no reminder. */
  readOnly?: boolean;
}) {
  const t = useTranslations('surveyResults');
  const days = DAY_KEYS.map((k) => t(k));
  const at = (iso: string | null | undefined) => when(iso, days);
  const { survey: s } = data;
  const waitingCount = data.waiting.reduce((n, g) => n + g.people.length, 0);
  const noPush = data.waiting.flatMap((g) => g.people.filter((p) => !p.push));
  const withPush = waitingCount - noPush.length;
  const picked = (o: SurveyResultsData['options'][number]) => o.count ?? o.people.length;
  const total = data.options.reduce((n, o) => n + picked(o), 0);
  const share = (n: number) => (s.multi ? (data.answered ? n / data.answered : 0) : (total ? n / total : 0));
  const top = Math.max(0, ...data.options.map(picked));
  const audience = s.audience === 'group' ? t('audiencePack', { pack: s.pack ?? '' }).trim() : s.audience === 'academy' ? t('audienceAcademy') : t('audienceClub');
  const closesAt = at(s.closesAt);

  return (
    <div style={typeVars('surveys')} className="space-y-0 pb-8" dir="rtl">
      <div className="flex h-11 items-center justify-between">
        <Link href="/dashboard/content/surveys" className="inline-flex min-h-[44px] items-center gap-0.5 text-[17px] text-[#007aff]">{t('back')}</Link>
        {s.open && !readOnly && (
          confirmClose
            ? <button type="button" disabled={!!busy} onClick={onClose} className="inline-flex min-h-[38px] items-center rounded-full bg-accent-red px-3.5 text-[14px] font-bold text-white">{t('closeConfirm')}</button>
            : <button type="button" onClick={onAskClose} className="inline-flex min-h-[44px] items-center px-1 text-[16px] text-[#007aff]">{t('close')}</button>
        )}
      </div>

      <Group className="mb-2.5">
        <div className="px-3.5 pb-2 pt-3">
          <b dir="auto" className="block text-[18px] font-extrabold text-ink-900">{s.question}</b>
          <small className="text-13 text-ink-400">
            {audience} · {closesAt ? (s.open ? t.rich('closesAt', { when: closesAt, ltr }) : t('closed')) : s.open ? t('open') : t('closed')}
            {data.push?.status === 'sent' && data.push.sent ? ` · ${t('pushSent', { count: data.push.sent })}` : data.push?.status === 'scheduled' ? ` · ${t('pushScheduled')}` : ''}
            {s.anonymous ? ` · ${t('anonymous')}` : ''}
          </small>
        </div>
        <div className="flex items-center gap-3 px-3.5 pb-3">
          <b className="text-[30px] font-black leading-none text-ink-900"><bdi dir="ltr">{data.answered}/{data.asked}</bdi></b>
          <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#eeeef2]" dir="ltr">
            <i className="block h-full rounded-full" style={{ width: `${data.asked ? (data.answered / data.asked) * 100 : 0}%`, background: 'var(--c)' }} />
          </span>
          <span className="text-13 font-semibold text-ink-400">{t('answered')}</span>
        </div>
      </Group>

      <Group className="mb-2.5">
        {data.options.map((o) => {
          const n = picked(o);
          return (
            <div key={o.option} className="border-b border-[#F0F0F3] px-3.5 py-3 last:border-0">
              <div className="flex items-baseline justify-between gap-2">
                <b dir="auto" className="text-[15px] font-bold text-ink-900">{o.option}{top > 0 && n === top && <span className="text-[12px] font-bold" style={{ color: 'var(--c)' }}> · {t('leading')}</span>}</b>
                <span className="text-13 font-semibold text-ink-400"><bdi dir="ltr">{Math.round(share(n) * 100)}% · {n}</bdi></span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#eeeef2]">
                <i className="block h-full rounded-full" style={{ width: `${share(n) * 100}%`, background: 'var(--c)' }} />
              </div>
              {o.people.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {o.people.map((p) => <span key={p.id} dir="auto" className="rounded-full bg-page px-2.5 py-1 text-[12px] font-semibold text-ink-600">{p.name}</span>)}
                </div>
              )}
            </div>
          );
        })}
      </Group>

      <SectionHead>{t('waitingTitle', { count: waitingCount })}</SectionHead>
      <Group className="mb-2.5">
        {waitingCount === 0 ? <Empty>{t('allAnswered')}</Empty> : data.waiting.map((g) => (
          <div key={g.pack ?? '-'} className="border-b border-[#F0F0F3] px-3.5 py-2.5 last:border-0">
            <small className="text-[12px] font-bold text-ink-400">{g.pack ? t('pack', { pack: g.pack }) : t('noPack')} · {g.people.length}</small>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {g.people.map((p) => (
                <span key={p.id} dir="auto" className={cn('rounded-full px-2.5 py-1 text-[12px] font-semibold', p.push ? 'bg-[#FFF4E5] text-[#B45309]' : 'bg-page text-ink-600')}>
                  {p.name}{!p.push && ` · ${t('noPushTag')}`}
                </span>
              ))}
            </div>
          </div>
        ))}
      </Group>

      {data.reminders.length > 0 && (
        <>
          <SectionHead>{t('remindersTitle')}</SectionHead>
          <Group className="mb-2.5">
            {data.reminders.map((r) => (
              <div key={r.id} className="flex min-h-[54px] items-center gap-3 border-b border-[#F0F0F3] px-3.5 py-2 last:border-0">
                <span className="min-w-0 flex-1">
                  <b className="block text-[14.5px] font-semibold text-ink-900">{at(r.at) ? <bdi dir="ltr">{at(r.at)}</bdi> : '—'}</b>
                  <small className="text-[12px] text-ink-400">
                    {r.state === 'sent'
                      ? `${t('reminderSent', { count: r.sent })}${r.after ? ` · ${t('reminderAfter', { count: r.after })}` : ''}`
                      : r.state === 'scheduled' ? t('reminderWillReach', { count: withPush }) : t('reminderCancelled')}
                  </small>
                </span>
                <span className={cn('rounded-full px-2.5 py-1 text-[11.5px] font-extrabold',
                  r.state === 'sent' ? 'bg-[#E8F6EE] text-[#15803d]' : r.state === 'scheduled' ? 'bg-[#EEF0FF] text-brand-600' : 'bg-page text-ink-500')}>
                  {r.state === 'sent' ? t('stateSent') : r.state === 'scheduled' ? t('stateScheduled') : t('stateCancelled')}
                </span>
              </div>
            ))}
          </Group>
        </>
      )}

      {s.open && waitingCount > 0 && !readOnly && (
        <div className="mb-2.5 flex items-center gap-3 rounded-[18px] bg-ink-900 px-4 py-3 text-white">
          <span className="min-w-0 flex-1">
            <b className="block text-[15px] font-extrabold">{t('remindNowTitle', { count: waitingCount })}</b>
            <small className="text-[12px] opacity-80">{t('remindNowSub', { count: withPush })}</small>
          </span>
          <button type="button" disabled={!!busy || withPush === 0} onClick={onRemind} className="min-h-[40px] rounded-full bg-white px-4 text-[14px] font-extrabold text-ink-900 disabled:opacity-50">
            {busy === 'remind' ? t('sending') : t('send')}
          </button>
        </div>
      )}
      {noPush.length > 0 && (
        <>
          <p className="px-1.5 pb-2 text-13 text-ink-500">{t('noPushNote', { count: noPush.length })}</p>
          <button type="button" onClick={() => onCopy(noPush.map((p) => p.name))} className="mb-2.5 flex min-h-[48px] w-full items-center justify-center rounded-[16px] bg-card text-[15px] font-bold text-brand-600">{t('copyNames')}</button>
        </>
      )}
      {s.postId && <Link href={`/dashboard/content/post/${s.postId}`} className="flex min-h-[48px] items-center justify-center rounded-[16px] bg-card text-[15px] font-bold text-ink-700">{t('feedPost')}</Link>}
      {note && <p role="status" className="mt-2.5 rounded-[14px] bg-accent-600/10 px-3 py-2.5 text-center text-sm font-bold text-accent-900">{note}</p>}
    </div>
  );
}
