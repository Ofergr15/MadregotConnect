'use client';

// /dashboard/notifications/approve — the admin's say over the pushes that go out
// ahead of a team workout (lib/notifications/approval.ts, mockup
// ~/.cache/madregot/quality-schedule): asked at 20:00 two days before, untouched
// the regular pushes go out; every push's text, hour and audience editable here. One card per team
// day in the coming week: the workout, whether it needs an approval, and every
// push that will go out for it, as the runners will read it. The approver's push
// links here with ?date=, and that day's card is highlighted. Approvers and the
// super user only (the API answers 403 to anyone else).

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { cn, resolveGroup } from '@/lib/utils';
import { Button, Card, EmptyState, LoadError, PartialNote, SegmentedControl, Spinner } from '@/components/ui';
import { Button as LinkButton } from '@/components/ui/button';
import { toggled } from '@/lib/week-setup/model';
import { ASK_HOUR, type ApprovalDay, type ApprovalMode, type ApprovalPush, type GateState } from '@/lib/notifications/approval';

interface Data { mode: ApprovalMode; today: string; days: ApprovalDay[]; groups: Array<{ id: string; name: string }> }

const MODES: ApprovalMode[] = ['quality', 'team', 'off'];
const STATE: Record<GateState, string> = {
  pending: 'bg-amber-100 text-amber-800',
  approved: 'bg-green-100 text-green-800',
  skipped: 'bg-red-100 text-red-700',
  not_needed: 'bg-page text-ink-500',
};
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
const ddmm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const time = (iso: string, locale: string) => new Date(iso).toLocaleString(locale === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: '2-digit', minute: '2-digit' });

