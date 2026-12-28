'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { isTrackAudience } from '@/lib/academy/track-audience';
import { surveyWhen } from '@/lib/survey-reminders';
import { Empty, Group, SectionHead, typeVars } from '@/components/content/hub-ui';
import { cn } from '@/lib/utils';
import { BackNav } from '@/components/ui';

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
  /** `push` null = could not be read: not known, so never shown as "no notifications". */
  waiting: Array<{ pack: string | null; people: Array<{ id: string; name: string; push: boolean | null }> }>;
  push: { status: string; sent: number; at: string | null } | null;
  reminders: Array<{ id: string; at: string | null; state: 'scheduled' | 'sent' | 'cancelled'; sent: number; after: number | null }>;
}

// A malformed timestamp gives '' (QA 11-17); the weekday names come from `surveyWhen`'s default (Hebrew)
// or, in the view, from messages/{he,en}.json.
export const when = (iso: string | null | undefined) => surveyWhen(iso);

export function SurveyResultsView({ data, busy, note, confirmClose, onAskClose, onRemind, onClose, onCopy, readOnly = false }: {
  data: SurveyResultsData; busy: 'remind' | 'close' | null; note: string | null; confirmClose: boolean;
  onAskClose: () => void; onRemind: () => void; onClose: () => void; onCopy: (names: string[]) => void;
  /** Sees the surveys part but does not publish in it (הרשאות): no close, no reminder. */
  readOnly?: boolean;
}) {
  const { survey: s } = data;
  const t = useTranslations('surveyResults');
  const tTrack = useTranslations('trackChoice');
  const whenT = (iso: string | null | undefined) => surveyWhen(iso, [0, 1, 2, 3, 4, 5, 6].map((i) => t(`day${i}`)));
  const waitingCount = data.waiting.reduce((n, g) => n + g.people.length, 0);
  const noPush = data.waiting.flatMap((g) => g.people.filter((p) => p.push === false));
  const pushKnown = data.waiting.every((g) => g.people.every((p) => p.push != null));
  const withPush = waitingCount - noPush.length;
  const picked = (o: SurveyResultsData['options'][number]) => o.count ?? o.people.length;
  const total = data.options.reduce((n, o) => n + picked(o), 0);
  const share = (n: number) => (s.multi ? (data.answered ? n / data.answered : 0) : (total ? n / total : 0));
  const top = Math.max(0, ...data.options.map(picked));
  const audience = s.audience === 'group' ? t('audiencePack', { pack: s.pack ?? '' }).trim() : s.audience === 'academy' ? t('audienceAcademy') : isTrackAudience(s.audience) ? tTrack(s.audience === 'academy_online' ? 'online' : 'teams') : t('audienceClub');

  return (
    <div style={typeVars('surveys')} className="space-y-0 pb-8" dir="rtl">
      <div className="flex h-11 items-center justify-between">
        <BackNav label={t('backToSurveys')} href="/dashboard/content/surveys" className="mb-0" />
        {s.open && !readOnly && (
          confirmClose
            ? <button type="button" disabled={!!busy} onClick={onClose} className="inline-flex min-h-[38px] items-center rounded-full bg-accent-red px-3.5 text-[14px] font-bold text-white">{t('closeNow')}</button>
            : <button type="button" onClick={onAskClose} className="inline-flex min-h-[44px] items-center px-1 text-[16px] text-[#007aff]">{t('close')}</button>
        )}
      </div>

      <Group className="mb-2.5">
        <div className="px-3.5 pb-2 pt-3">
          <b dir="auto" className="block text-[18px] font-extrabold text-ink-900">{s.question}</b>
          <small className="text-13 text-ink-400">
            {audience} · {whenT(s.closesAt) ? (s.open ? t.rich('closesAt', { when: whenT(s.closesAt), b: (c) => <bdi dir="ltr">{c}</bdi> }) : t('closed')) : s.open ? t('open') : t('closed')}
            {data.push?.status === 'sent' && data.push.sent ? t('pushSent', { n: data.push.sent }) : data.push?.status === 'scheduled' ? t('pushPending') : ''}
            {s.anonymous ? t('anonymous') : ''}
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
                <b dir="auto" className="text-[15px] font-bold text-ink-900">{o.option}{top > 0 && n === top && <span className="text-[12px] font-bold" style={{ color: 'var(--c)' }}>{t('leading')}</span>}</b>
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

      <SectionHead>{t('notAnswered', { n: waitingCount })}</SectionHead>
      <Group className="mb-2.5">
        {waitingCount === 0 ? <Empty>{t('everyoneAnswered')}</Empty> : data.waiting.map((g) => (
          <div key={g.pack ?? '-'} className="border-b border-[#F0F0F3] px-3.5 py-2.5 last:border-0">
            <small className="text-[12px] font-bold text-ink-400">{g.pack ? t('audiencePack', { pack: g.pack }) : t('noPack')} · {g.people.length}</small>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {g.people.map((p) => (
                <span key={p.id} dir="auto" className={cn('rounded-full px-2.5 py-1 text-[12px] font-semibold', p.push ? 'bg-[#FFF4E5] text-[#B45309]' : 'bg-page text-ink-600')}>
                  {p.name}{p.push === false && t('noPushTag')}
                </span>
              ))}
            </div>
          </div>
        ))}
      </Group>

      {data.reminders.length > 0 && (
        <>
          <SectionHead>{t('reminders')}</SectionHead>
          <Group className="mb-2.5">
            {data.reminders.map((r) => (
              <div key={r.id} className="flex min-h-[54px] items-center gap-3 border-b border-[#F0F0F3] px-3.5 py-2 last:border-0">
                <span className="min-w-0 flex-1">
                  <b className="block text-[14.5px] font-semibold text-ink-900">{whenT(r.at) ? <bdi dir="ltr">{whenT(r.at)}</bdi> : '—'}</b>
                  <small className="text-[12px] text-ink-400">
                    {r.state === 'sent' ? t('reminderSent', { n: r.sent }) + (r.after ? t('answeredAfter', { n: r.after }) : '') : r.state === 'scheduled' ? t('reminderWillReach', { n: withPush }) : t('cancelled')}
                  </small>
                </span>
                <span className={cn('rounded-full px-2.5 py-1 text-[11.5px] font-extrabold',
                  r.state === 'sent' ? 'bg-[#E8F6EE] text-[#15803d]' : r.state === 'scheduled' ? 'bg-[#EEF0FF] text-brand-600' : 'bg-page text-ink-500')}>
                  {r.state === 'sent' ? t('stateSent') : r.state === 'scheduled' ? t('stateScheduled') : t('cancelled')}
                </span>
              </div>
            ))}
          </Group>
        </>
      )}

      {s.open && waitingCount > 0 && !readOnly && (
        <div className="mb-2.5 flex items-center gap-3 rounded-[18px] bg-ink-900 px-4 py-3 text-white">
          <span className="min-w-0 flex-1">
            <b className="block text-[15px] font-extrabold">{t('remindNow', { n: waitingCount })}</b>
            {pushKnown && <small className="text-[12px] opacity-80">{t('withPush', { n: withPush })}</small>}
          </span>
          <button type="button" disabled={!!busy || withPush === 0} onClick={onRemind} className="min-h-[40px] rounded-full bg-white px-4 text-[14px] font-extrabold text-ink-900 disabled:opacity-50">
            {busy === 'remind' ? t('sending') : t('send')}
          </button>
        </div>
      )}
      {noPush.length > 0 && (
        <>
          <p className="px-1.5 pb-2 text-13 text-ink-500">{t('noPushHint', { n: noPush.length })}</p>
          <button type="button" onClick={() => onCopy(noPush.map((p) => p.name))} className="mb-2.5 flex min-h-[48px] w-full items-center justify-center rounded-[16px] bg-card text-[15px] font-bold text-brand-600">{t('copyNames')}</button>
        </>
      )}
      {s.postId && <Link href={`/dashboard/content/post/${s.postId}`} className="flex min-h-[48px] items-center justify-center rounded-[16px] bg-card text-[15px] font-bold text-ink-700">{t('postInFeed')}</Link>}
      {note && <p role="status" className="mt-2.5 rounded-[14px] bg-accent-600/10 px-3 py-2.5 text-center text-sm font-bold text-accent-900">{note}</p>}
    </div>
  );
}
