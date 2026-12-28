'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2, Clock, EyeOff, Watch } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { LoadError, PartialNote } from '@/components/ui';
import { EARLIER_ACCOUNT } from '@/lib/garmin/earlier-account';
import { cn } from '@/lib/utils';
import { initialsOf } from './types';
import type { DispatchReport, DispatchRow, DispatchState } from '@/lib/academy/dispatch';
import type { RosterWithUnsent } from '@/lib/academy/unsent-days';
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
//
// The chip's words are `watchDispatch.state_<state>` in messages/.
const STATE: Record<DispatchState, { chip: string; icon: React.ReactNode }> = {
  send_failed: {
    chip: 'bg-accent-red/10 text-accent-red-ink',
    icon: <AlertTriangle className="h-3 w-3" />,
  },
  unconfirmed: {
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
    chip: 'bg-band-2/10 text-band-2-ink',
    icon: <EyeOff className="h-3 w-3" />,
  },
  not_sent: {
    chip: 'bg-accent-red/10 text-accent-red-ink',
    icon: <AlertTriangle className="h-3 w-3" />,
  },
  ran_from_it: {
    chip: 'bg-accent-600/10 text-accent-900',
    icon: <CheckCircle2 className="h-3 w-3" />,
  },
  on_account: {
    chip: 'bg-brand-600/10 text-brand-600',
    icon: <Watch className="h-3 w-3" />,
  },
  ran_freestyle: {
    chip: 'bg-page text-ink-700',
    icon: null,
  },
  no_run: {
    chip: 'bg-page text-ink-700',
    icon: null,
  },
};

type Translator = ReturnType<typeof useTranslations<'watchDispatch'>>;

/** Isolates a number or a time, never the sentence around it. */
const ltr = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

/** `2026-09-16` → `16.09`, LTR-isolated so RTL cannot swap the two numbers. */
function shortDate(date: string): React.ReactNode {
  const [, month, day] = date.split('-');
  return <bdi dir="ltr">{day}.{month}</bdi>;
}

