'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { WatchNotes, type WatchNoteSource } from '@/components/WatchNotes';
import { Button } from '@/components/ui/button';
import type { GroupedWeeklyPlans } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { COACH_ID } from '@/lib/constants';
import { reasonText } from '@/lib/day-session/watch-status';
import { gotNoAnswer } from '@/lib/no-answer';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';
import type { PaceGroupSource } from '@/lib/plans/pace-group';
import { packCopies } from '@/lib/plans/pack-copies';
import type { PlanWatchStatus } from '@/lib/plans/watch-status';
import { israelToday } from '@/lib/utils';
import { PACKS, cutBatches, keepMark, lineSlots, linesFor, messagesOf, outcomeOf, planMove, planSend, ranOf, readMark, replacedFor, sendDays, sendPeople, waitingMessagesOf, type Move, type Ran, type SendMark, type SendPerson, type SendPlan } from '@/lib/web-admin/week-send';
import { WeekSendLines } from './WeekSendLines';
import { WeekSendMove } from './WeekSendMove';

/** One runner in the send's answer. `messageWaits`: their message goes out only after an approval. Not there = the words as they are today. */
interface Answer extends WatchNoteSource { athleteId: string; status: 'success' | 'failed' | 'skipped'; error?: string; skipped?: string; nothingNew?: boolean; messageWaits?: unknown }
interface Row { id: string; name: string; kind: 'sent' | 'failed' | 'left' | 'sending' | 'unsure'; why?: string; answer?: Answer }
/** All that a choice is made on, read together: a part that was not read is "not read", never "nobody". */
interface Club { planId: string; copies: GroupedWeeklyPlans; people: SendPerson[]; sent: PlanWatchStatus; approval: MessageApproval | undefined; /** The week's quality days: the star in a message. Not this person's to read = none. */ quality: number[]; /** What was run: read only for a move. */ ran?: Ran }
/** Who and which days the confirm step is about. `again`: those that failed, sent to once more. */
interface Ask { who: ReadonlySet<string>; days: number[]; again: boolean; move?: Move }
type Phase = 'closed' | 'pick' | 'move' | 'confirm' | 'sending' | 'done' | 'doubt';

const LEFT_OUT = ['not-approved', 'not-in-pace-group', 'monitor-only', 'own-week'] as const;
const line = 'flex min-h-11 items-center gap-2 text-sm text-ink-900';
const box = 'h-5 w-5 shrink-0 accent-brand';

async function read(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { headers: await bearerHeaders(false), cache: 'no-store' });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** The week as it is out now, the runners, and what their watches hold. 'notOut' = it is not with the runners. */
async function readClub(week: string): Promise<Club | 'notOut' | null> {
  const [plans, athletes, groups] = await Promise.all([
    read(`/api/plans?coach_id=${COACH_ID}&week_start_date=${week}`), read(`/api/athletes?coach_id=${COACH_ID}`), read(`/api/groups?coach_id=${COACH_ID}`),
  ]);
  const packs = groups?.groups as PaceGroupSource[] | undefined;
  if (!Array.isArray(plans?.plans) || !Array.isArray(athletes?.athletes) || !packs?.length) return null;
  const row = (plans.plans as Array<{ id: string; week_start_date: string; status: string; parsed_workouts: unknown }>).find((p) => p.week_start_date === week);
  const copies = row && (row.status === 'pushed' || row.status === 'partial') ? packCopies(row.parsed_workouts) : null;
  if (!row || !copies) return 'notOut';
  const [sent, changes, quality] = await Promise.all([read(`/api/plans/watch-status?planId=${row.id}&weekStart=${week}`), read(`/api/watch/changes?planId=${row.id}`), read(`/api/quality-session/plan-days?week=${week}`)]);
  if (!Array.isArray(sent?.runners)) return null;
  return {
    planId: row.id, copies, people: sendPeople(athletes.athletes as never, packs), sent: sent as unknown as PlanWatchStatus,
    approval: changes ? changes.messageApproval as MessageApproval | undefined : 'unread',
    quality: Array.isArray(quality?.days) ? quality.days as number[] : [],
  };
}

