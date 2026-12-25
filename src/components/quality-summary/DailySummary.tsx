'use client';

// "סיכום יומי" (item 161), as drawn in madregot-daily-summary-25-12: one day with a marked workout, per pack and academy
// level, and the marked days before it. Counts only: no names, no score, no colour of good or bad. What the server
// withholds is said with its reason, never as a zero.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ClipboardList } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { formatPace } from '@/lib/pace/format';
import type { Answers, Counts, GroupSummary, PlanActual, VsPlan } from '@/lib/quality-session/team-summary';
import { dowOf, mayOpen, readHistory, shortDate, weekDays, weekStep, type HistoryAnswer, type HistoryDay, type SummaryAnswer } from '@/lib/quality-session/summary-view';
import { StaffBack } from '@/components/staff/StaffBack';
import { addDaysToDateStr, cn, israelToday } from '@/lib/utils';

const HISTORY = 5;
const FRESH_MS = 120_000;
const CARD = 'rounded-card bg-card p-4';
const n = (chunks: ReactNode) => <bdi dir="ltr">{chunks}</bdi>;
const Ltr = ({ children }: { children: ReactNode }) => <bdi dir="ltr">{children}</bdi>;
type T = ReturnType<typeof useTranslations<'dailySummary'>>;

async function readJson(path: string): Promise<HistoryAnswer> {
  const res = await fetch(path, { headers: await apiHeaders(), cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  return res.json() as Promise<HistoryAnswer>;
}

/** The marked days, newest first, page after page. */
function useHistory(before: string) {
  const [days, setDays] = useState<HistoryDay[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'reading' | 'read' | 'failed'>('reading');
  const load = useCallback(async (from: string, first: boolean) => {
    setState('reading');
    try {
      const page = await readHistory(readJson, from, HISTORY);
      setDays((old) => (first ? page.days : [...old, ...page.days]));
      setNext(page.next);
      setState('read');
    } catch {
      setNext(from); // the same page again
      setState('failed');
    }
  }, []);
  useEffect(() => { void load(before, true); }, [before, load]);
  return { days, next, state, more: () => { if (next) void load(next, days.length === 0); } };
}

export function DailySummary({ date, onDate }: { date: string; onDate: (date: string) => void }) {
  const t = useTranslations('dailySummary');
  const th = useTranslations('staffHub');
  const locale = useLocale();
  const today = israelToday();
  const { data, error, mutate } = useApi<SummaryAnswer>(`/api/quality-summary?date=${date}`, { refreshInterval: FRESH_MS });
  // The hook may still hold the day that was open before this one.
  const answer = data?.date === date ? data : undefined;
  const history = useHistory(addDaysToDateStr(today, 1));
  const status = (error as { status?: number } | undefined)?.status;
  const refused = status === 401 || status === 403;

  return (
    <div className="pb-10" dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <StaffBack />
      <div className="flex items-center gap-3 pb-3.5">
        <span className="grid h-11 w-11 place-items-center rounded-[12px] bg-brand-600 text-white"><ClipboardList className="h-5 w-5" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold leading-tight text-ink-900">{t('title')}</h1>
      </div>
      {refused && !answer ? <p role="alert" className={cn(CARD, 'text-[14px] text-ink-700')}>{th('staffOnly')}</p> : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_310px] lg:gap-4">
          <div className="grid min-w-0 content-start gap-3">
            <WeekStrip t={t} date={date} today={today} marked={answer?.weekMarked ?? (data && weekDays(date).includes(data.date) ? data.weekMarked : [])} onDate={onDate} />
            {answer ? <Day t={t} answer={answer} today={today} onDate={onDate} />
              : error ? (
                <Empty title={t('failedTitle')} body={t('failedBody')} alert>
                  <button type="button" onClick={() => void mutate()} className="mt-3.5 inline-flex min-h-[44px] items-center justify-center rounded-pill bg-ink-900 px-6 font-bold text-white">{t('retry')}</button>
                </Empty>
              ) : <div data-testid="day-loading" aria-busy="true" className="h-56 animate-pulse rounded-card bg-card" />}
          </div>
          <History t={t} history={history} date={date} onDate={onDate} />
        </div>
      )}
    </div>
  );
}

function WeekStrip({ t, date, today, marked, onDate }: { t: T; date: string; today: string; marked: string[]; onDate: (d: string) => void }) {
  const days = weekDays(date);
  const [back, ahead] = [weekStep(date, -1, today), weekStep(date, 1, today)];
  const arrow = 'grid h-11 w-11 place-items-center rounded-full text-ink-900 active:bg-page disabled:opacity-30';
  return (
    <section className={CARD}>
      <div className="flex items-center justify-between text-ink-900">
        <button type="button" aria-label={t('prevWeek')} disabled={!back} onClick={() => back && onDate(back)} className={arrow}><ChevronRight className="h-5 w-5 ltr:rotate-180" aria-hidden /></button>
        <b className="font-bold"><Ltr>{`${shortDate(days[0])}–${shortDate(days[6])}`}</Ltr></b>
        <button type="button" aria-label={t('nextWeek')} disabled={!ahead} onClick={() => ahead && onDate(ahead)} className={arrow}><ChevronLeft className="h-5 w-5 ltr:rotate-180" aria-hidden /></button>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map((d) => {
          const on = marked.includes(d);
          return (
            <button key={d} type="button" disabled={!mayOpen(d, today)} aria-pressed={d === date} onClick={() => onDate(d)}
              aria-label={`${t(`day.${dowOf(d)}`)} ${shortDate(d)}${on ? `, ${t('markedKey')}` : ''}`}
              className={cn('flex min-h-[62px] flex-col items-center justify-center rounded-2xl border-[1.5px] leading-tight disabled:opacity-40',
                d === date ? 'border-[#F5C04A] bg-[#FFF3D6] text-ink-900' : 'border-transparent', on || d === date ? 'text-ink-900' : 'text-[#5F5F5F]')}>
              <small className="text-[12px]">{t(`dayShort.${dowOf(d)}`)}</small>
              <span className={on || d === date ? 'font-bold' : ''}><Ltr>{Number(d.slice(8, 10))}</Ltr></span>
              <i aria-hidden className={cn('mt-1 h-1.5 w-1.5 rounded-full', on && 'bg-brand-600')} />
            </button>
          );
        })}
      </div>
      <p className="mt-2 flex items-center gap-1.5 text-[12px] text-[#5F5F5F]"><i aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand-600" />{t('markedKey')}</p>
    </section>
  );
}