/** `2026-09-14T21:04:00.000Z` → `21:04` in the club's own wall clock. */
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
  onSending,
}: {
  report: DispatchReport & { roster?: RosterWithUnsent[]; monitorUnread?: boolean };
  /** With it, every failure in the red box gets "לשלוח שוב". Absent in the audit harness. */
  weekStart?: string;
  /** With it, trainees with no plan this week are listed with "לבנות". */
  onBuild?: (athleteId: string) => void;
  /** Refetch after a resend. */
  onChanged?: () => void;
  /** A resend left, and its answer came. */
  onSending?: (on: boolean) => void;
}) {
  const t = useTranslations('watchDispatch');
  const weekday = new Intl.DateTimeFormat(useLocale(), { weekday: 'long', timeZone: 'UTC' });
  const { rows, summary, needsAttention } = report;
  // Trainees in scope whose own plan for the week holds nothing and who were never
  // pushed anything — the dispatch rows cannot show them, there is no slot to show.
  const pushed = new Set(rows.map(r => r.athleteId));
  const missing = (report.roster ?? []).filter(r => r.planWorkouts === 0 && !r.monitorOnly && !pushed.has(r.athleteId));
  const missingBox = onBuild && missing.length > 0 ? (
    <div className="rounded-card bg-card px-3.5 py-2">
      <p className="py-1 text-xs font-bold text-ink-700">
        {missing.length === 1 ? t('noPlanOne') : t.rich('noPlanMany', { count: missing.length, n: ltr })}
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
        {noGarmin.length === 1 ? t('noGarminOne') : t.rich('noGarminMany', { count: noGarmin.length, n: ltr })}
      </p>
      <p className="mt-0.5 text-xs text-ink-500" dir="auto">{noGarmin.map(r => r.name).join(', ')}</p>
    </div>
  ) : null;
  // A saved week that never left: there is a watch to send it to and not one delivery row, so
  // the report has nothing to say about it and the screen used to read "all sent" over it.
  // `sendableWorkouts`, not `planWorkouts`: a week of rest rows only has nothing to send.
  const savedNotSent = (report.roster ?? []).filter(
    r => r.hasGarmin && (r.sendableWorkouts ?? 0) > 0 && !pushed.has(r.athleteId),
  );
  // null = the saved weeks could not be read. Unknown is not "all sent" either.
  const savedUnknown = (report.roster ?? []).some(r => r.sendableWorkouts == null || (r.hasGarmin && pushed.has(r.athleteId) && r.unsentDays === null));
  // Something was sent, and still days of their own week have no delivery at all: a send that broke in
  // the middle, or only the club's workout went (lib/academy/unsent-days.ts).
  const partNotSent = (report.roster ?? []).flatMap(r =>
    r.hasGarmin && pushed.has(r.athleteId) && r.unsentDays?.length ? [{ ...r, days: r.unsentDays }] : []);
  const partNotSentBox = partNotSent.length > 0 ? (
    <div className="rounded-card bg-card px-3.5 py-2.5">
      <p className="text-xs font-bold text-ink-700">{t('partNotSent')}</p>
      {partNotSent.map(r => (
        <p key={r.athleteId} className="mt-0.5 text-xs text-ink-500">
          <bdi>{r.name}</bdi>{': '}
          {r.days.map((day, i) => (
            <span key={day}>{i > 0 && ', '}{weekday.format(new Date(`${day}T00:00:00Z`))} {shortDate(day)}</span>
          ))}
        </p>
      ))}
    </div>
  ) : null;
  // A passed day with no record may have been added after it passed. Not named, and not "all sent".
  const daysUnchecked = (report.roster ?? []).some(r => r.hasGarmin && !!r.uncheckedDays?.length);
  const savedNotSentBox = savedNotSent.length > 0 || savedUnknown ? (
    <div className="rounded-card bg-card px-3.5 py-2.5">
      {savedNotSent.length > 0 && (
        <>
          <p className="text-xs font-bold text-ink-700">{t('savedNotSent')}</p>
          <p className="mt-0.5 text-xs text-ink-500" dir="auto">{savedNotSent.map(r => r.name).join(', ')}</p>
        </>
      )}
      {savedUnknown && <p className="text-xs text-ink-700">{t('savedNotChecked')}</p>}
    </div>
  ) : null;
  // Their plan is written outside the system: off the watch on purpose, so in no list above.
  const monitorOnly = (report.roster ?? []).filter(r => r.monitorOnly);
  const monitorBox = monitorOnly.length > 0 || report.monitorUnread ? (
    <div className="rounded-card bg-card px-3.5 py-2.5">
      {monitorOnly.length > 0 && (
        <>
          <p className="text-xs font-bold text-ink-700">{t('monitorOnly')}</p>
          <p className="mt-0.5 text-xs text-ink-500" dir="auto">{monitorOnly.map(r => r.name).join(', ')}</p>
        </>
      )}
      {report.monitorUnread && <p className="text-xs text-ink-700">{t('monitorUnread')}</p>}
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
        {savedNotSentBox}
        {missingBox}
        {noGarminBox}
        {monitorBox}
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
        <Kpi value={summary.onAccount} label={t('kpiSent')} tone="text-brand-600" />
        <Kpi value={summary.ranFromIt} label={t('kpiRan')} tone="text-accent-900" />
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
                  : t.rich('brokenMany', { count: brokenPeople, n: ltr })}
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
                  <ResendButton key={`${weekStart} ${r.athleteId}`} athleteId={r.athleteId} weekStart={weekStart!} onSent={onChanged} onSending={onSending} className="bg-card" />
                </div>
              ))}
            </div>
          )}
        </div>
      ) : !savedNotSentBox && !partNotSentBox && !daysUnchecked && (
        <div className="rounded-card bg-card px-3.5 py-3">
          <p className="text-sm font-semibold text-accent-900">{t('allSent')}</p>
        </div>
      )}

      {savedNotSentBox}
      {partNotSentBox}
      {missingBox}
      {noGarminBox}
      {monitorBox}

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
                n: ltr,
                b: (chunks) => <b>{chunks}</b>,
              })}
            </span>
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        {rows.map(row => (
          <Row key={`${row.athleteId}:${row.date}`} row={row} />
        ))}
      </div>
    </div>
  );
}

