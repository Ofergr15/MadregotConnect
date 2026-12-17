'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, EyeOff, Watch } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { cn } from '@/lib/utils';
import { initialsOf } from './types';
import type { DispatchReport, DispatchRow, DispatchState } from '@/lib/academy/dispatch';
import type { DispatchRosterEntry } from '@/lib/academy/week-status';
import { BuildButton, ResendButton } from './PlansWeekStatus';
import { scoped } from '@/lib/academy/client-scope';

// ── "Did the week reach the watches?" ────────────────────────────────────────
//
// Section 4's `שליחה לשעונים` screen. The ORDER and every verdict come from
// `lib/academy/dispatch.ts`, which is pure and tested; nothing here re-sorts and
// nothing here decides what a row means.
//
// The mockup drew a column headed "confirmed on the watch" filled in minutes after
// the send. Garmin cannot answer that — no endpoint reports that a device holds a
// workout, and the first thing we ever learn is an ACTIVITY stamped with the
// workout's id, i.e. after it was run. So the column here is headed by what it
// actually contains, and the state that used to be a green tick is now three
// honest ones: on Garmin, ran from it, and "we cannot see".
//
// `blind` is the reason this screen is worth building rather than eyeballing the
// plan page. An athlete whose activities have stopped arriving produces the exact
// same empty row as an athlete who skipped the session — and telling a trainee who
// ran that they missed it is the one output that would cost the coach the
// relationship. It is called out separately, in the athlete's own row, with the
// action that fixes it.
// The colours are the academy's existing ones, taken from `ATTENTION_STYLE` in
// ./types.ts rather than chosen here: the designer's palette has exactly ONE
// warning colour (band 3, with `band-3-ink` for a label sitting on its own wash),
// red for something broken, and neutral ink for an absence that has no severity.
// Inventing an amber for this screen is what would put two near-identical warm
// chips side by side — the smear `ThreadInbox` records having already fixed once.
//
// Red appears on the two states that mean the SAME thing — nothing is on the watch
// — which is why it appears twice here and not as two different colours.
type StateLabel =
  | 'stateSendFailed' | 'stateUnconfirmed' | 'stateBlind' | 'stateNotSent'
  | 'stateRanFromIt' | 'stateOnAccount' | 'stateRanFreestyle' | 'stateNoRun';

type Translator = ReturnType<typeof useTranslations<'watchDispatch'>>;

/** A count or a time inside a sentence: LTR-isolated, the surrounding words are not. */
const bdi = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

const STATE: Record<DispatchState, { label: StateLabel; chip: string; icon: React.ReactNode }> = {
  send_failed: {
    label: 'stateSendFailed',
    chip: 'bg-accent-red/10 text-accent-red-ink',
    icon: <AlertTriangle className="h-3 w-3" />,
  },
  unconfirmed: {
    label: 'stateUnconfirmed',
    chip: 'bg-band-3/10 text-band-3-ink',
    icon: <Clock className="h-3 w-3" />,
  },
  blind: {
    // band-2, which `ATTENTION_STYLE` uses for `no_coach`/`no_band` — a gap in the
    // academy's own setup rather than a fault of the athlete. That is exactly this
    // state: a dead Garmin connection, not a missed session. It must NOT wear a
    // warning colour, because that would paint a fault next to the name of someone
    // who may have run the session perfectly; and it must not be neutral either,
    // because neutral is what `no_run` wears, and telling those two apart is the
    // entire reason this screen is computed rather than eyeballed.
    label: 'stateBlind',
    chip: 'bg-band-2/10 text-band-2-ink',
    icon: <EyeOff className="h-3 w-3" />,
  },
  not_sent: {
    label: 'stateNotSent',
    chip: 'bg-accent-red/10 text-accent-red-ink',
    icon: <AlertTriangle className="h-3 w-3" />,
  },
  ran_from_it: {
    label: 'stateRanFromIt',
    chip: 'bg-accent-600/10 text-accent-900',
    icon: <CheckCircle2 className="h-3 w-3" />,
  },
  on_account: {
    label: 'stateOnAccount',
    chip: 'bg-brand-600/10 text-brand-600',
    icon: <Watch className="h-3 w-3" />,
  },
  ran_freestyle: {
    label: 'stateRanFreestyle',
    chip: 'bg-page text-ink-700',
    icon: null,
  },
  no_run: {
    label: 'stateNoRun',
    chip: 'bg-page text-ink-700',
    icon: null,
  },
};