function Day({ t, answer, today, onDate }: { t: T; answer: SummaryAnswer; today: string; onDate: (d: string) => void }) {
  const locale = useLocale();
  const pushOn = useFeature('quality_morning_summary');
  const { day, minPeople } = answer;
  if (day.state === 'not_marked') return <NotMarked t={t} date={day.date} today={today} onDate={onDate} />;
  if (day.state === 'upcoming') return <Empty title={t('upcomingTitle')} body={t('upcomingBody')} />;
  // The morning push is promised only while it is on.
  if (day.state === 'no_runs_yet') return <Empty title={t('noRunsTitle')} body={<>{t('noRunsBody')}{pushOn && <> {t.rich('noRunsPush', { n })}</>}</>} />;
  const time = new Date(answer.updatedAt).toLocaleTimeString(locale === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
  const kinds = (['pack', 'academy'] as const).map((kind) => ({ kind, groups: day.groups.filter((g) => g.kind === kind) })).filter((k) => k.groups.length);
  return (
    <>
      <div className="px-1 pt-2">
        <h2 className="text-[18px] font-extrabold text-ink-900">
          {t.rich('dayTitle', { day: t(`day.${dowOf(day.date)}`), date: shortDate(day.date), n })}{day.workouts.length > 0 && <> · <bdi>{day.workouts.join(' + ')}</bdi></>}
        </h2>
        <p className="mt-1 text-[13px] text-ink-700">{t.rich('updated', { time, n })}</p>
      </div>
      {day.total ? (
        <section data-testid="total" className={CARD}>
          <p className="flex flex-wrap items-baseline gap-2.5"><b className="text-[38px] font-black leading-none text-ink-900"><Ltr>{`${day.total.ran}/${day.total.planned}`}</Ltr></b><span className="font-semibold text-ink-700">{t('ranOfPlanned')}</span></p>
          <Split t={t} counts={day.total} />
          <Said t={t} answers={day.total.answers} min={minPeople} />
        </section>
      ) : <p className={cn(CARD, 'text-[14px] text-ink-700')}>{t('noTotal', { min: minPeople })}</p>}
      {kinds.map(({ kind, groups }) => (
        <section key={kind} className="grid gap-3">
          <h2 className="px-1 pt-2 text-[15px] font-extrabold text-ink-900">{t(kind === 'pack' ? 'packs' : 'academy')}</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">{groups.map((g) => <Group key={g.key} t={t} group={g} min={minPeople} />)}</div>
        </section>
      ))}
    </>
  );
}

const PARTS = [
  { key: 'ran', tone: 'bg-brand-600' },
  { key: 'noData', tone: 'bg-[repeating-linear-gradient(135deg,#8d8f9a_0_2px,#fff_2px_5px)]' },
  { key: 'missed', tone: 'bg-[#5F5F5F]' },
] as const;

/** Ran, no data and did not do the workout (another run is not it): three groups that together are the planned ones. */
function Split({ t, counts }: { t: T; counts: Counts }) {
  return (
    <>
      <div role="img" aria-label={t('barLabel', { ran: counts.ran, noData: counts.noData, missed: counts.missed, planned: counts.planned })} className="mb-2.5 mt-3 flex h-3 gap-0.5 overflow-hidden rounded-full">
        {PARTS.filter((p) => counts[p.key] > 0).map((p) => <i key={p.key} className={p.tone} style={{ flex: counts[p.key] }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-3.5 gap-y-0.5 text-[13px] text-ink-700">
        {PARTS.map((p) => <li key={p.key}><i aria-hidden className={cn('me-1.5 inline-block h-[11px] w-[11px] rounded-[3px] align-[-1px] outline outline-1 outline-black/10', p.tone)} />{t(p.key)} <b className="font-bold text-ink-900"><Ltr>{counts[p.key]}</Ltr></b></li>)}
      </ul>
    </>
  );
}

/** Effort and pain. `ran` = a group's own: "answered 9 of 11"; without it, the total's words. */
function Said({ t, answers, min, ran }: { t: T; answers: Answers; min: number; ran?: number }) {
  const hidden = 'withheld' in answers;
  // The answers are counted once, from 08:00 the morning after: until then they are not missing, only not out yet.
  const notYet = hidden && (answers.withheld as string) === 'not_yet';
  const label = 'block text-[12.5px] text-ink-700';
  const value = 'block text-[24px] font-black leading-[1.3]';
  const no = <><b className="block text-[15px] font-bold leading-[31px] text-[#5F5F5F]">{t(notYet ? 'notYet' : 'hidden')}</b><span className={label}>{notYet ? t.rich('answersAt', { n }) : t('fewAnswers', { min })}</span></>;
  return (
    <div className="mt-3 grid grid-cols-2 border-t border-[#ECECEF] pt-3">
      <div>
        <span className={label}>{t(ran === undefined ? 'effortScale' : 'effort')}</span>
        {hidden ? no : <>
          <b className={cn(value, 'text-ink-900')}><Ltr>{answers.effort.toFixed(1)}</Ltr></b>
          <span className={label}>{ran === undefined ? t.rich('byAnswers', { count: answers.answered, n }) : t.rich('answeredOf', { count: answers.answered, ran, n })}</span>
        </>}
      </div>
      <div className="border-s border-[#ECECEF] ps-3.5">
        <span className={label}>{t('pain')}</span>
        {hidden ? no : <>
          <b className={cn(value, answers.pain > 0 ? 'text-accent-red' : 'text-ink-900')}><Ltr>{answers.pain}</Ltr></b>
          <span className={label}>{ran === undefined ? t('painNoNames') : t('painReports', { count: answers.pain })}</span>
        </>}
      </div>
    </div>
  );
}

function Group({ t, group: g, min }: { t: T; group: GroupSummary; min: number }) {
  if ('withheld' in g) {
    return (
      <section data-group={g.key} className={cn(CARD, 'self-start')}>
        <div className="flex items-baseline justify-between gap-2"><h3 className="text-[18px] font-extrabold text-ink-900"><bdi>{g.name}</bdi></h3><p className="text-[14px] text-ink-700">{t('hidden')}</p></div>
        <p className="mt-2 text-[14px] text-ink-700">{t('fewPeople', { min })}</p>
      </section>
    );
  }
  return (
    <section data-group={g.key} className={CARD}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[18px] font-extrabold text-ink-900"><bdi>{g.name}</bdi></h3>
        <p className="text-[14px] text-ink-700"><b className="text-[20px] font-black text-ink-900"><Ltr>{`${g.ran}/${g.planned}`}</Ltr></b> {t('ran')}</p>
      </div>
      <Split t={t} counts={g} />
      <Said t={t} answers={g.answers} min={min} ran={g.ran} />
      <PlanTable t={t} vs={g.vsPlan} min={min} />
    </section>
  );
}

/** Counted once, from 08:00 the morning after, like the answers: until then not missing, only not out yet. */
const notOut = (v: VsPlan['distance']) => !!v && 'withheld' in v && (v.withheld as string) === 'not_yet';

function PlanTable({ t, vs, min }: { t: T; vs: VsPlan; min: number }) {
  const rows: Array<{ key: 'distance' | 'fastPace'; v: VsPlan['distance']; show: (x: number) => string }> = [
    { key: 'distance', v: vs.distance, show: (x) => x.toFixed(1) }, { key: 'fastPace', v: vs.fastPace, show: formatPace },
  ];
  const cell = (v: VsPlan['distance'], side: keyof PlanActual, show: (x: number) => string) => (!v ? '–' : 'withheld' in v ? t(notOut(v) ? 'notYet' : 'hidden') : <Ltr>{show(v[side])}</Ltr>);
  const end = 'w-16 pt-[7px] text-end';
  return (
    <>
      <table className="mt-3 w-full border-t border-[#ECECEF] text-[14px] text-ink-700">
        <thead><tr className="text-[12px] text-[#5F5F5F]"><th className="pt-[7px]"><span className="sr-only">{t('measure')}</span></th><th scope="col" className={cn(end, 'font-semibold')}>{t('planned')}</th><th scope="col" className={cn(end, 'font-semibold')}>{t('actual')}</th></tr></thead>
        <tbody>
          {rows.map(({ key, v, show }) => (
            <tr key={key}><th scope="row" className="pt-[7px] text-start font-normal">{t(key)}</th><td className={end}>{cell(v, 'planned', show)}</td><td className={cn(end, 'font-bold text-ink-900')}>{cell(v, 'actual', show)}</td></tr>
          ))}
        </tbody>
      </table>
      {rows.some(({ v }) => notOut(v)) && <p className="mt-1.5 text-[12.5px] text-ink-700">{t.rich('planAt', { n })}</p>}
      {rows.some(({ v }) => v && 'withheld' in v && !notOut(v)) && <p className="mt-1.5 text-[12.5px] text-ink-700">{t('fewRuns', { min })}</p>}
    </>
  );
}

function NotMarked({ t, date, today, onDate }: { t: T; date: string; today: string; onDate: (d: string) => void }) {
  const [prev, setPrev] = useState<string | null>(null);
  // The route takes a day up to tomorrow as `before`.
  const before = [date, addDaysToDateStr(today, 1)].sort()[0];
  useEffect(() => {
    let live = true;
    setPrev(null);
    // Only a shortcut: when it was not read, the list beside it says so and has its own retry.
    readHistory(readJson, before, 1).then((p) => { if (live) setPrev(p.days[0]?.date ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [before]);
  return (
    <Empty title={t('notMarkedTitle')} body={t('notMarkedBody')}>
      {prev && <button type="button" onClick={() => onDate(prev)} className="inline-flex min-h-[44px] items-center text-[14px] font-bold text-brand-600"><span>{t.rich('toPrevious', { day: t(`day.${dowOf(prev)}`), date: shortDate(prev), n })}</span></button>}
    </Empty>
  );
}

function Empty({ title, body, children, alert }: { title: string; body: ReactNode; children?: ReactNode; alert?: boolean }) {
  return (
    <section role={alert ? 'alert' : undefined} className="rounded-card bg-card px-5 py-8 text-center">
      <span className="inline-grid h-12 w-12 place-items-center rounded-[14px] bg-[#EFEFEF] text-[#5F5F5F]"><ClipboardList className="h-5 w-5" aria-hidden /></span>
      <h2 className="mt-2.5 text-[18px] font-extrabold text-ink-900">{title}</h2>
      <p className="mt-1 text-[14px] text-ink-700">{body}</p>
      {children}
    </section>
  );
}

function History({ t, history, date, onDate }: { t: T; history: ReturnType<typeof useHistory>; date: string; onDate: (d: string) => void }) {
  const { days, next, state, more } = history;
  const num = 'text-center';
  return (
    <aside className={cn(CARD, 'self-start')}>
      <h2 className="text-[16px] font-extrabold text-ink-900">{t('historyTitle')}</h2>
      <p className="text-[13px] text-ink-700">{t('historySub')}</p>
      <ul>
        {days.map((d) => {
          const effort = d.total && !('withheld' in d.total.answers) ? d.total.answers.effort.toFixed(1) : null;
          return (
            <li key={d.date} className="-mx-2.5">
              <button type="button" aria-current={d.date === date ? 'date' : undefined} onClick={() => onDate(d.date)}
                className={cn('grid min-h-[56px] w-full grid-cols-[1fr_54px_48px] items-center rounded-[14px] px-2.5 py-1.5 text-start', d.date === date && 'bg-[#FFF3D6]')}>
                <span className="min-w-0"><b className="font-bold block text-[14px] text-ink-900">{t(`day.${dowOf(d.date)}`)} <Ltr>{shortDate(d.date)}</Ltr></b><small className="block truncate text-[12px] text-ink-700"><bdi>{d.workouts.join(' + ') || t('academy')}</bdi></small></span>
                {d.state === 'no_runs_yet' ? <small className="col-span-2 text-center text-[12px] text-ink-700">{t('noRunsShort')}</small> : !d.total ? <small className="col-span-2 text-center text-[12px] text-ink-700">{t('hidden')}</small> : <>
                  <span className={num}><b className="font-bold block text-[14px] text-ink-900"><Ltr>{`${d.total.ran}/${d.total.planned}`}</Ltr></b><small className="block text-[12px] text-ink-700">{t('ran')}</small></span>
                  <span className={num}><b className="font-bold block text-[14px] text-ink-900">{effort ? <Ltr>{effort}</Ltr> : '–'}</b><small className="block text-[12px] text-ink-700">{t('effortShort')}</small></span>
                </>}
              </button>
            </li>
          );
        })}
      </ul>
      {state === 'reading' && <div aria-busy="true" className="mt-2 h-12 animate-pulse rounded-[14px] bg-page" />}
      {state === 'read' && !days.length && !next && <p className="py-2 text-[14px] text-ink-700">{t('historyEmpty')}</p>}
      {state === 'failed' && <p role="alert" className="pt-2 text-[13px] text-ink-700">{t('historyFailed')}</p>}
      {state !== 'reading' && next && <button type="button" onClick={more} className="inline-flex min-h-[44px] items-center text-[14px] font-bold text-brand-600">{state === 'failed' ? t('retry') : t('moreDays')}</button>}
    </aside>
  );
}