function Kpi({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="rounded-card bg-card px-2 py-2.5 text-center">
      <div className={cn('text-lg font-bold tabular-nums', tone)}><bdi dir="ltr">{value}</bdi></div>
      <div className="text-xs text-ink-500">{label}</div>
    </div>
  );
}

function Row({ row }: { row: DispatchRow }) {
  const t = useTranslations('watchDispatch');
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
          <span className={cn('flex shrink-0 items-center gap-1 rounded-pill px-2 py-0.5 text-xs font-semibold', s.chip)}>
            {s.icon}
            {t(`state_${row.state}`)}
          </span>
        </div>
        {/* Second line, never the same line — a time competing with the name is
            what truncated the name in the weekly queue. */}
        {detail && <p className="mt-0.5 text-xs leading-relaxed text-ink-400">{detail}</p>}
      </div>

      <span className="shrink-0 text-xs font-semibold text-ink-500 tabular-nums">{shortDate(row.date)}</span>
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
      // Not Garmin's words and nobody's fault: they connected another account.
      if (row.detail === EARLIER_ACCOUNT) return t('failEarlierAccount');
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
            ? t('failReconnect')
            : row.blame === 'ours'
              ? t('failOurs')
              : t('failOther')}
          {/* The raw text is SECONDARY to the verdict above it, but it cannot be dimmer:
              `text-ink-300` measured 1.92:1 here, which is a sentence the coach is being
              shown and cannot read. So the hierarchy is carried by a label rather than by
              colour — "גרמין:" also says whose words these are, which is the reason they are
              quoted verbatim in the first place. */}
          {row.detail && (
            <span className="mt-0.5 block" dir="auto">
              <span className="font-semibold">{t('garminSays')}</span> {row.detail}
            </span>
          )}
        </>
      );
    case 'unconfirmed':
      return t('detailUnconfirmed');
    case 'not_sent':
      return t('detailNotSent');
    case 'blind':
      return row.connection === 'none' ? t('detailNoConnection') : t('detailBlind');
    case 'ran_from_it': {
      const at = clockTime(row.confirmedAt);
      return at ? t.rich('ranAt', { time: at, n: ltr }) : t('ran');
    }
    case 'on_account': {
      const at = clockTime(row.sentAt);
      return at ? t.rich('waitingSentAt', { time: at, n: ltr }) : t('waiting');
    }
    case 'ran_freestyle':
      return t('detailFreestyle');
    case 'no_run':
      return t('detailNoRun');
  }
}

/** The fetching wrapper. Staff-only screen, so it does not guard on identity here. */
export function WatchDispatch({
  weekStart,
  onBuild,
  onSending,
}: {
  weekStart: string;
  /** "לבנות" for a trainee with no plan this week; the shell opens the composer. */
  onBuild?: (athleteId: string) => void;
  onSending?: (on: boolean) => void;
}) {
  const t = useTranslations('watchDispatch');
  const [report, setReport] = useState<(DispatchReport & { roster?: RosterWithUnsent[] }) | null>(null);
  // `text` is the server's own message; null falls back to ours, translated at render.
  const [error, setError] = useState<{ text: string | null } | null>(null);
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
        if (!res.ok) { setError({ text: data?.error || null }); return; }
        setReport(data as DispatchReport);
      } catch {
        if (!cancelled) setError({ text: null });
      }
    })();
    return () => { cancelled = true; };
  }, [weekStart, reload]);

  // The re-read after a resend keeps the report it already has.
  if (error && !report) return <LoadError title={t('loadFailed')} description={error.text ?? undefined} onRetry={() => setReload((n) => n + 1)} />;
  if (!report) return <p className="py-6 text-center text-xs text-ink-400">{t('loading')}</p>;
  return (
    <>
      {error && <PartialNote text={t('loadFailed')} onRetry={() => setReload((n) => n + 1)} />}
      <DispatchList report={report} weekStart={(report as { weekStart?: string }).weekStart ?? weekStart} onBuild={onBuild} onChanged={() => setReload(n => n + 1)} onSending={onSending} />
    </>
  );
}