/** `2026-09-16` → `16.09`, LTR-isolated so RTL cannot swap the two numbers. */
function shortDate(date: string): React.ReactNode {
  const [, month, day] = date.split('-');
  return <bdi dir="ltr">{day}.{month}</bdi>;
}

/** `2026-09-14T21:04:00.000Z` → `21:04` in the club's own wall clock (the message LTR-isolates it). */
function clockTime(timestamp: string | null): string | null {
  if (!timestamp) return null;
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(parsed);
}

/**
 * The pure view. Split out for the same reason `InboxList` is: the audit harness
 * mounts it with a fixture that has been through the real `buildDispatchReport`,
 * so a row in the wrong place in the preview is a real bug and not a fixture typo.
 */
export function DispatchList({
  report,
  weekStart,
  onBuild,
  onChanged,
}: {
  report: DispatchReport & { roster?: DispatchRosterEntry[] };
  /** With it, every failure in the red box gets "לשלוח שוב". Absent in the audit harness. */
  weekStart?: string;
  /** With it, trainees with no plan this week are listed with "לבנות". */
  onBuild?: (athleteId: string) => void;
  /** Refetch after a resend. */
  onChanged?: () => void;
}) {
  const t = useTranslations('watchDispatch');
  const { rows, summary, needsAttention } = report;
  // Trainees in scope whose own plan for the week holds nothing and who were never
  // pushed anything — the dispatch rows cannot show them, there is no slot to show.
  const pushed = new Set(rows.map(r => r.athleteId));
  const missing = (report.roster ?? []).filter(r => r.planWorkouts === 0 && !pushed.has(r.athleteId));
  const missingBox = onBuild && missing.length > 0 ? (
    <div className="rounded-card bg-card px-3.5 py-2">
      <p className="py-1 text-xs font-bold text-ink-700">
        {missing.length === 1 ? t('missingOne') : t.rich('missingMany', { count: missing.length, n: bdi })}
      </p>
      <div className="divide-y divide-page">
        {missing.map(r => (
          <div key={r.athleteId} className="flex min-h-[48px] items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900" dir="auto">{r.name}</span>
            <BuildButton onClick={() => onBuild(r.athleteId)} />
          </div>
        ))}
      </div>
    </div>
  ) : null;
  // A plan with nowhere to go: their week is saved, and no watch will ever get it — Strava
  // reads runs but carries no workout. Not a dispatch row (nothing was pushed), so without
  // this box the watches screen just left them out (academy E2E S9.5).
  const noGarmin = (report.roster ?? []).filter(r => !r.hasGarmin && (r.planWorkouts ?? 0) > 0);
  const noGarminBox = noGarmin.length > 0 ? (
    <div className="rounded-card bg-card px-3.5 py-2.5">
      <p className="text-xs font-bold text-ink-700">
        {noGarmin.length === 1 ? t('noGarminOne') : t.rich('noGarminMany', { count: noGarmin.length, n: bdi })}
      </p>
      <p className="mt-0.5 text-xs text-ink-500" dir="auto">{noGarmin.map(r => r.name).join(', ')}</p>
    </div>
  ) : null;
  // The two boxes below split `needsAttention` by whose problem it is: `broken` is
  // ours to fix by re-pushing, `blind` is the athlete's to fix by reconnecting.
  // Both come out of the same pre-ordered list, so the boxes and the table can
  // never disagree about who is in trouble.
  const blind = needsAttention.filter(r => r.state === 'blind');
  const broken = needsAttention.filter(r => r.state !== 'blind');
  // People, not slots: three failed days of one trainee is "one trainee" in a sentence
  // that counts trainees. (It used to say "4 מתאמנים" above a list of two names.)
  const brokenPeople = new Set(broken.map(r => r.athleteId)).size;

  if (!rows.length) {
    return (
      <div className="space-y-3" dir="rtl">
        <p className="py-6 text-center text-xs text-ink-400">{t('empty')}</p>
        {missingBox}
        {noGarminBox}
      </div>
    );
  }
  // One button per PERSON, not per slot: a resend pushes their whole week, so three
  // failed days are one tap. `blind` is not here — the fix for it is a reconnect.
  const resendable = weekStart
    ? [...new Map(broken.map(r => [r.athleteId, r])).values()]
    : [];

  return (
    <div className="space-y-3" dir="rtl">
      {/* Three numbers, and the middle one is the only one that proves anything.
          `נשלחו` is "verified on the Garmin account" — the strongest claim the push
          side can make (see lib/garmin/delivery.ts), and deliberately not called
          "on the watch". */}
      <div className="grid grid-cols-3 gap-2">
        <Kpi value={summary.onAccount} label={t('kpiOnAccount')} tone="text-brand-600" />
        <Kpi value={summary.ranFromIt} label={t('kpiRanFromIt')} tone="text-accent-900" />
        {/* Exactly the people the red box names — `summary.unconfirmed` is
            `needsAttention` minus the blind rows, by construction. It used to count
            only the two failure states while the box also listed `not_sent`, so the
            screen showed "2" above a sentence naming three people. */}
        <Kpi
          value={summary.unconfirmed}
          label={t('kpiUnconfirmed')}
          tone={summary.unconfirmed > 0 ? 'text-accent-red-ink' : 'text-ink-400'}
        />
      </div>

      {/* The one line worth reading first. Named people, because "1 failed" sends
          nobody anywhere — the coach needs to know who to message.

          Deliberately NOT every actionable row: `blind` is actionable and belongs in
          its own box below, because printing a blind athlete's name in a red box is
          the same fault-attribution the lib refuses to make. Red here means the
          workout is not on their watch. */}
      {broken.length > 0 ? (
        <div className="rounded-card bg-accent-red/10 px-3.5 py-3">
          <p className="flex items-start gap-2 text-xs text-accent-red-ink">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-bold">
                {/* "no confirmed workout", not "no workout": one of these states is
                    `unconfirmed`, where Garmin took the workout and never confirmed
                    it. It may well be on the watch. Saying flatly that it is not
                    would be the same overclaim in the other direction. */}
                {brokenPeople === 1
                  ? t('brokenOne')
                  : t.rich('brokenMany', { count: brokenPeople, n: bdi })}
              </span>
              {' — '}
              {broken.map(r => r.name).filter((n, i, all) => all.indexOf(n) === i).join(', ')}
            </span>
          </p>
          {resendable.length > 0 && (
            <div className="mt-2 divide-y divide-accent-red/15">
              {resendable.map(r => (
                <div key={r.athleteId} className="flex min-h-[48px] items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs font-bold text-accent-red-ink" dir="auto">{r.name}</span>
                  <ResendButton athleteId={r.athleteId} weekStart={weekStart!} onSent={onChanged} className="bg-card" />
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-card bg-card px-3.5 py-3">
          <p className="text-sm font-semibold text-accent-900">{t('allClear')}</p>
        </div>
      )}

      {missingBox}
      {noGarminBox}

      {blind.length > 0 && (
        // Its own box, in the setup-gap colour rather than the failure one. Said out
        // loud because the alternative is a coach reading these rows as skipped
        // sessions — and the fix is the athlete's, and it is a reconnect.
        <div className="rounded-card bg-band-2/10 px-3.5 py-3">
          <p className="flex items-start gap-2 text-xs text-band-2-ink">
            <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              {t.rich(blind.length === 1 ? 'blindOne' : 'blindMany', {
                count: blind.length,
                names: blind.map(r => r.name).join(', '),
                n: bdi,
                b: (chunks) => <b>{chunks}</b>,
              })}
            </span>
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        {rows.map(row => (
          <Row key={`${row.athleteId}:${row.date}`} row={row} t={t} />
        ))}
      </div>
    </div>
  );
}

function Kpi({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="rounded-card bg-card px-2 py-2.5 text-center">
      <div className={cn('text-lg font-bold tabular-nums', tone)}><bdi dir="ltr">{value}</bdi></div>
      <div className="text-[11px] text-ink-500">{label}</div>
    </div>
  );
}

function Row({ row, t }: { row: DispatchRow; t: Translator }) {
  const s = STATE[row.state];
  const detail = detailText(row, t);

  return (
    <div className="flex items-center gap-3 rounded-card bg-card px-3 py-3 text-start">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-page text-xs font-bold text-ink-500">
        {initialsOf(row.name)}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-bold text-ink-900" dir="auto">{row.name}</span>
          <span className={cn('flex shrink-0 items-center gap-1 rounded-pill px-2 py-0.5 text-[11px] font-semibold', s.chip)}>
            {s.icon}
            {t(s.label)}
          </span>
        </div>
        {/* Second line, never the same line — a time competing with the name is
            what truncated the name in the weekly queue. */}
        {detail && <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">{detail}</p>}
      </div>

      <span className="shrink-0 text-[11px] font-semibold text-ink-500 tabular-nums">{shortDate(row.date)}</span>
    </div>
  );
}

/**
 * The one line under the name. Only digits are LTR-isolated, never the surrounding
 * Hebrew — isolating a whole sentence lays it out left-to-right and throws the
 * number to the far visual end, the defect that got through every measured audit
 * rule on the weekly queue.
 */
function detailText(row: DispatchRow, t: Translator): React.ReactNode {
  switch (row.state) {
    case 'send_failed':
      // Garmin's own words are kept verbatim and untranslated — but they are no longer the
      // whole line, because on their own they are not readable as a decision. The comment
      // that used to sit here named the exact failure: a coach seeing "No Garmin auth token"
      // re-pushes instead of asking the athlete to reconnect. Keeping the raw text and
      // refusing to paraphrase it did not fix that; it just left the reading to the coach.
      //
      // So the verdict comes first, in a sentence that says what to DO, and the raw text
      // stays underneath it as the record. `blame` comes from the same classifier the send
      // path uses to decide whether the athlete was notified, which is why the reconnect
      // line can promise they were told — see lib/garmin/delivery-failure.ts.
      return (
        <>
          {row.blame === 'reconnect'
            ? t('detailReconnect')
            : row.blame === 'ours'
              ? t('detailOurs')
              : t('detailFailed')}
          {/* The raw text is SECONDARY to the verdict above it, but it cannot be dimmer:
              `text-ink-300` measured 1.92:1 here, which is a sentence the coach is being
              shown and cannot read. So the hierarchy is carried by a label rather than by
              colour — "גרמין:" also says whose words these are, which is the reason they are
              quoted verbatim in the first place. */}
          {row.detail && (
            <span className="mt-0.5 block" dir="auto">
              <span className="font-semibold">{t('garminLabel')}{' '}</span>{row.detail}
            </span>
          )}
        </>
      );
    case 'unconfirmed':
      return t('detailUnconfirmed');
    case 'not_sent':
      return t('detailNotSent');
    case 'blind':
      return row.connection === 'none'
        ? t('detailBlindNone')
        : t('detailBlindStale');
    case 'ran_from_it': {
      const at = clockTime(row.confirmedAt);
      return at ? t.rich('detailRanFromItAt', { time: at, n: bdi }) : t('detailRanFromIt');
    }
    case 'on_account': {
      const at = clockTime(row.sentAt);
      return at ? t.rich('detailOnAccountAt', { time: at, n: bdi }) : t('detailOnAccount');
    }
    case 'ran_freestyle':
      return t('detailRanFreestyle');
    case 'no_run':
      return t('detailNoRun');
  }
}

/** The fetching wrapper. Staff-only screen, so it does not guard on identity here. */
export function WatchDispatch({
  weekStart,
  onBuild,
}: {
  weekStart: string;
  /** "לבנות" for a trainee with no plan this week; the shell opens the composer. */
  onBuild?: (athleteId: string) => void;
}) {
  const t = useTranslations('watchDispatch');
  const [report, setReport] = useState<(DispatchReport & { roster?: DispatchRosterEntry[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // A refetch after a resend keeps the screen up; only a new week blanks it.
    setReport(prev => (prev && (prev as { weekStart?: string }).weekStart === weekStart ? prev : null));
    setError(null);
    (async () => {
      try {
        const res = await fetch(scoped(`/api/academy/dispatch?weekStart=${encodeURIComponent(weekStart)}`), {
          headers: await apiHeaders(),
        });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) { setError(data?.error || t('loadError')); return; }
        setReport(data as DispatchReport);
      } catch {
        if (!cancelled) setError(t('loadError'));
      }
    })();
    return () => { cancelled = true; };
    // `t` is left out on purpose: a locale switch must not refetch (no behaviour change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart, reload]);

  if (error) return <p className="py-6 text-center text-xs text-accent-red-ink">{error}</p>;
  if (!report) return <p className="py-6 text-center text-xs text-ink-400">{t('loading')}</p>;
  return <DispatchList report={report} weekStart={weekStart} onBuild={onBuild} onChanged={() => setReload(n => n + 1)} />;
}