/** Days or people of a week that is out, to the watches: chosen, said back in full, and only then sent. Not a publish: the week stays as it is. */
export function WeekSend({ week, disabled, notInIt }: { week: string; disabled: boolean; /** The table holds changes, or a draft, that are not in the week that is out. */ notInIt: boolean }) {
  const t = useTranslations('webAdmin.week.send');
  const locale = useLocale();
  const [phase, setPhase] = useState<Phase>('closed');
  const [club, setClub] = useState<Club | null>(null);
  const [days, setDays] = useState<number[]>([]);
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const [notify, setNotify] = useState(true);
  const [plan, setPlan] = useState<SendPlan | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  /** The last send of this page, and who had no watch in the first one. */
  const [posted, setPosted] = useState<(Pick<SendPlan, 'batches' | 'noWatch' | 'move'> & { lines: Record<string, string>; /** Whether its message waited. */ approval: MessageApproval | undefined }) | null>(null);
  /** Everybody read so far: whoever left meanwhile is still said by name. */
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [rows, setRows] = useState<Row[]>([]);
  const [mark, setMark] = useState<SendMark | null>(null);
  /** The days of the send that is shown, for sending again. */
  const [sentDays, setSentDays] = useState<number[]>([]);
  const [sentMove, setSentMove] = useState<Move | undefined>();
  /** The coach's own lines for the message, by the place of the workout in the week. For these people only: back to the choice = empty. */
  const [lines, setLines] = useState<Record<string, string>>({});
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** One request at a time, from the tap itself: a second tap comes before the page is drawn again. */
  const going = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const dayName = (d: number) => {
    const at = new Date(`${week}T12:00:00Z`);
    at.setUTCDate(at.getUTCDate() + d);
    return at.toLocaleDateString(locale === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'numeric' });
  };
  const dayNames = (list: number[]) => [...list].sort((a, b) => a - b).map(dayName).join(', ');
  const nameList = (list: Array<{ name: string }>) => list.map((p) => p.name).join(', ');

  /** Read again before each step that counts on it. */
  const fresh = useCallback(async (moving = false): Promise<Club | null> => {
    setReading(true);
    setError(null);
    let c = await readClub(week);
    const ran = moving && c && c !== 'notOut' ? ranOf(await read(`/api/plans/${c.planId}/matches`)) : undefined;
    if (!alive.current) return null;
    setReading(false);
    if (!c || c === 'notOut') { setError(t(c ? 'notOut' : 'notRead')); return null; }
    if (ran === null) { setError(t('move.ranUnread')); return null; }
    if (ran) c = { ...c, ran };
    setClub(c);
    setNames((was) => new Map([...was, ...c.people.map((p) => [p.id, p.name] as const)]));
    return c;
  }, [week, t]);

  /** The answer was lost: what came of the send is read from the record of the sends. Nothing is sent. */
  const look = async (m: SendMark, c?: Club) => {
    const now = c ?? await fresh();
    if (!now) return;
    const next = m.people.map((p): Row => ({ id: p.id, name: now.people.find((x) => x.id === p.id)?.name ?? '', kind: outcomeOf(m, p.id, now.sent.runners) }));
    setRows((was) => [...was.filter((r) => !next.some((n) => n.id === r.id)), ...next]);
    if (next.some((r) => r.kind === 'sending')) { setPhase('doubt'); return; }
    keepMark(week, null);
    setMark(null);
    setPhase('done');
  };

  const open = async () => {
    const left = readMark(week);
    const c = await fresh();
    if (!c) return;
    setDays([]); setIds(new Set()); setRows([]); setPlan(null); setAsk(null); setPosted(null); setSentMove(undefined); setLines({});
    if (left && left.planId === c.planId) { setMark(left); setNotify(left.notify); setSentDays([...new Set(left.people.flatMap((p) => p.days))]); setSentMove(left.move); await look(left, c); } else setPhase('pick');
  };

  /** The choice against the week and the packs as they are now, with the days that are not over yet. */
  const planNow = (c: Club, who: ReadonlySet<string>, chosen: number[], move?: Move) => {
    if (move) return { open: [move.to], plan: planMove(c.copies, c.people, move, week, israelToday(), c.ran!, c.sent.runners) };
    const open = sendDays(c.copies, week, israelToday()).filter((d) => !d.past && chosen.includes(d.day)).map((d) => d.day);
    return { open, plan: planSend(c.copies, c.people, who, open) };
  };

  /** Only from `send` and `retry`, which hold `going`. */
  const post = async (c: Club, p: SendPlan, chosen: number[], again: boolean, move: Move | undefined, own: Record<string, string>) => {
    setError(null); setPhase('sending');
    const refused = (why: string) => { keepMark(week, null); setMark(null); setError(why); setPhase(again ? 'done' : 'confirm'); };
    const headers = await bearerHeaders(true).catch(() => null);
    if (!alive.current) return;
    if (!headers) { refused(t('refused')); return; } // it never left
    const m: SendMark = { planId: c.planId, startedAt: Date.now(), notify, ...(move ? { move } : {}), people: p.goes.map((x) => ({ id: x.id, days: x.days, was: c.sent.runners.find((r) => r.athleteId === x.id)?.at ?? null })) };
    keepMark(week, m);
    setMark(m); setSentDays(chosen); setSentMove(move); setPosted((was) => ({ batches: p.batches, move: p.move, lines: own, approval: waitsFor(c, p), noWatch: again ? was?.noWatch ?? [] : p.noWatch }));
    const res = await fetch('/api/garmin/push-workouts', {
      method: 'POST', headers,
      body: JSON.stringify({ planId: c.planId, weekStartDate: week, notifyAthletes: notify, batches: p.batches, wholeWeek: false, ...(again ? { resend: true } : {}), ...(notify && Object.keys(own).length ? { notifyLines: own } : {}) }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { results?: Answer[]; error?: string } | null;
    if (!alive.current) return; // the mark stays: opened again, it is looked up
    // No answer, or one that does not say what was done: never "failed", and never sent again by itself.
    if (!res || gotNoAnswer(res, body) || res.status === 500 || (res.ok && !Array.isArray(body?.results))) { setPhase('doubt'); return; }
    if (!res.ok) { refused(body?.error || t('refused')); return; }
    keepMark(week, null);
    setMark(null);
    const results = body!.results!;
    const next = p.goes.map((x): Row => {
      const mine = results.filter((r) => r.athleteId === x.id);
      const r = mine.find((a) => a.status === 'failed') ?? mine[0];
      if (!r) return { id: x.id, name: x.name, kind: 'failed', why: t('noLine') };
      const base = { id: x.id, name: x.name, answer: r };
      if (r.status === 'skipped') return { ...base, kind: 'left', why: t((LEFT_OUT as readonly string[]).includes(r.skipped ?? '') ? `left.${r.skipped}` : 'left.other') };
      if (r.status === 'failed') return { ...base, kind: 'failed', why: reasonText(r.error ?? null) };
      return r.nothingNew ? { ...base, kind: 'left', why: t('left.nothingNew') } : { ...base, kind: 'sent' };
    });
    setRows((was) => [...was.filter((r) => !next.some((n) => n.id === r.id)), ...next]);
    setPhase('done');
  };

  const toConfirm = async () => {
    const c = await fresh();
    if (!c) return;
    const now = planNow(c, ids, days);
    setDays(now.open); setAsk({ who: ids, days: now.open, again: false }); setPlan(now.plan);
    setPhase('confirm');
  };

  const openMove = async () => { if (await fresh(true)) setPhase('move'); };
  const confirmMove = async (move: Move) => {
    const c = await fresh(true);
    if (!c) return;
    const now = planNow(c, new Set([move.id]), [move.to], move);
    setAsk({ who: new Set([move.id]), days: now.open, again: false, move }); setPlan(now.plan);
    setPhase('confirm');
  };

  /** One person alone hears without an approval (api/garmin/push-workouts). */
  const waitsFor = (c: Club, p: SendPlan) => (p.goes.length > 1 ? c.approval : undefined);

  /** What goes out is what was confirmed: read once more first, and anything that changed is shown again instead of sent. */
  const send = async () => {
    if (going.current || !club || !plan || !ask) return;
    going.current = true;
    try {
      const c = await fresh(!!ask.move);
      if (!c) return;
      const now = planNow(c, ask.who, ask.days, ask.move);
      // Who has an earlier copy decides which words they read, and what the step says of it.
      const copyOf = (p: SendPlan, of: Club) => { const h = replacedFor(p, of.sent.runners); return [[...h.yes], [...h.maybe]]; };
      const same = JSON.stringify([now.plan.goes, now.plan.batches, now.plan.move, copyOf(now.plan, c)]) === JSON.stringify([plan.goes, plan.batches, plan.move, copyOf(plan, club)]) && (!notify || plan.goes.length < 2 || c.approval === club.approval);
      if (same) { await post(c, now.plan, now.open, ask.again, ask.move, linesFor(now.plan.batches, lines)); return; }
      if (!ask.again && !ask.move) setDays(now.open);
      setAsk({ ...ask, days: now.open }); setPlan(now.plan); setError(t('changed'));
    } finally { going.current = false; }
  };

  const failed = rows.filter((r) => r.kind === 'failed');
  /** Those that failed and nobody else, with the days that are not over yet. Other workouts than they were sent, or not known: confirmed first. */
  const retry = async () => {
    if (going.current || reading) return;
    going.current = true;
    try {
      const who = new Set(failed.map((r) => r.id));
      const c = await fresh(!!sentMove);
      if (!c) return;
      const now = planNow(c, who, sentDays, sentMove);
      if (!now.plan.goes.length) { setError(t('nothingLeft')); return; }
      if (posted && JSON.stringify(now.plan.batches) === JSON.stringify(cutBatches(posted.batches, who, now.open)) && JSON.stringify(now.plan.move?.holds) === JSON.stringify(posted.move?.holds)
        // A line that was to go at once, and now is to be read by an approver first: said before it goes.
        && (!waitsFor(c, now.plan) || waitsFor(c, now.plan) === posted.approval || !Object.keys(posted.lines).length)) {
        await post(c, now.plan, now.open, true, sentMove, linesFor(now.plan.batches, posted.lines)); return;
      }
      setAsk({ who, days: now.open, again: true, move: sentMove }); setPlan(now.plan); setPhase('confirm');
      if (posted) setError(t('changed'));
    } finally { going.current = false; }
  };
  const close = () => { setPhase('closed'); setRows([]); setPlan(null); setAsk(null); setPosted(null); setError(null); };
  const toggle = (list: string[], on: boolean) => setIds((was) => { const next = new Set(was); for (const id of list) if (on) next.add(id); else next.delete(id); return next; });

  const allDays = club ? sendDays(club.copies, week, israelToday()) : [];
  const had = plan && club ? replacedFor(plan, club.sent.runners) : null;
  const waits = plan && club ? waitsFor(club, plan) : undefined;
  // Packs with other days than each other: each one's own, or the line says more than some of them get.
  const packDays = plan ? PACKS.flatMap((pack, i) => { const one = plan.goes.find((p) => p.pack === pack); return one ? [{ n: i + 1, days: one.days }] : []; }) : [];
  const sameDays = packDays.every((p) => dayNames(p.days) === dayNames(packDays[0].days));
  const said = new Set(plan ? [...plan.goes, ...plan.noWatch, ...plan.noWorkout].map((p) => p.id) : []);
  const left = [...(ask?.who ?? [])].filter((id) => !said.has(id)).flatMap((id) => { const name = names.get(id); return name ? [{ name }] : []; });
  const outside = club?.people.filter((p) => !p.pack) ?? [];

  return (
    <section aria-label={t('title')} className="mt-4 rounded-card bg-card p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-bold text-ink-900">{t('title')}</h2>
        {phase === 'closed' && <Button variant="secondary" size="sm" disabled={disabled || reading} onClick={() => void open()}>{t('open')}</Button>}
      </div>
      {reading && <p role="status" className="mt-2 text-sm text-ink-700">{t('reading')}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-accent-red">{error}</p>}

      {phase === 'pick' && club && (
        <>
          <p className="mt-2 text-sm text-ink-700">{t(notInIt ? 'whatNotIn' : 'what')}</p>
          <fieldset className="mt-4">
            <legend className="text-sm font-bold text-ink-900">{t('days')}</legend>
            {allDays.map((d) => (
              <label key={d.day} className={line}>
                <input type="checkbox" className={box} disabled={d.past} checked={days.includes(d.day)} onChange={(e) => setDays(e.target.checked ? [...days, d.day] : days.filter((x) => x !== d.day))} />
                <span className={d.past ? 'text-ink-500' : undefined}>{dayName(d.day)} · <bdi>{d.names.join(', ')}</bdi>{d.past && ` · ${t('past')}`}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="mt-4">
            <legend className="text-sm font-bold text-ink-900">{t('people')}</legend>
            {PACKS.map((pack, i) => {
              const mine = club.people.filter((p) => p.pack === pack);
              const on = mine.filter((p) => ids.has(p.id)).length;
              if (!mine.length) return null;
              return (
                <div key={pack} className="mt-2">
                  <label className={`${line} font-bold`}>
                    <input type="checkbox" className={box} checked={on === mine.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < mine.length; }} onChange={(e) => toggle(mine.map((p) => p.id), e.target.checked)} />
                    {t('pack', { n: i + 1, on, all: mine.length })}
                  </label>
                  <div className="grid grid-cols-2 gap-x-4 ps-7 lg:grid-cols-4">
                    {mine.map((p) => (
                      <label key={p.id} className={line}>
                        <input type="checkbox" className={box} checked={ids.has(p.id)} onChange={(e) => toggle([p.id], e.target.checked)} />
                        <span><bdi>{p.name}</bdi>{!p.hasWatch && <span className="text-ink-500"> · {t('noWatchTag')}</span>}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {outside.length > 0 && <p className="mt-2 text-sm text-ink-700">{t('outside', { names: nameList(outside) })}</p>}
          </fieldset>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" disabled={disabled || reading || !days.length || !ids.size} onClick={() => void toConfirm()}>{t('next')}</Button>
            <Button variant="secondary" size="sm" onClick={close}>{t('close')}</Button>
          </div>
          <div className="mt-4 border-t border-page pt-3">
            <Button variant="secondary" size="sm" disabled={disabled || reading} onClick={() => void openMove()}>{t('move.open')}</Button>
          </div>
        </>
      )}

      {phase === 'move' && club?.ran && (
        <WeekSendMove copies={club.copies} people={club.people} ran={club.ran} runners={club.sent.runners} week={week} first={ask?.move} dayName={dayName} disabled={disabled || reading}
          onNext={(m) => void confirmMove(m)} onBack={() => { setError(null); setAsk(null); setPhase('pick'); }} />
      )}

      {phase === 'confirm' && plan && (
        <div role="group" aria-label={t('confirmTitle')} className="mt-3 space-y-2 text-sm text-ink-900">
          <p className="font-bold">{t('confirmTitle')}</p>
          <p>{t('toPeople', { count: plan.goes.length })}{plan.goes.length > 0 && <>: <bdi>{nameList(plan.goes)}</bdi></>}</p>
          {plan.move && (
            <>
              <p>{t('move.line', { what: plan.move.what, from: dayName(plan.move.from), to: dayName(plan.move.to) })}</p>
              <p>{plan.move.holds.length ? t('move.holds', { names: plan.move.holds.join(', ') }) : t(plan.move.other ? 'move.holdsOther' : 'move.holdsNone')}</p>
              <p>{t('move.watch')}</p>
            </>
          )}
          {ask?.move && !plan.goes.length && plan.noWorkout.length > 0 && <p>{t('move.cannot')}</p>}
          {!plan.move && packDays.length > 0 && sameDays && <p>{t('toDays', { days: dayNames(packDays[0].days) })}</p>}
          {!sameDays && packDays.map((p) => <p key={p.n}>{t('toDaysPack', { n: p.n, days: dayNames(p.days) })}</p>)}
          {plan.goes.length > 0 && <p>{t('toWatches')}</p>}
          {plan.goes.length > 0 && <p>{t('leftOut')}</p>}
          {!plan.move && !!had?.yes.size && <p>{t('before', { count: had.yes.size })}</p>}
          {plan.noWatch.length > 0 && <p>{t('noWatch', { names: nameList(plan.noWatch) })}</p>}
          {!ask?.move && plan.noWorkout.length > 0 && <p>{t('noWorkout', { names: nameList(plan.noWorkout) })}</p>}
          {left.length > 0 && <p>{t('gone', { names: nameList(left) })}</p>}
          {plan.goes.length > 0 && (
            <>
              <label className={line}>
                <input type="checkbox" className={box} disabled={reading} checked={notify} onChange={(e) => setNotify(e.target.checked)} />
                {t('notify')}
              </label>
              <p className="text-ink-700">{t(!notify ? 'messageNone' : waits === 'needed' ? 'messageWaits' : waits === 'unread' ? 'messageUnread' : 'messageGoes')}</p>
              {notify && club && had && (
                <WeekSendLines waits={waits} either={had.maybe.size > 0} slots={lineSlots(plan.batches, club.quality)} typed={lines} disabled={reading} dayName={dayName} onType={(key, v) => setLines((was) => ({ ...was, [key]: v }))}
                  messages={waits ? waitingMessagesOf(plan, had, linesFor(plan.batches, lines), { week, again: !!ask?.again }) : messagesOf(plan, had, linesFor(plan.batches, lines), { week, today: israelToday(), qualityDows: club.quality })} />
              )}
            </>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {plan.goes.length > 0 && <Button variant="secondary" size="sm" disabled={disabled || reading} onClick={() => void send()}>{t('sendNow', { count: plan.goes.length })}</Button>}
            <Button variant="secondary" size="sm" disabled={reading} onClick={() => { setError(null); if (!ask?.again) setLines({}); setPhase(ask?.again ? 'done' : ask?.move ? 'move' : 'pick'); }}>{t(ask?.again ? 'backToResult' : 'back')}</Button>
          </div>
        </div>
      )}

      {phase === 'sending' && <p role="status" className="mt-3 text-sm text-ink-900">{t('sending')}</p>}

      {phase === 'doubt' && mark && (
        <div role="alert" className="mt-3 text-sm text-ink-900">
          <p>{t('doubt')}</p>
          <Button variant="secondary" size="sm" className="mt-2" disabled={reading} onClick={() => void look(mark)}>{t('look')}</Button>
        </div>
      )}

      {(phase === 'done' || phase === 'doubt') && rows.length > 0 && (
        <div className="mt-3 text-sm text-ink-900">
          <p role="status" className="font-bold">{t('result', { sent: rows.filter((r) => r.kind === 'sent').length, failed: failed.length })}</p>
          <ul className="mt-2 space-y-1">
            {rows.map((r) => <li key={r.id}><bdi>{r.name}</bdi> · <span className={r.kind === 'failed' ? 'text-accent-red' : 'text-ink-700'}>{t(`kind.${r.kind}`)}{r.why && `: ${r.why}`}</span></li>)}
            {posted?.noWatch.map((p) => <li key={p.id}><bdi>{p.name}</bdi> · <span className="text-ink-700">{t('noWatchTag')}</span></li>)}
          </ul>
          {rows.some((r) => r.answer?.messageWaits === true) && <p className="mt-2">{t('messageWaits')}</p>}
          <WatchNotes results={rows.flatMap((r) => (r.answer ? [{ ...r.answer, athleteName: r.name, messageWaits: undefined }] : []))} className="mt-2 space-y-1 text-ink-700" />
        </div>
      )}
      {phase === 'done' && (
        <div className="mt-3 flex flex-wrap gap-2">
          {failed.length > 0 && <Button variant="secondary" size="sm" disabled={disabled || reading} onClick={() => void retry()}>{t('retry', { count: failed.length })}</Button>}
          <Button variant="secondary" size="sm" onClick={close}>{t('close')}</Button>
        </div>
      )}
    </section>
  );
}