export default function ApprovePushesPage() {
  const t = useTranslations('approvePushes');
  const tc = useTranslations('common');
  const locale = useLocale();
  const { data, error, mutate } = useApi<Data>('/api/notifications/approvals');
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);

  useEffect(() => { setFocus(new URLSearchParams(window.location.search).get('date')); }, []);
  useEffect(() => {
    if (focus && data) document.getElementById(`day-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, data]);

  const send = async (key: string, method: 'POST' | 'PUT', body: unknown) => {
    setBusy(key);
    setFailed(false);
    try {
      const res = await fetch('/api/notifications/approvals', { method, headers: await apiHeaders(true), body: JSON.stringify(body) });
      if (!res.ok) throw new Error(String(res.status));
      await mutate(await res.json(), { revalidate: false });
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const dayName = (day: number) => (tc.raw('dayNames') as string[])[(day + 7) % 7];
  const status = (error as { status?: number } | undefined)?.status;
  // 401 is a session that ended, not a person with no permission.
  if (status === 401) return <EmptyState title={t('signedOut')} description={t('signedOutHint')} action={<LinkButton asChild><Link href="/login">{t('signIn')}</Link></LinkButton>} />;
  if (status === 403) return <p className="mt-10 text-center text-sm text-ink-500">{t('approversOnly')}</p>;
  if (error && !data) return <LoadError onRetry={() => { void mutate(); }} />;
  if (!data) return <div className="mt-20 flex justify-center"><Spinner size={28} /></div>;

  return (
    <div className="mx-auto max-w-xl space-y-4 pb-12" dir="rtl">
      {error && <PartialNote onRetry={() => { void mutate(); }} text={t('notRefreshed')} />}
      <div className="px-1">
        <h1 className="text-2xl font-bold text-ink-700">{t('title')}</h1>
        <p className="mt-1 text-sm leading-relaxed text-ink-500">
          {t('intro')}
        </p>
      </div>

      <Card>
        <p className="mb-2 text-xs font-bold text-ink-500">{t('whenAsk')}</p>
        <SegmentedControl value={data.mode} onChange={(mode) => send('mode', 'PUT', { mode })} options={MODES.map((value) => ({ value, label: t(`mode_${value}`) }))} />
      </Card>

      {failed && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-accent-red">{t('saveFailed')}</p>}

      {data.days.length === 0 && <p className="text-center text-sm text-ink-500">{t('noPractice')}</p>}

      {data.days.map((d) => {
        const st = STATE[d.state];
        const gated = d.state !== 'not_needed';
        return (
          <Card key={d.date} id={`day-${d.date}`} className={cn(focus === d.date && 'ring-2 ring-brand-600')}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-ink-700">{t.rich('day', { day: (tc.raw('dayNames') as string[])[d.dayOfWeek], date: ddmm(d.date), bdi: (c) => <bdi dir="ltr">{c}</bdi> })}</h2>
                <p className="text-sm text-ink-500" dir="auto">
                  {d.quality ? `${t('quality')}${d.workoutName ? ` · ${d.workoutName}` : ''}` : t('notQuality')}
                </p>
              </div>
              <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs font-bold', st)}>{t(`state_${d.state}`)}</span>
            </div>

            {d.state === 'pending' && <p className="mt-1 text-xs text-ink-400">{t('askAt', { when: `${dayName(d.dayOfWeek - 2)} ${hh(ASK_HOUR)}` })}</p>}
            <ul className="mt-3 space-y-2">
              {d.pushes.map((p) => <PushRow key={p.key} p={p} when={`${dayName(d.dayOfWeek - 1)} · ${hh(p.hour)}`} groups={data.groups} onSaved={() => mutate()} />)}
            </ul>

            {d.decidedBy && d.decidedAt && (
              <p className="mt-2 text-xs text-ink-400">{t(d.state === 'approved' ? 'approvedBy' : 'skippedBy', { name: d.decidedBy })} · {time(d.decidedAt, locale)}</p>
            )}

            {gated && (
              <div className="mt-3 flex gap-2">
                {d.state !== 'approved' && (
                  <Button className="min-h-[44px] flex-1" disabled={busy !== null} onClick={() => send(d.date, 'POST', { date: d.date, action: 'approve' })}>
                    {busy === d.date ? <Spinner size={16} /> : t('approve')}
                  </Button>
                )}
                {d.state !== 'skipped' && (
                  <Button variant="secondary" className="min-h-[44px] flex-1 text-accent-red" disabled={busy !== null} onClick={() => send(d.date, 'POST', { date: d.date, action: 'skip' })}>
                    {t('skip')}
                  </Button>
                )}
                {d.state !== 'pending' && (
                  <Button variant="secondary" className="min-h-[44px]" disabled={busy !== null} onClick={() => send(d.date, 'POST', { date: d.date, action: 'reset' })}>
                    {tc('cancel')}
                  </Button>
                )}
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}


const HOURS = [5, 6, 7, 8, 9, 10, 12, 14, 16, 17, 18, 19, 20, 21];

/** One push as the runners will read it, with its switch and an inline editor (mockup screen 3). */
function PushRow({ p, when, groups, onSaved }: { p: ApprovalPush; when: string; groups: Array<{ id: string; name: string }>; onSaved: () => void }) {
  const t = useTranslations('approvePushes');
  const tc = useTranslations('common');
  const only = p.audienceId ? groups.find((g) => g.id === p.audienceId)?.name : null;
  // The server says these two in Hebrew (`when`, `audience`); here they follow the reader's language. How many it reaches is only there.
  const reached = /\d+/.exec(p.audience)?.[0];
  const audience = only ? t('onlyGroup', { name: only }) : p.key === 'eveningBefore' ? t('onlyNotAnswered')
    : reached ? t('allRunnersCount', { n: reached }) : t('allRunners');
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(p.title);
  const [body, setBody] = useState(p.body);
  const [hour, setHour] = useState(p.hour);
  const [aud, setAud] = useState<string | null>(p.audienceId);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const put = async (value: unknown) => {
    setBusy(true); setFailed(false);
    try {
      const res = await fetch('/api/week-setup/override', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ week: p.week, key: p.slot, value }) });
      if (!res.ok) throw new Error(String(res.status));
      setOpen(false); onSaved();
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  const save = () => put({
    off: p.off,
    title: title.trim() !== p.defaultTitle ? title : undefined,
    body: body.trim() !== p.defaultBody ? body : undefined,
    hour: hour !== p.defaultHour ? hour : undefined,
    audience: aud ?? undefined,
  });
  return (
    <li className={cn('rounded-xl bg-page px-3 py-2', p.off && 'opacity-60')}>
      <div className="flex items-center justify-between gap-2 text-2xs font-bold text-ink-400">
        <span>{when} · {audience}{p.edited && <span className="ms-1 text-amber-700">· {t('edited')}</span>}</span>
        <span className="flex items-center gap-3">
          <button type="button" disabled={busy} onClick={() => put(toggled({ ...p, audience: p.audienceId }, !p.off))}
            className="min-h-[32px] text-xs font-bold text-ink-500">{p.off ? t('offTurnOn') : t('turnOff')}</button>
          <button type="button" onClick={() => { setTitle(p.title); setBody(p.body); setHour(p.hour); setAud(p.audienceId); setOpen((o) => !o); }} className="min-h-[32px] text-xs font-bold text-brand-600">{open ? t('close') : t('edit')}</button>
        </span>
      </div>
      <p className="mt-0.5 text-sm font-bold text-ink-700">{p.title}</p>
      <p className="text-13 leading-snug text-ink-500">{p.body}</p>
      {open && (
        <div className="mt-2 space-y-2 border-t border-black/[0.06] pt-2">
          <label className="block text-2xs font-bold text-ink-400">{t('fieldTitle')}
            <input value={title} onChange={(e) => setTitle(e.target.value)} dir="auto" className="mt-0.5 w-full rounded-lg border border-black/10 bg-white px-2.5 py-2 text-sm text-ink-900" />
          </label>
          <label className="block text-2xs font-bold text-ink-400">{t('fieldText')}
            <textarea value={body} onChange={(e) => setBody(e.target.value)} dir="auto" rows={2} className="mt-0.5 w-full rounded-lg border border-black/10 bg-white px-2.5 py-2 text-sm text-ink-900" />
          </label>
          <div className="text-2xs font-bold text-ink-400">{t('hour')}</div>
          <div className="flex flex-wrap gap-1.5">
            {HOURS.map((h) => (
              <button key={h} type="button" onClick={() => setHour(h)}
                className={cn('min-h-[32px] rounded-full px-2.5 text-xs font-bold', hour === h ? 'bg-ink-900 text-white' : 'bg-white text-ink-700')}>
                <bdi dir="ltr">{String(h).padStart(2, '0')}:00</bdi>{h === p.defaultHour ? ` · ${t('usual')}` : ''}
              </button>
            ))}
          </div>
          <div className="text-2xs font-bold text-ink-400">{t('toWhom')}</div>
          <div className="flex flex-wrap gap-1.5">
            {[{ id: null as string | null, name: p.key === 'eveningBefore' ? t('notAnswered') : t('everyone') }, ...groups].map((g) => (
              <button key={g.id ?? 'all'} type="button" onClick={() => setAud(g.id)}
                className={cn('min-h-[32px] rounded-full px-2.5 text-xs font-bold', aud === g.id ? 'bg-ink-900 text-white' : 'bg-white text-ink-700')}>{g.id && resolveGroup(g.name).index >= 0 ? t('pack', { n: resolveGroup(g.name).index + 1 }) : g.name}</button>
            ))}
          </div>
          {failed && <p className="text-xs text-accent-red">{t('notSaved')}</p>}
          <div className="flex gap-2">
            <Button className="min-h-[40px] flex-1" disabled={busy} onClick={save}>{busy ? <Spinner size={16} /> : tc('save')}</Button>
            <Button variant="secondary" className="min-h-[40px]" disabled={busy} onClick={() => put(null)}>{t('backToDefault')}</Button>
          </div>
        </div>
      )}
    </li>
  );
}
