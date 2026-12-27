'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useSWRConfig } from 'swr';
import { ChevronDown, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { apiFetcher, apiHeaders, REQUEST_TIMEOUT_MS, useApi } from '@/lib/api';
import { formatTime } from '@/lib/academy/benchmark';
import { cn, formatActivityDateWith, formatActivityTime } from '@/lib/utils';
import { FeedAvatar } from '@/components/FeedAvatar';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { Button, ConfirmSheet, EmptyState, LoadError, PartialNote, SegmentedControl, SkeletonList } from '@/components/ui';
import {
  actable, DECIDE_URL, daysSince, detailUrl, joinPages, LIST_URL, listUrl, withItems,
  type ApprovalDetail, type ApprovalGroup, type ApprovalItem, type ApprovalList, type ApprovalTab, type DecideAction,
} from './view';

// ═════════════════════════════════════════════════════════════════════════════
// "תוצאות ממתינות" (item 135). A row per run; opening it shows what there is to judge by, and only
// there can it be decided. One question before every decision. The row changes only by the server's
// own answer: a refusal, a lost connection or a changed result says so and leaves the row.
// ═════════════════════════════════════════════════════════════════════════════

const NOTE_MAX = 300;
const SOURCES = ['garmin', 'strava', 'device', 'manual', 'stated', 'official', 'test'];
const FLAGS = ['stated', 'segment', 'no_gps', 'no_hr', 'second_recording', 'big_jump', 'own_result', 'edited'];
const BUCKETS = ['5k', '10k', 'hm', 'fm', 'half', 'marathon', 'b2000'];
const TABLES = ['records', 'champions', 'test2000'];
const LOG_ACTIONS = ['waiting', 'approved', 'rejected', 'reopened', 'withdrawn', 'changed'];

type T = ReturnType<typeof useTranslations>;
/** The words we have for a value of the server's, or the value as it is. */
const word = (t: T, known: string[], prefix: string, v: string) => (known.includes(v) ? t(`${prefix}_${v}`) : v);
const Ltr = ({ children }: { children: React.ReactNode }) => <bdi dir="ltr" className="tabular-nums">{children}</bdi>;

type Problem = 'changed' | 'changedNotLoaded' | 'own' | 'notSaved' | 'unsure';
interface Ask { action: DecideAction; group: ApprovalGroup; items: ApprovalItem[] }

export function ResultApprovals() {
  const t = useTranslations('resultApprovals');
  const [tab, setTab] = useState<ApprovalTab>('waiting');
  const [baseline, setBaseline] = useState(false);
  const key = listUrl(tab, { baseline });
  // Not the other list's rows while this one loads, and never as the answer when it fails.
  const { data, error, mutate } = useApi<ApprovalList>(key, { keepPreviousData: false });
  // Writes name their address: the hook's own mutate follows the tab, and an answer may land after a switch.
  const { mutate: write } = useSWRConfig();
  const [more, setMore] = useState<ApprovalList[]>([]);
  const [moreState, setMoreState] = useState<'busy' | 'failed' | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Kept while the sheet closes, so it doesn't go blank under the finger.
  const [ask, setAsk] = useState<Ask | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<{ key: string; kind: Problem } | null>(null);
  const [done, setDone] = useState<DecideAction | null>(null);
  // The question already sent: each one goes out once, however many times it is pressed.
  const sent = useRef<Ask | null>(null);
  const view = useRef(key);
  view.current = key;

  const show = (next: { tab?: ApprovalTab; baseline?: boolean }) => {
    if (next.tab) setTab(next.tab);
    setBaseline(next.baseline ?? false);
    setMore([]); setMoreState(null); setOpenKey(null); setProblem(null); setDone(null);
  };

  const status = (error as { status?: number } | undefined)?.status;
  const refused = status === 401 || status === 403;
  if (refused) return <StaffOnlyNotice scope="admin" />;
  // Switched off after the list was read: the list is not open any more either.
  if (status === 404) {
    return <Shell><EmptyState icon={Lock} title={t('notOpen')} description={t('notOpenBody')} className="rounded-card bg-card" /></Shell>;
  }

  const groups = data ? joinPages(data, more) : [];
  const cursor = more.length ? more[more.length - 1].nextCursor : data?.nextCursor ?? null;

  const loadMore = async () => {
    if (!cursor || moreState === 'busy') return;
    setMoreState('busy');
    try {
      const page = await apiFetcher<ApprovalList>(listUrl(tab, { baseline, cursor }));
      if (view.current !== key) return;
      setMore((m) => [...m, page]);
      setMoreState(null);
    } catch { if (view.current === key) setMoreState('failed'); }
  };

  const take = (items: ApprovalItem[]) => {
    void write<ApprovalList>(key, (d) => (d ? withItems(d, tab, items) : d), { revalidate: false });
    if (view.current === key) setMore((m) => m.map((p) => withItems(p, tab, items)));
  };

  /** Reads the first page again. False = it could not be read, and the rows are what they were. */
  const reload = async (): Promise<boolean> => {
    try {
      const fresh = await apiFetcher<ApprovalList>(key);
      await write(key, fresh, { revalidate: false });
      if (view.current === key) setMore([]);
      return true;
    } catch { return false; }
  };

  /** The other tab, what was read about each run and the number on the admin's home are old now. */
  const refreshOthers = () => {
    void write((k) => typeof k === 'string' && k !== key && (k.startsWith(LIST_URL) || k === '/api/admin/overview'));
  };

  const decide = async (q: Ask) => {
    if (sent.current === q || sending) return;
    sent.current = q;
    setSending(true); setProblem(null); setDone(null);
    const fail = (kind: Problem) => { if (view.current === key) setProblem({ key: q.group.key, kind }); };
    try {
      const res = await fetch(DECIDE_URL, {
        method: 'POST',
        headers: await apiHeaders(true),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          action: q.action,
          items: q.items.map((i) => ({ id: i.id, version: i.version })),
          ...(q.action === 'reject' && note.trim() ? { note: note.trim().slice(0, NOTE_MAX) } : {}),
        }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; code?: string; items?: ApprovalItem[] } | null;
      if (res.ok && body?.ok === true) {
        const status = q.action === 'approve' ? 'approved' : q.action === 'reject' ? 'rejected' : 'waiting';
        const answered = new Map((body.items ?? []).map((i) => [i.id, i]));
        take(q.items.map((i) => ({ ...i, ...answered.get(i.id), status })));
        setNote('');
        if (view.current === key) setDone(q.action);
        refreshOthers();
        void reload();
      } else if (res.status === 409) {
        refreshOthers();
        if (await reload()) fail('changed');
        else { take(body?.items ?? []); fail('changedNotLoaded'); }
      } else if (res.status === 403 && body?.code === 'own_result') fail('own');
      // A refusal of the route's own carries a code. An answer without one came from something on the way.
      else fail(res.status >= 400 && (res.status < 500 || body?.code) ? 'notSaved' : 'unsure');
    } catch {
      // No answer came back: it may have been saved. Sending the same decision again is safe.
      fail('unsure');
    } finally {
      setSending(false);
    }
  };

  // A problem about a row that is no longer in the list is said above the list.
  const orphan = problem && !groups.some((g) => g.key === problem.key) ? problem : null;

  return (
    <Shell>
      <SegmentedControl<ApprovalTab>
        value={tab}
        onChange={(v) => show({ tab: v })}
        options={[
          { value: 'waiting', label: data && tab === 'waiting' && data.waiting > 0 ? t('tabWaitingN', { n: data.waiting }) : t('tabWaiting') },
          { value: 'decided', label: t('tabDecided') },
        ]}
      />
      <div aria-live="polite">
        {done && <p role="status" className="px-1 pt-3 text-sm font-bold text-accent-900">{t(`done_${done}`)}</p>}
        {orphan && <Said kind={orphan.kind} />}
      </div>

      <div className="mt-3 space-y-2.5">
        {!data && !error && <SkeletonList count={3} />}
        {!data && error && <LoadError title={t('loadFailed')} description={t('loadFailedBody')} onRetry={() => { void mutate(); }} />}
        {data && error && <PartialNote text={t('oldList')} onRetry={() => { void mutate(); }} />}
        {data && groups.length === 0 && (
          <EmptyState title={t(tab === 'waiting' ? 'empty' : 'emptyDecided')} className="rounded-card bg-card" />
        )}
        {groups.map((g) => (
          <GroupCard
            key={g.key}
            g={g}
            tab={tab}
            open={openKey === g.key}
            onToggle={() => { setOpenKey(openKey === g.key ? null : g.key); setProblem(null); setNote(''); }}
            busy={sending}
            problem={problem?.key === g.key ? problem.kind : null}
            onAsk={(action, items) => { setAsk({ action, group: g, items }); setAsking(true); }}
          />
        ))}
        {cursor && (
          <div className="text-center">
            {moreState === 'failed' && <p role="alert" className="pb-1 text-13 font-bold text-accent-red-ink">{t('loadFailed')}</p>}
            <Button variant="ghost" disabled={moreState === 'busy'} onClick={() => { void loadMore(); }}>{t('more')}</Button>
          </div>
        )}
        {tab === 'decided' && data && (
          <button type="button" aria-pressed={baseline} onClick={() => show({ baseline: !baseline })} className="min-h-[44px] px-1 text-sm font-bold text-brand-600">
            {t(baseline ? 'baselineHide' : 'baselineShow')}
          </button>
        )}
      </div>

      <ConfirmSheet
        open={asking}
        onOpenChange={setAsking}
        title={ask ? t(`ask_${ask.action}`) : ''}
        description={ask ? t(`askBody_${ask.action}`, {
          name: ask.group.athlete.name ?? t('noName'),
          results: ask.items.map((i) => `${word(t, BUCKETS, 'bucket', i.bucket)} ${formatTime(i.seconds)}`).join(', '),
        }) : undefined}
        confirmLabel={ask ? t(`do_${ask.action}`) : ''}
        cancelLabel={t('cancel')}
        danger={false}
        onConfirm={() => { if (ask) void decide(ask); }}
      >
        {ask?.action === 'reject' && (
          <label className="block pb-4 text-xs font-semibold text-ink-700">
            {t('note')}
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={NOTE_MAX}
              rows={2}
              dir="auto"
              className="mt-1.5 w-full rounded-tile bg-page p-3 text-base font-normal text-ink-900"
            />
          </label>
        )}
      </ConfirmSheet>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('resultApprovals');
  return (
    <div className="mx-auto max-w-2xl pb-10">
      <Link href="/dashboard/control-room" className="inline-flex min-h-[44px] items-center gap-1 px-1 text-base text-brand-600">
        <ChevronRight className="h-4 w-4 ltr:rotate-180" aria-hidden />{t('back')}
      </Link>
      <h1 className="px-1 text-3xl font-extrabold tracking-tight text-ink-900">{t('title')}</h1>
      <p className="px-1 pb-4 pt-1 text-sm text-ink-500">{t('intro')}</p>
      {children}
    </div>
  );
}

function Said({ kind }: { kind: Problem }) {
  const t = useTranslations('resultApprovals');
  return <p role="alert" className="pt-3 text-sm font-bold text-accent-red-ink">{t(`problem_${kind}`)}</p>;
}

function GroupCard({ g, tab, open, onToggle, busy, problem, onAsk }: {
  g: ApprovalGroup;
  tab: ApprovalTab;
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  problem: Problem | null;
  onAsk: (action: DecideAction, items: ApprovalItem[]) => void;
}) {
  const t = useTranslations('resultApprovals');
  const locale = useLocale();
  // Unticked rather than ticked: a distance that joins the group later is chosen like the others.
  const [left, setLeft] = useState<string[]>([]);
  const can = actable(tab, g);
  const chosen = can.filter((i) => !left.includes(i.id));
  const mayDecide = g.mayDecide !== false;
  const days = tab === 'waiting' ? daysSince(g.since) : null;
  const flags = g.flags.filter((f) => FLAGS.includes(f) && (f !== 'own_result' || mayDecide));
  const name = g.athlete.name ?? t('noName');

  return (
    <section data-group={g.key} className="rounded-card bg-card p-4">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-[44px] w-full items-center gap-3 text-start">
        <FeedAvatar name={name} url={g.athlete.avatarUrl} className="h-10 w-10 shrink-0 text-sm" />
        <span className="min-w-0 flex-1">
          <b dir="auto" className="block truncate text-base text-ink-900">{name}</b>
          <span className="block text-xs text-ink-500">
            {g.run?.startAt && <Ltr>{formatActivityDateWith(g.run.startAt, locale, { day: 'numeric', month: 'numeric' })}</Ltr>}
            {g.run?.startAt && g.run.source ? ' · ' : ''}
            {g.run?.source && word(t, SOURCES, 'source', g.run.source)}
            {days != null && <>{g.run?.startAt || g.run?.source ? ' · ' : ''}{t('waited', { days })}</>}
          </span>
        </span>
        <ChevronDown className={cn('h-5 w-5 shrink-0 text-ink-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>

      <ul className="mt-2 divide-y divide-page">
        {g.items.map((i) => {
          const pick = open && mayDecide && can.length > 1 && can.includes(i);
          return (
            <li key={i.id} data-item={i.id} className="flex items-start gap-3 py-2">
              {pick && (
                <label className="-ms-2 grid h-11 w-9 shrink-0 place-items-center"><input
                  type="checkbox"
                  aria-label={t('pick', { distance: word(t, BUCKETS, 'bucket', i.bucket) })}
                  checked={!left.includes(i.id)}
                  onChange={() => setLeft((l) => (l.includes(i.id) ? l.filter((x) => x !== i.id) : [...l, i.id]))}
                  className="h-5 w-5 accent-ink-900"
                /></label>
              )}
              <div className="min-w-0 flex-1">
                <p className="flex items-baseline gap-2">
                  <span className="text-sm font-bold text-ink-700">{word(t, BUCKETS, 'bucket', i.bucket)}</span>
                  <span className="text-2xl font-extrabold text-ink-900"><Ltr>{formatTime(i.seconds)}</Ltr></span>
                  {i.previousSeconds != null && (
                    <span className="text-xs text-ink-500">{t.rich('previous', { time: formatTime(i.previousSeconds), n: (c) => <Ltr>{c}</Ltr> })}</span>
                  )}
                </p>
                <p className="text-xs text-ink-500">
                  {i.status === 'waiting' ? (
                    <>
                      {i.places?.all != null && <b className="text-ink-700">{t('wouldBe', { place: i.places.all })}</b>}
                      {i.places?.all != null && i.places.sex != null ? ' · ' : ''}
                      {i.places?.sex != null && t('wouldBeSex', { place: i.places.sex })}
                      {i.places?.all != null || i.places?.sex != null ? ' · ' : ''}
                    </>
                  ) : (
                    <>
                      <b className="text-ink-700">{word(t, ['approved', 'rejected'], 'status', i.status)}</b>
                      {i.decidedBy && <> · <bdi>{i.decidedBy.name}</bdi></>}
                      {i.decidedAt && <> · <Ltr>{clock(i.decidedAt, locale)}</Ltr></>}
                      {' · '}
                    </>
                  )}
                  {word(t, TABLES, 'table', i.table)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>

      {(flags.length > 0 || g.run?.deleted) && (
        <ul className="flex flex-wrap gap-1.5 pt-1">
          {g.run?.deleted && <Chip>{t('runDeleted')}</Chip>}
          {flags.map((f) => <Chip key={f}>{t(`flag_${f}`)}</Chip>)}
        </ul>
      )}

      {open && (
        <>
          <Evidence g={g} />
          {!mayDecide && <p className="mt-3 rounded-tile bg-page px-3 py-2.5 text-sm text-ink-700">{t('problem_own')}</p>}
          {mayDecide && can.length > 0 && (
            <div className="mt-4 flex gap-2">
              {tab === 'waiting' ? (
                <>
                  <Button className="flex-1 bg-ink-900 hover:bg-ink-700" disabled={busy || !chosen.length} onClick={() => onAsk('approve', chosen)}>{t('do_approve')}</Button>
                  <Button variant="ghost" className="flex-1 bg-page text-ink-700" disabled={busy || !chosen.length} onClick={() => onAsk('reject', chosen)}>{t('do_reject')}</Button>
                </>
              ) : (
                <Button variant="ghost" className="flex-1 bg-page text-ink-700" disabled={busy || !chosen.length} onClick={() => onAsk('reopen', chosen)}>{t('do_reopen')}</Button>
              )}
            </div>
          )}
        </>
      )}
      {problem && <Said kind={problem} />}
    </section>
  );
}

const Chip = ({ children }: { children: React.ReactNode }) => (
  <li className="rounded-pill bg-page px-2.5 py-1 text-xs font-semibold text-ink-700">{children}</li>
);

/** A real instant (decided, logged) on Israel's clock. */
function clock(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale === 'he' ? 'he-IL' : 'en-GB', {
    day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem',
  });
}

/** What there is to judge the run by. The map and the graphs stay on the run's own page. */
function Evidence({ g }: { g: ApprovalGroup }) {
  const t = useTranslations('resultApprovals');
  const { data, error, mutate } = useApi<ApprovalDetail>(detailUrl(g.items[0].id), { keepPreviousData: false });
  const e = data?.evidence;
  const splits = e?.splits ?? [];
  const copies = e?.copies ?? [];
  const run = g.run;
  const facts: Array<[string, React.ReactNode]> = [];
  if (run?.distanceM != null && run.durationSec != null) {
    facts.push([t('wholeRun'), t.rich('wholeRunValue', { km: (run.distanceM / 1000).toFixed(2), time: formatTime(run.durationSec), n: (c) => <Ltr>{c}</Ltr> })]);
  }
  if (run?.startAt) facts.push([t('startedAt'), <Ltr key="s">{formatActivityTime(run.startAt)}</Ltr>]);
  if (e) {
    if (e.raceName) facts.push([t('race'), <bdi key="r">{e.raceName}</bdi>]);
    if (e.enteredBy) facts.push([t('enteredBy'), <bdi key="e">{e.enteredBy.name}</bdi>]);
    if (run) {
      facts.push([t('heartRate'), e.avgHr == null && e.maxHr == null ? t('none')
        : [e.avgHr != null && t('hrAvg', { n: e.avgHr }), e.maxHr != null && t('hrMax', { n: e.maxHr })].filter(Boolean).join(' · ')]);
      facts.push([t('route'), !e.hasRoute ? t('none') : e.gpsPoints != null ? t('gpsPoints', { n: e.gpsPoints }) : t('routeYes')]);
    }
  }

  return (
    <div className="mt-3 border-t border-page pt-3 text-sm text-ink-700">
      {facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-ink-500">{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
      {!data && !error && <SkeletonList count={1} className="mt-3" />}
      {error && <div className="mt-3"><PartialNote text={t('evidenceFailed')} onRetry={() => { void mutate(); }} /></div>}

      {splits.length > 0 && (
        <>
          <h2 className="pb-1 pt-3 text-xs font-bold text-ink-500">{t('splits')}</h2>
          <ol className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
            {splits.map((s) => (
              <li key={s.km} className="flex justify-between rounded-lg bg-page px-2 py-1 text-13">
                <span className="text-ink-500"><Ltr>{s.km}</Ltr></span><b><Ltr>{formatTime(s.sec)}</Ltr></b>
              </li>
            ))}
          </ol>
        </>
      )}
      {copies.length > 0 && (
        <>
          <h2 className="pt-3 text-xs font-bold text-ink-500">{t('copies')}</h2>
          <ul>
            {copies.map((c) => (
              <li key={c.activityId}>
                <Link href={`/dashboard/activities/${encodeURIComponent(c.activityId)}`} className="flex min-h-[44px] items-center gap-2">
                  <span className="flex-1">{c.source ? word(t, SOURCES, 'source', c.source) : t('copyNoSource')} · <Ltr>{formatTime(c.seconds)}</Ltr></span>
                  <ChevronLeft className="h-4 w-4 text-ink-400 ltr:rotate-180" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {run?.activityId && !run.deleted && (
        <Link href={`/dashboard/activities/${encodeURIComponent(run.activityId)}`} className="mt-3 flex min-h-[48px] items-center justify-between rounded-tile bg-page px-3.5 font-bold text-brand-600">
          {t('openRun')}<ChevronLeft className="h-4 w-4 ltr:rotate-180" aria-hidden />
        </Link>
      )}
      {g.items.map((i) => <Log key={i.id} item={i} named={g.items.length > 1} />)}
    </div>
  );
}

/** Who did what with one distance. The first one's read is the evidence's own (same address). */
function Log({ item, named }: { item: ApprovalItem; named: boolean }) {
  const t = useTranslations('resultApprovals');
  const locale = useLocale();
  const { data } = useApi<ApprovalDetail>(detailUrl(item.id), { keepPreviousData: false });
  if (!data?.log?.length) return null;
  return (
    <>
      <h2 className="pt-3 text-xs font-bold text-ink-500">{t('log')}{named && <> · {word(t, BUCKETS, 'bucket', item.bucket)}</>}</h2>
      <ul className="text-13 text-ink-500">
        {data.log.map((l, n) => (
          <li key={n} className="py-0.5">
            <Ltr>{clock(l.at, locale)}</Ltr> · {word(t, LOG_ACTIONS, 'log', l.action)}
            {l.seconds != null && <> · <Ltr>{formatTime(l.seconds)}</Ltr></>}
            {l.by && <> · <bdi>{l.by.name}</bdi></>}
            {l.note && <span dir="auto" className="block text-ink-700">{l.note}</span>}
          </li>
        ))}
      </ul>
    </>
  );
}
