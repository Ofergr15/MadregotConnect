'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { StaffBack } from '@/components/staff/StaffBack';
import type { SendApprovalItem } from '@/lib/notifications/send-approval-run';

/**
 * Item 142: the messages to groups that wait for the owner's approval, with "approve" and "stop" (drawing madregot-send-approval-28-12).
 * The owner's own account alone: GET / POST /api/admin/send-approvals answer 403 to anybody else, and this page then shows no message.
 * No approval on an old list, and an answer that did not come back is said as such: not "done" and not "failed".
 */
const URL = '/api/admin/send-approvals';
const TZ = 'Asia/Jerusalem';
const hour = (iso: string) => new Date(iso).toLocaleTimeString('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayOf = (iso: string | number) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
const HOLD_MS = 2_000;
type Note = 'changed' | 'unknown' | 'late' | 'failed';

export default function SendApprovalsPage() {
  const t = useTranslations('sendApprovals');
  const { data, error, isLoading, mutate } = useApi<{ items: SendApprovalItem[]; at?: string }>(URL, { refreshInterval: 30_000 });
  const [notes, setNotes] = useState<Record<string, Note>>({});
  /** What was on the screen when an answer was refused because the message changed: shown next to the new words. */
  const [before, setBefore] = useState<SendApprovalItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(i); }, []);
  const status = (error as { status?: number } | undefined)?.status;
  const old = !!data && !!error;

  const day = (iso: string) => (dayOf(iso) === dayOf(now) ? t('today') : dayOf(iso) === dayOf(now + 86_400_000) ? t('tomorrow') : new Date(iso).toLocaleDateString('he-IL', { timeZone: TZ, day: 'numeric', month: 'numeric' }) + ' ');
  const at = (iso: string) => (dayOf(iso) === dayOf(now) ? hour(iso) : `${day(iso)}${hour(iso)}`);
  /** The hour it waits for also once it is approved, or null: it goes as soon as it is approved. The answer may be allowed later than the hour. */
  const goes = (i: SendApprovalItem) => (i.dueAt && Date.parse(i.dueAt) > now ? `${day(i.dueAt)}${hour(i.dueAt)}` : null);
  const words = (i: SendApprovalItem) => (i.text.startsWith(`${i.title}\n`) ? i.text : `${i.title}\n${i.text}`);
  const left = (iso: string) => {
    const min = Math.max(0, Math.floor((Date.parse(iso) - now) / 60_000));
    return min >= 60 ? t('leftHours', { time: `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}` }) : t('leftMinutes', { count: min });
  };
  const answer = async (i: SendApprovalItem, a: 'approve' | 'stop') => {
    setBusy(i.id);
    let note: Note | null = null;
    try {
      const r = await fetch(`${URL}/${i.id}`, { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ answer: a, version: i.version }) });
      if (r.status === 409) note = (await r.json().catch(() => null))?.code === 'changed' ? 'changed' : 'late';
      else if (!r.ok) note = r.status >= 500 ? 'unknown' : 'failed';
    } catch { note = 'unknown'; }
    await mutate().catch(() => undefined);
    // The new words are another question, with an id of its own: said above the list too.
    setNotes(note ? { [i.id]: note } : {});
    setBefore(note === 'changed' ? i : null);
    setBusy(null);
    // A line above the cards came or went: the same two seconds.
    setMoved(true);
  };

  const waiting = (data?.items ?? []).filter((i) => i.state === 'waiting');
  // The list moved under the finger (one approved, a new one, one whose time passed): no approval for two seconds, so a second
  // tap of a double tap can't approve the message that took its place. "Stop" is always open.
  const order = data ? waiting.map((i) => `${i.id} ${i.version}`).join(',') : null;
  const [seen, setSeen] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  if (order !== null && order !== seen) { setSeen(order); setMoved(seen !== null); }
  useEffect(() => { if (!moved) return; const i = setTimeout(() => setMoved(false), HOLD_MS); return () => clearTimeout(i); }, [moved, seen]);
  const done = (data?.items ?? []).filter((i) => i.state !== 'waiting');
  const orphan = Object.entries(notes).find(([id]) => !waiting.some((i) => i.id === id))?.[1];
  const outcome = (i: SendApprovalItem) => {
    const n = i.audience.total;
    const b = (chunks: ReactNode) => <b className="font-bold text-ink-900">{chunks}</b>;
    if (i.state === 'approved') return goes(i) ? t.rich('approvedAt', { b, at: hour(i.decidedAt!), when: goes(i)!, count: n }) : t.rich('approvedNow', { b, at: hour(i.decidedAt!), count: n });
    if (i.state === 'sending') return t.rich('sending', { b });
    if (i.reason === 'unfinished') return t.rich('unfinished', { b, sent: i.sentCount ?? -1 });
    // One send can close several questions: the devices are counted on the first, and not known on the others.
    if (i.state === 'sent') {
      // With an hour of its own the people were picked when it was sent: the number from when it was asked is not said.
      const count = i.dueAt ? 0 : n;
      return i.sentCount === null ? t.rich('sentAtOnly', { b, count, at: hour(i.sentAt!) }) : t.rich('sentAt', { b, count, at: hour(i.sentAt!), sent: i.sentCount });
    }
    if (i.state === 'stopped') return t.rich('stoppedAt', { b, at: hour(i.decidedAt!) });
    return t.rich(i.reason === 'not_read' ? 'expiredNotRead' : i.reason === 'not_asked' ? 'expiredNotAsked' : 'expired', { b });
  };
  const button = 'min-h-[48px] w-full rounded-full px-4 text-[16px] font-bold active:opacity-80';
  const second = `${button} border-[1.5px] border-ink-300 text-ink-900 disabled:opacity-40`;
  const hint = 'text-balance pt-1.5 text-center text-[13px] leading-snug text-ink-500';
  const wordsBefore = (i: SendApprovalItem) => (
    <div className="pt-3">
      <p className="text-[13px] font-bold text-ink-500">{t('before')}</p>
      <p dir="auto" className="whitespace-pre-line break-words text-[15px] leading-snug text-ink-500">{words(i)}</p>
    </div>
  );

  return (
    <div className="mx-auto max-w-xl pb-10 font-normal" dir="rtl">
      <StaffBack />
      <h1 className="px-1 pb-1 text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      <p className="text-balance px-1 pb-3 text-[14px] leading-snug text-ink-500">{t('intro')}</p>

      {isLoading && !data && (
        <div data-testid="approvals-loading" role="status" aria-busy="true" aria-label={t('loading')} className="flex min-h-[567px] flex-col rounded-[16px] bg-card p-4 sm:min-h-[526px]">
          {/* The shape of one waiting message, so nothing jumps when it comes. */}
          {['h-5 w-3/5', 'mt-2 h-4 w-4/5', 'mt-6 h-4 w-1/4', 'mt-2 h-5 w-1/2', 'mt-2 h-4 w-full', 'mt-2 h-4 w-2/3 sm:hidden', 'mt-5 h-4 w-1/6', 'mt-2 h-5 w-1/3', 'mt-2 h-4 w-3/5', 'mt-2 h-4 w-full', 'mt-2 h-4 w-3/4', 'mt-5 h-4 w-1/4', 'mt-2 h-4 w-1/2 sm:hidden'].map((c) => <div key={c} className={`shrink-0 rounded-full bg-page ${c}`} />)}
          <div className="mt-auto h-12 shrink-0 rounded-full bg-page" /><div className="mx-auto mt-2 h-3 w-1/3 shrink-0 rounded-full bg-page" />
          <div className="mt-4 h-12 shrink-0 rounded-full bg-page" /><div className="mx-auto mt-2 h-3 w-1/3 shrink-0 rounded-full bg-page" />
        </div>
      )}
      {error && !data && (
        <div role="alert" className="rounded-[16px] bg-card px-4 py-4">
          <p className="text-balance text-[16px] font-bold text-ink-900">{t(status === 403 || status === 401 ? 'ownerOnly' : 'notLoaded')}</p>
          {(status === 403 || status === 401) && <p className="text-balance pt-1 text-[14px] text-ink-500">{t('ownerOnlyMore')}</p>}
          {status !== 403 && status !== 401 && (
            <>
              <p className="pb-3 pt-1 text-[14px] text-ink-500">{t('notLoadedMore')}</p>
              <button type="button" onClick={() => void mutate()} className={second}>{t('retry')}</button>
            </>
          )}
        </div>
      )}
      {old && (
        <div role="alert" className="mb-3 rounded-[16px] bg-card p-4">
          <p className="text-balance pb-3 text-[15px] font-medium leading-snug text-ink-900">{data?.at ? t('old', { at: at(data.at) }) : t('oldNoHour')}</p>
          <button type="button" onClick={() => void mutate()} className={second}>{t('refresh')}</button>
        </div>
      )}
      {orphan && (
        <div role="status" className="mb-3 rounded-[16px] bg-card p-4">
          <p className="text-balance text-[15px] font-bold leading-snug text-ink-900">{t(`note_${orphan}`)}</p>
          {orphan === 'changed' && before && wordsBefore(before)}
        </div>
      )}

      {data && waiting.length === 0 && (
        <div className="rounded-[16px] bg-card px-4 py-4">
          <p className="text-[16px] font-bold text-ink-900">{t('empty')}</p>
          <p className="text-balance pt-1 text-[14px] text-ink-500">{t('emptyMore')}</p>
        </div>
      )}
      <ul className="space-y-3">
        {waiting.map((i) => (
          <li key={i.id} data-testid="approval" className="rounded-[16px] bg-card p-4">
            <p className="text-[18px] font-extrabold tabular-nums text-ink-900">{goes(i) ? t('goesAt', { when: goes(i)! }) : t('goesNow')}</p>
            <p className="text-balance pb-3 pt-0.5 text-[14px] leading-snug tabular-nums text-ink-500">{t('answerBy', { at: at(i.answerBy), left: left(i.answerBy) })}</p>
            {notes[i.id] && <p role="status" className="text-balance pb-3 text-[15px] font-bold leading-snug text-ink-900">{t(`note_${notes[i.id]}`)}</p>}
            <p className="text-[13px] font-bold text-ink-500">{i.label}</p>
            {/* Several texts: each one has its own title in the text. */}
            {!i.text.startsWith(`${i.title}\n`) && <p dir="auto" className="pt-1 text-[16px] font-bold text-ink-900">{i.title}</p>}
            <p dir="auto" className="whitespace-pre-line break-words text-[15px] leading-snug text-ink-900">{i.text}</p>
            {before?.id === i.id && notes[i.id] === 'changed' && words(before) !== words(i) && wordsBefore(before)}
            <p className="pt-3 text-[13px] font-bold text-ink-500">{t('who')}</p>
            <p className="text-[16px] font-bold tabular-nums text-ink-900">{t(i.countMayGrow ? 'peopleSoFar' : 'people', { count: i.audience.total })}</p>
            {i.audience.roles.length > 0 && <p className="text-[14px] tabular-nums text-ink-500">{i.audience.roles.map((r) => t(`role_${r.key}`, { count: r.count })).join(' · ')}</p>}
            {i.countMayGrow && <p className="text-balance pt-1 text-[14px] leading-snug text-ink-500">{t(i.kind.startsWith('plan_') ? 'grows' : 'growsNow')}</p>}
            {([['english', i.bodyEn === null ? null : i.titleEn, i.bodyEn], ['lockScreen', null, i.lockScreen], ['lockScreenEn', null, i.lockScreenEn]] as const).map(([k, title, body]) => body && (
              <div key={k} className="pt-3">
                <p className="text-[13px] font-bold text-ink-500">{t(k)}</p>
                {title && <p dir="auto" className="text-right text-[15px] font-bold text-ink-900">{title}</p>}
                <p dir="auto" className="whitespace-pre-line break-words text-right text-[15px] leading-snug text-ink-900">{body}</p>
              </div>
            ))}
            <div className="pt-4">
              <button type="button" disabled={old || moved || !!busy} onClick={() => void answer(i, 'approve')} className={`${button} bg-ink-900 text-white disabled:bg-black/10 disabled:text-ink-400`}>
                {notes[i.id] === 'changed' ? t('approveNew', { count: i.audience.total }) : i.audience.total > 0 ? t('approve', { count: i.audience.total }) : t('approveOpen')}
              </button>
              <p className={`${hint} pb-3`}>{goes(i) ? t('afterYes', { when: goes(i)! }) : t('afterYesNow')}</p>
              <button type="button" disabled={!!busy} onClick={() => void answer(i, 'stop')} className={second}>{t('stop')}</button>
              <p className={hint}>{t('afterNo')}</p>
            </div>
          </li>
        ))}
      </ul>

      {done.length > 0 && (
        <>
          <h2 className="px-1 pb-1.5 pt-6 text-[14px] font-extrabold text-ink-500">{t('decided')}</h2>
          <ul className="overflow-hidden rounded-[16px] bg-card">
            {done.map((i) => (
              <li key={i.id} data-testid="decided" className="group px-4">
                <div className="border-t-[0.5px] border-black/10 py-3 group-first:border-t-0">
                  <p dir="auto" className="text-[15px] font-bold text-ink-900">{i.title}</p>
                  <p className="text-balance text-[14px] tabular-nums text-ink-500">{outcome(i)}</p>
                  {!!i.notKnown && <p className="text-balance text-[14px] tabular-nums text-ink-900">{t('notKnown', { count: i.notKnown })}</p>}
                  {i.state === 'approved' && (
                    <>
                      <button type="button" disabled={!!busy} onClick={() => void answer(i, 'stop')} className={`${second} mt-2`}>{t('stop')}</button>
                      {i.dueAt && goes(i) && <p className={hint}>{t('stopUntil', { at: at(i.dueAt) })}</p>}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
