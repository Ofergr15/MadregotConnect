'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Send, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Sheet, Switch } from '@/components/ui';
import { apiHeaders } from '@/lib/api';
import { HOUR_PASSED } from '@/lib/publish/passed-hour';
import { gotNoAnswer } from '@/lib/no-answer';
import { cn } from '@/lib/utils';
import { addDays, israelHourToIso, israelParts } from '@/lib/week-setup/model';
import type { PlannedPoll } from '@/lib/week-setup/planned-polls';
import type { WeekSnapshot } from '@/lib/week-setup/server';
import { Btn, Field, dm, dowOf, hh, inputCls, useDayNames } from './parts';

/**
 * The Saturday screen's editors (stage 3 of week-setup v2, Ofer 10-24: "editing for the polls,
 * the photos, everything"): a poll written, scheduled and changed in place — out "with the
 * day-before notification", now, or at a day and hour (lib/week-setup/planned-polls) — and the
 * week's message, published or scheduled, without leaving the screen.
 */

type T = ReturnType<typeof useTranslations>;
type Lang = 'he' | 'en';
/** Not known whether it went, or it had gone already, or its hour has passed: `why` is the server's words, null when there was no answer at all. */
export type Unsure = { why: string | null };
type Run = (p: Promise<boolean | string | Unsure>) => Promise<boolean>;

/** false = failed; a string = it went, and this is what the sender must know (who can see the post). */
export async function call(url: string, method: string, body: unknown): Promise<boolean | string | Unsure> {
  const headers = await apiHeaders(true).catch(() => null);
  if (!headers) return false; // nothing was sent
  const res = await fetch(url, { method, headers, body: JSON.stringify(body) }).catch(() => null);
  const said = (await res?.json().catch(() => null)) as { notice?: unknown; code?: unknown; error?: unknown; message?: unknown } | null | undefined;
  if (!res || gotNoAnswer(res, said)) return { why: null };
  if (said?.code === 'poll_already_sent' && typeof said.message === 'string') return { why: said.message };
  if (said?.code === HOUR_PASSED.code) return { why: HOUR_PASSED.error };
  if (!res.ok) return typeof said?.code === 'string' && said.code.endsWith('_unsure') && typeof said.error === 'string' ? { why: said.error } : false;
  return typeof said?.notice === 'string' && said.notice ? said.notice : true;
}

/**
 * A sheet's send, one at a time: the ref stops a second tap that comes before the button is drawn as off. What went wrong
 * is said in the sheet, over which the screen's toast cannot be read.
 */
export function useSend(open: boolean, run: Run, onClose: () => void) {
  const t = useTranslations('weekSetup');
  const tp = useTranslations('publish');
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => { if (open) setWrong(null); }, [open]);
  /** The same for a send of more than one request. */
  const act = async (ask: () => Promise<boolean | string | Unsure>) => {
    if (busy.current) return;
    busy.current = true; setSending(true); setWrong(null);
    try {
      const out = await ask();
      if (typeof out === 'object') setWrong(out.why ?? tp('noAnswer'));
      else if (!out) setWrong(t('failed'));
      if (await run(Promise.resolve(out))) onClose();
    } finally { busy.current = false; setSending(false); }
  };
  const send = (url: string, method: string, body: () => unknown) => act(async () => {
    const got = await call(url, method, body());
    // Taking a poll back sends nothing, and it can be asked again.
    return method === 'DELETE' && typeof got === 'object' ? false : got;
  });
  return { sending, send, act, wrong: wrong && <p role="alert" className="mt-3 text-[13px] font-bold text-[#AD3838]">{wrong}</p> };
}

const HOURS = Array.from({ length: 18 }, (_, i) => i + 5);
const MIN30 = 30 * 60_000;

/** The week's days and the Saturday before it (a poll may go out tonight). */
const daysFor = (week: string) => Array.from({ length: 8 }, (_, i) => addDays(week, i - 1));

function DayHour({ lang, days, date, hour, onDate, onHour }: { lang: Lang; days: string[]; date: string; hour: number; onDate: (d: string) => void; onHour: (h: number) => void }) {
  const dayNames = useDayNames();
  return (
    <div className="flex gap-2">
      <select className={cn(inputCls, 'flex-[1.6]')} value={date} onChange={(e) => onDate(e.target.value)}>
        {days.map((x) => <option key={x} value={x}>{dayNames.long[dowOf(x)]} {dm(x)}</option>)}
      </select>
      <select className={cn(inputCls, 'flex-1')} value={hour} onChange={(e) => onHour(Number(e.target.value))} dir="ltr">
        {HOURS.map((h) => <option key={h} value={h}>{hh(h)}</option>)}
      </select>
    </div>
  );
}

export function PollSheet({ open, poll, d, t, lang, onClose, run }: {
  open: boolean; poll: PlannedPoll | null; d: WeekSnapshot; t: T; lang: Lang; onClose: () => void; run: Run;
}) {
  const dayNames = useDayNames();
  const { sending, send, wrong } = useSend(open, run, onClose);
  // A new poll's id is made here, so asking again after a lost answer is the same poll (api/week-setup/polls). Other words are another poll.
  const mine = useRef<{ said: string; id: string } | null>(null);
  // "With the day-before notification": that notification's own time this week, half an hour before it.
  const rides = useMemo(() => d.timeline.filter((r) => r.stage === 'dayBefore' && r.state !== 'sent' && r.state !== 'off').map((r) => {
    const at = Date.parse(israelHourToIso(r.date, r.hour)) - MIN30;
    return { key: `dayBefore:${r.teamDay}`, teamDay: r.teamDay!, sendAt: new Date(at).toISOString(), label: t('pollWithNotif', { day: dayNames.long[dowOf(r.date)], hour: hh(r.hour) }), past: at < Date.now() };
  }), [d.timeline, t, dayNames]);
  const days = daysFor(d.weekStart);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [when, setWhen] = useState<string>('now'); // 'now' | 'at' | dayBefore:N
  const [sendDate, setSendDate] = useState(d.weekStart);
  const [sendHour, setSendHour] = useState(8);
  const [closes, setCloses] = useState<'none' | 'at'>('none');
  const [closeDate, setCloseDate] = useState(d.weekStart);
  const [closeHour, setCloseHour] = useState(d.workoutHour);
  const [group, setGroup] = useState<string>('');
  const [multi, setMulti] = useState(false);
  const [anon, setAnon] = useState(false);
  const [feed, setFeed] = useState(true);
  useEffect(() => {
    if (!open) return;
    mine.current = null;
    if (poll) {
      setQuestion(poll.question); setOptions(poll.options.length >= 2 ? poll.options : [...poll.options, '', ''].slice(0, 2));
      setWhen(poll.rides ?? 'at');
      const s = israelParts(poll.sendAt); setSendDate(s.date); setSendHour(s.hour);
      if (poll.closesAt) { const c = israelParts(poll.closesAt); setCloses('at'); setCloseDate(c.date); setCloseHour(c.hour); } else setCloses('none');
      setGroup(poll.audienceType === 'group' ? poll.audienceId ?? '' : ''); setMulti(poll.multi); setAnon(poll.anonymous); setFeed(poll.feed);
    } else {
      const first = rides.find((r) => !r.past);
      setQuestion(''); setOptions(['', '']); setWhen(first ? first.key : 'now');
      setSendDate(d.weekStart); setSendHour(8);
      // Riding with a team day's notification: it closes when that session starts.
      if (first) { setCloses('at'); setCloseDate(addDays(d.weekStart, first.teamDay)); setCloseHour(d.workoutHour); } else setCloses('none');
      setGroup(''); setMulti(false); setAnon(false); setFeed(true);
    }
  }, [open, poll?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const ride = rides.find((r) => r.key === when);
  const sendAt = when === 'now' ? new Date().toISOString() : ride ? ride.sendAt : israelHourToIso(sendDate, sendHour);
  const closesAt = closes === 'at' ? israelHourToIso(closeDate, closeHour) : null;
  const clean = options.map((o) => o.trim()).filter(Boolean);
  const pastSend = when !== 'now' && Date.parse(sendAt) < Date.now();
  const badClose = !!closesAt && Date.parse(closesAt) <= Math.max(Date.parse(sendAt), Date.now()) + 5 * 60_000;
  const ok = !!question.trim() && clean.length >= 2 && !pastSend && !badClose;
  // Now: only the closing time has to be ahead of this moment.
  const okNow = !!question.trim() && clean.length >= 2 && !(closesAt && Date.parse(closesAt) <= Date.now() + 5 * 60_000);
  const idFor = () => {
    if (poll) return poll.id;
    const said = JSON.stringify([question.trim(), clean, group]);
    if (mine.current?.said !== said) mine.current = { said, id: crypto.randomUUID() };
    return mine.current.id;
  };
  const body = (now: boolean) => ({
    week: d.weekStart, now,
    poll: {
      id: idFor(), question, options: clean, closesAt, multi, anonymous: anon, feed,
      audienceType: group ? 'group' : 'all', audienceId: group || null, sendAt, ...(ride ? { rides: ride.key } : {}),
    },
  });
  const ask = (method: string, what: () => unknown) => send('/api/week-setup/polls', method, what);

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }} title={poll ? t('pollEdit') : t('pollNew')}>
      {open && (
        <div className="pb-2">
          <Field label={t('pollQuestion')}><textarea className={cn(inputCls, 'min-h-[64px] resize-none')} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} dir="auto" /></Field>
          <Field label={t('pollOptions')}>
            <div className="space-y-1.5">
              {options.map((o, i) => (
                <div key={i} className="flex gap-1.5">
                  <input className={inputCls} value={o} onChange={(e) => setOptions((v) => v.map((x, k) => (k === i ? e.target.value : x)))} maxLength={80} dir="auto" />
                  {options.length > 2 && (
                    <button type="button" aria-label="✕" onClick={() => setOptions((v) => v.filter((_, k) => k !== i))} className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#F2F3F6] text-ink-500"><X className="h-4 w-4" /></button>
                  )}
                </div>
              ))}
              {options.length < 8 && <button type="button" onClick={() => setOptions((v) => [...v, ''])} className="min-h-[40px] text-[13.5px] font-bold text-brand-600">{t('pollAddOption')}</button>}
            </div>
          </Field>
          <Field label={t('pollWhen')}>
            <select className={inputCls} value={when} onChange={(e) => setWhen(e.target.value)}>
              {rides.map((r) => <option key={r.key} value={r.key} disabled={r.past}>{r.label}</option>)}
              <option value="now">{t('pollNow')}</option>
              <option value="at">{t('pollAt')}</option>
            </select>
          </Field>
          {when === 'at' && <div className="mt-1.5"><DayHour lang={lang} days={days} date={sendDate} hour={sendHour} onDate={setSendDate} onHour={setSendHour} /></div>}
          <Field label={t('pollCloses')}>
            <select className={inputCls} value={closes} onChange={(e) => setCloses(e.target.value as 'none' | 'at')}>
              <option value="none">{t('pollOpenEnded')}</option>
              <option value="at">{t('pollAt')}</option>
            </select>
          </Field>
          {closes === 'at' && <div className="mt-1.5"><DayHour lang={lang} days={days.slice(1)} date={closeDate} hour={closeHour} onDate={setCloseDate} onHour={setCloseHour} /></div>}
          <Field label={t('pollAudience')}>
            <select className={inputCls} value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">{t('pollAll')}</option>
              {d.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
          <div className="mt-3 flex items-center justify-between text-sm font-semibold text-ink-900"><span>{t('pollMulti')}</span><Switch checked={multi} onChange={setMulti} activeColor="bg-[#15803d]" /></div>
          <div className="mt-3 flex items-center justify-between text-sm font-semibold text-ink-900"><span>{t('pollAnon')}</span><Switch checked={anon} onChange={setAnon} activeColor="bg-[#15803d]" /></div>
          <div className="mt-3 flex items-center justify-between text-sm font-semibold text-ink-900"><span>{t('pollFeed')}</span><Switch checked={feed} onChange={setFeed} activeColor="bg-[#15803d]" /></div>
          {(pastSend || badClose) && <p className="mt-2 text-[12.5px] font-bold text-[#AD3838]">{t('pastTime')}</p>}
          {wrong}
          <div className="mt-4 flex gap-2">
            {when !== 'now' && <Btn icon={Check} disabled={!ok || sending} onClick={() => ask('POST', () => body(false))}>{t('pollSchedule')}</Btn>}
            <Btn kind={when === 'now' ? 'pri' : 'sec'} icon={Send} disabled={!okNow || sending}
              onClick={() => ask('POST', () => body(true))}>{t('pollSendNow')}</Btn>
          </div>
          {poll && (
            <div className="mt-3.5 flex justify-center">
              <button type="button" disabled={sending} className="flex min-h-[40px] items-center gap-1.5 text-[13.5px] font-bold text-[#AD3838] disabled:opacity-50"
                onClick={() => ask('DELETE', () => ({ week: d.weekStart, id: poll.id }))}><Trash2 className="h-4 w-4" />{t('pollDelete')}</button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

export function MessageSheet({ open, d, t, lang, onClose, run }: { open: boolean; d: WeekSnapshot; t: T; lang: Lang; onClose: () => void; run: Run }) {
  const { sending, send, wrong } = useSend(open, run, onClose);
  const [text, setText] = useState('');
  const [later, setLater] = useState(false);
  const [date, setDate] = useState(d.weekStart);
  const [hour, setHour] = useState(8);
  const [push, setPush] = useState(true);
  const [group, setGroup] = useState('');
  useEffect(() => { if (open) { setText(''); setLater(false); setDate(d.weekStart); setHour(8); setPush(true); setGroup(''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const at = later ? israelHourToIso(date, hour) : null;
  const past = !!at && Date.parse(at) < Date.now() + 60_000;
  // A scheduled message is a scheduled push (api/admin/publish/message): later needs the push.
  const ok = !!text.trim() && !past && (!later || push);
  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }} title={t('msgTitle')}>
      {open && (
        <div className="pb-2">
          <Field label={t('msgText')}><textarea className={cn(inputCls, 'min-h-[110px] resize-none')} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} dir="auto" /></Field>
          <Field label={t('msgWhen')}>
            <select className={inputCls} value={later ? 'at' : 'now'} onChange={(e) => setLater(e.target.value === 'at')}>
              <option value="now">{t('pollNow')}</option>
              <option value="at">{t('pollAt')}</option>
            </select>
          </Field>
          {later && <div className="mt-1.5"><DayHour lang={lang} days={daysFor(d.weekStart)} date={date} hour={hour} onDate={setDate} onHour={setHour} /></div>}
          <Field label={t('pollAudience')}>
            <select className={inputCls} value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">{t('pollAll')}</option>
              {d.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
          <div className="mt-3 flex items-center justify-between text-sm font-semibold text-ink-900"><span>{t('msgPush')}</span><Switch checked={push} onChange={setPush} activeColor="bg-[#15803d]" /></div>
          {past && <p className="mt-2 text-[12.5px] font-bold text-[#AD3838]">{t('pastTime')}</p>}
          {wrong}
          <div className="mt-4 flex gap-2">
            <Btn icon={later ? Check : Send} disabled={!ok || sending} onClick={() => send('/api/admin/publish/message', 'POST', () => ({
              text: text.trim(), push, scheduleAt: later ? at : null,
              audience: group ? { mode: 'groups', groupIds: [group] } : { mode: 'all' },
            }))}>{later ? t('msgSchedule') : t('msgPublish')}</Btn>
          </div>
        </div>
      )}
    </Sheet>
  );
}
