'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { formatPace } from '@/components/activity/format';
import { apiHeaders, useApi } from '@/lib/api';
import { TESTS_CHANGED_EVENT } from './TestBoard';
import { cn } from '@/lib/utils';
import { initialsOf } from './types';
import { RecordTest } from './RecordTest';
import { PendingTests, type PendingSubmission } from './PendingTests';
import { TestRoundSheet } from './TestRoundSheet';
import { TestAnalysisSheet } from './TestAnalysisSheet';
import type { Direction, Registry, RegistryRow } from '@/lib/academy/tests';
import { scoped } from '@/lib/academy/client-scope';

/** The registry plus whatever is waiting on staff. `pending` is absent pre-migration 108. */
type RegistryResponse = Registry & { pending?: PendingSubmission[] };

// ── The test registry, in place of the Excel ─────────────────────────────────
//
// Section 5's `מרשם הטסטים`. The club already records these tests; what it cannot get out
// of a spreadsheet is the line the mockup itself writes: "4 trainees have not tested in
// over four months — without a test there is no threshold update, and their plans are
// running on old data."
//
// So the screen is ranked on THAT and not on who improved. A trainee getting slower is
// information for their coach and is often entirely expected — a base block, a return from
// injury, a hot week. An athlete whose threshold is four months old is the academy's own
// process failing: every workout written for them is priced for a runner who no longer
// exists. One of those is a coaching conversation and the other is a queue, and only the
// queue belongs at the top of a screen.
//
// The ordering, the staleness rule, and every direction come from `lib/academy/tests.ts`.
// Nothing here re-sorts and nothing here decides what counts as improvement.

/**
 * Overdue wears band-2, the colour `ATTENTION_STYLE` already uses for `no_coach` and
 * `no_band` — a gap in the academy's own setup rather than a fault of the athlete. That is
 * exactly what a missing test is: nobody scheduled one. It deliberately does NOT wear the
 * red that dispatch uses for "there is no workout on that watch", because nothing is
 * broken here, and it does not wear the single warning colour either, which would put an
 * alarm next to the name of someone who is training perfectly well.
 */
const OVERDUE_CHIP = 'bg-band-2/10 text-band-2-ink';

/**
 * A regression is coloured on the NUMBER only, never as a wash behind the athlete's name.
 * Getting slower between two tests is a fact worth reading, not an accusation, and a red
 * card would make every base block look like a failure.
 */
const DIRECTION_TONE: Record<Direction, string> = {
  improved: 'text-accent-900',
  regressed: 'text-accent-red-ink',
  same: 'text-ink-500',
};

function DeltaText({ sec }: { sec: number }) {
  const rounded = Math.round(sec);
  if (rounded === 0) return <bdi dir="ltr">±0</bdi>;
  return <bdi dir="ltr">{rounded < 0 ? '−' : '+'}{Math.abs(rounded)}</bdi>;
}

/** `2026-09-14` → `14.09`. */
function shortDate(date: string): string {
  const [, month, day] = date.split('-');
  return `${day}.${month}`;
}

/** How long ago, in the unit a person would say it in. */
function ageText(t: ReturnType<typeof useTranslations>, days: number): string {
  if (days < 31) return t('ageDays', { days });
  const months = Math.round(days / 30);
  return t('ageMonths', { months });
}

/** A count kept left-to-right inside the sentence, as the literal markup always did. */
const ltrNumber = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

/** The pure view, mounted by the preview so the audit measures the real component. */
export function RegistryList({
  registry,
  onStartRound,
  onAnalyse,
}: {
  registry: Registry;
  /**
   * `שבץ סבב`. Optional so the preview harness can still mount this component without a sheet,
   * a fetch or a router — which is the whole reason the view is separate from the fetching
   * wrapper. When it is absent the banner is exactly what it was: a sentence.
   */
  onStartRound?: () => void;
  /**
   * `ניתוח` — open the analysis of the test this row is already showing.
   *
   * Takes the row rather than an id, because the caller needs the name for the sheet's header and
   * the row is the only place this screen holds it. Optional for the same reason as above.
   */
  onAnalyse?: (row: RegistryRow) => void;
}) {
  const t = useTranslations('testRegistry');
  const { rows, summary, byBand } = registry;
  const stale = rows.filter(r => r.overdue);
  // The per-trainee rows sit behind the summary. The KPIs and the stale banner are what a
  // manager reads; eleven identical cards under them pushed the per-band answer off the
  // phone. Everyone the banner names is one tap away, and nothing in the list is lost.
  const [showRows, setShowRows] = useState(false);

  // An empty roster is a SETUP gap, and it used to read as "nothing to see here" in grey
  // 11px. It is the one state where the screen has to say what is missing, because the only
  // way into the academy is the registration form — there is no staff toggle that marks an
  // existing member as a trainee, so a coach who sees "no trainees" has no next step unless
  // the screen names one. band-2, like every other academy setup gap: nobody's fault.
  if (!rows.length) {
    return (
      <div className="rounded-card bg-band-2/10 px-3.5 py-3" dir="rtl">
        <p className="text-sm font-bold text-band-2-ink">{t('emptyTitle')}</p>
        <p className="mt-1 text-xs leading-relaxed text-ink-500">{t('emptyBody')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3" dir="rtl">
      {/* Four buckets, not three, because these have to add up to the list below them.
          With only the three directions the header read 2/1/1 above seven rows and the
          other three people were nowhere in it — the dispatch screen's defect exactly.
          `noDelta` is everyone with one test or none, so the row always totals the roster. */}
      <div className="grid grid-cols-4 gap-1.5">
        <Kpi value={summary.improved} label={t('kpiImproved')} tone="text-accent-900" />
        <Kpi value={summary.same} label={t('kpiSame')} tone="text-ink-500" />
        <Kpi value={summary.regressed} label={t('kpiRegressed')} tone={summary.regressed ? 'text-accent-red-ink' : 'text-ink-400'} />
        <Kpi value={summary.noDelta} label={t('kpiNoDelta')} tone="text-ink-400" />
      </div>

      {/* The one line worth reading first, and the reason the screen exists. Named
          people, because a count sends nobody anywhere. */}
      {stale.length > 0 ? (
        <div className="rounded-card bg-band-2/10 px-3.5 py-3">
          <p className="flex items-start gap-2 text-xs text-band-2-ink">
            <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-bold">
                {stale.length === 1
                  ? t('staleOne')
                  : t.rich('staleMany', { count: stale.length, n: ltrNumber })}
              </span>
              {' — '}{t('staleReason')}
              {' '}
              {/* Each name isolated AND unbreakable. The roster is Latin-only inside a
                  Hebrew sentence, so `<bdi>` is what keeps a comma from landing against the
                  wrong name — but isolation is not the same as cohesion, and it did not stop
                  the wrap: "Tamar Gold" still broke across the line end, which turned three
                  named people into what reads as four ("…, Tamar" / "Gold, …"). A count of 3
                  above a list of 4 is the kind of thing that makes a coach distrust the
                  whole panel. `whitespace-nowrap` moves the whole name to the next line. */}
              {stale.map((r, i) => (
                <span key={r.athleteId}>
                  {i > 0 && ', '}
                  <bdi dir="ltr" className="whitespace-nowrap">{r.name}</bdi>
                </span>
              ))}
            </span>
          </p>
          {/* The action lives INSIDE the sentence that calls for it.
              This banner is the one place on the screen that says "their plans are running on
              old data", and a coach who reads it has exactly one thing to do about it. Putting
              `שבץ סבב` in the page header instead — where the mockup draws it — would separate
              the reason from the button by the height of a phone, and make the count in the
              banner and the count in the round two unrelated numbers that happen to agree.
              No overdue trainee, no button: the `לכולם יש טסט עדכני` branch below needs no
              action, and an always-visible button that reaches nobody is a dead control. */}
          {onStartRound && (
            <button
              type="button"
              onClick={onStartRound}
              className="mt-2.5 min-h-[44px] w-full rounded-card bg-band-2-ink/10 text-xs font-bold text-band-2-ink"
            >
              {t('startRound')}
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-card bg-card px-3.5 py-3">
          <p className="text-sm font-semibold text-accent-900">{t('allCurrent')}</p>
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowRows(v => !v)}
        aria-expanded={showRows}
        className="flex w-full min-h-[48px] items-center gap-1.5 rounded-card bg-card px-3.5 text-sm font-bold text-ink-700"
      >
        <span className="flex-1 text-start">
          {rows.length === 1 ? t('traineeOne') : t.rich('traineesMany', { count: rows.length, n: ltrNumber })}
          <span className="font-normal text-ink-400"> · {t('lastTestOfEach')}</span>
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-ink-400 transition-transform', showRows && 'rotate-180')} />
      </button>

      {showRows && <div className="space-y-1.5">
        {rows.map(row => (
          <Row
            key={row.athleteId}
            row={row}
            // Only where there is something to analyse. A trainee with no usable test has no
            // measurement to turn into thresholds, and a `ניתוח` button that opens an empty
            // screen teaches the coach to distrust the one beside it that works.
            onAnalyse={onAnalyse && row.lastTestId ? () => onAnalyse(row) : undefined}
          />
        ))}
      </div>}

      {/* The manager's question, which no single athlete's graph answers: does the method
          work, and does it work the same at every level? */}
      {byBand.length > 1 && (
        <div className="rounded-card bg-card p-3.5 space-y-2">
          <h3 className="text-xs font-bold text-ink-900">{t('byBand')}</h3>
          <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-1 text-3xs font-semibold text-ink-400">
            <span>{t('band')}</span><span className="text-end">{t('trainees')}</span><span className="text-end">{t('avgImprovement')}</span>
          </div>
          {byBand.map(band => (
            <div
              key={String(band.bandNumber)}
              className="grid grid-cols-[1fr_auto_auto] items-center gap-2 rounded-pill bg-page px-2 py-1.5 text-[11px]"
            >
              <span className="text-ink-700">
                {band.bandNumber === null ? t('noBand') : t.rich('bandNumbered', { number: band.bandNumber, n: ltrNumber })}
              </span>
              <span className="text-end tabular-nums text-ink-500"><bdi dir="ltr">{band.athletes}</bdi></span>
              <span className={cn('text-end font-semibold tabular-nums', band.direction ? DIRECTION_TONE[band.direction] : 'text-ink-400')}>
                {/* "Not yet" rather than a flattering zero: a band whose members have one
                    test each has no average to report. */}
                {band.averageDeltaSec === null
                  ? <span className="font-normal text-ink-400">{t('notYet')}</span>
                  : <><DeltaText sec={band.averageDeltaSec} /> {t('seconds')}</>}
              </span>
            </div>
          ))}
        </div>
      )}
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

function Row({ row, onAnalyse }: { row: RegistryRow; onAnalyse?: () => void }) {
  const t = useTranslations('testRegistry');
  return (
    <div className="flex items-center gap-3 rounded-card bg-card px-3 py-3 text-start">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-page text-xs font-bold text-ink-500">
        {initialsOf(row.name)}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-bold text-ink-900" dir="auto">{row.name}</span>
          {row.overdue && (
            <span className={cn('shrink-0 rounded-pill px-2 py-0.5 text-[11px] font-semibold', OVERDUE_CHIP)}>
              {row.lastTestDate !== null
                ? t('chipStale')
                : row.excludedCount > 0 ? t('chipExcluded') : t('chipNoTest')}
            </span>
          )}
        </div>
        {/* Second line, never the same line — a date competing with a name is what
            truncated the name in the weekly queue. */}
        <p className="mt-0.5 text-[11px] text-ink-400">
          {/* Two different silences, and they used to read as one. An athlete who never
              tested and an athlete whose only test the coach threw out both have no usable
              date, and telling the coach "no test was ever recorded" about a test he
              recorded himself sends him looking for data loss. */}
          {row.lastTestDate === null
            ? row.excludedCount > 0
              ? row.excludedCount === 1 ? t('onlyTestExcluded') : t('allTestsExcluded')
              : t('neverTested')
            : <>
                <bdi dir="ltr">{shortDate(row.lastTestDate)}</bdi>
                {row.ageDays !== null && <> · {ageText(t, row.ageDays)}</>}
              </>}
        </p>
      </div>

      <div className="shrink-0 text-end">
        <div className="text-sm font-bold tabular-nums text-ink-900">
          <bdi dir="ltr">{row.lastPaceSec === null ? '—' : formatPace(row.lastPaceSec)}</bdi>
        </div>
        <div className={cn('text-[11px] font-semibold tabular-nums', row.direction ? DIRECTION_TONE[row.direction] : 'text-ink-400')}>
          {/* `בסיס` for a first test and `—` for none: one is a baseline, the other is a
              missing measurement, and both used to render as an empty cell. */}
          {row.deltaSec === null
            ? (row.lastTestDate === null ? '—' : t('baseline'))
            : <DeltaText sec={row.deltaSec} />}
        </div>
      </div>

      {/* The pace on this row IS the thing the analysis turns into a plan, so the way in sits
          beside it rather than in a menu. A quiet chip and not a filled button: reading the queue
          is what the coach came here for, and eleven bright buttons down the list would make the
          overdue banner above compete with them. */}
      {onAnalyse && (
        <button
          type="button"
          onClick={onAnalyse}
          aria-label={t('analyseAria', { name: row.name })}
          className="-my-1 shrink-0 rounded-pill bg-page px-2.5 py-2 text-[11px] font-bold text-brand-600"
        >
          {t('analyse')}
        </button>
      )}
    </div>
  );
}

/** The fetching wrapper. Staff-only screen, so it does not guard on identity here. */
export function TestRegistry({
  protocol = '30min',
  scheduling,
}: {
  protocol?: string;
  /**
   * The invitation board (`TestBoard`), injected rather than imported.
   *
   * It fetches its own data, so it does not belong inside this component's loading states — but
   * it does belong at this exact position on the page: BELOW the pending submissions and ABOVE
   * the registry. Both of those are queues of people waiting on the coach, and a submitted
   * result outranks an unanswered invitation because the athlete on the other end of it already
   * believes they have tested. Passing it in is what keeps that order in one place instead of
   * leaving it to whoever next edits the page.
   */
  scheduling?: React.ReactNode;
}) {
  const t = useTranslations('testRegistry');
  const [registry, setRegistry] = useState<RegistryResponse | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [roundOpen, setRoundOpen] = useState(false);
  /** Which test's analysis is open. The id and not a boolean — the sheet analyses one test. */
  const [analysing, setAnalysing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(scoped(`/api/academy/tests?protocol=${encodeURIComponent(protocol)}`), {
        headers: await apiHeaders(),
      });
      const data = await res.json();
      if (!res.ok) { setState('error'); return; }
      if (data?.tableMissing) { setState('missing'); return; }
      setRegistry(data as RegistryResponse);
      setState('ready');
    } catch {
      setState('error');
    }
  }, [protocol]);

  useEffect(() => {
    setState('loading');
    void load();
  }, [load]);

  if (state === 'loading') return <p className="py-6 text-center text-xs text-ink-400">{t('loading')}</p>;
  if (state === 'missing') {
    // The table is not there yet (a hand-pasted migration). The manager is not the person
    // who runs migrations, so the screen says what they can see, not what a developer does.
    return (
      <p className="py-6 text-center text-xs leading-relaxed text-ink-400">{t('missing')}</p>
    );
  }
  if (state === 'error' || !registry) {
    return <p className="py-6 text-center text-xs text-accent-red-ink">{t('loadError')}</p>;
  }
  return (
    <div className="space-y-3">
      {/* FIRST, above even the entry form: a submission nobody has looked at is a number
          the registry below is deliberately ignoring, and the athlete who sent it believes
          they have tested. Anything that reads as optional here makes the screen less
          truthful, not more. */}
      <PendingTests pending={registry.pending ?? []} onDecided={() => { void load(); }} />

      {scheduling}

      {/* The entry form sits ABOVE the list, and the list is what it changes. Recording a
          test is the action this screen exists to make possible — before this the table was
          applied and empty with no way to put anything in it — but the queue is what the
          coach came to read, so the form stays collapsed until asked for. The candidate
          list is the registry's own rows, so the picker can never offer somebody this
          caller is not allowed to record for. */}
      <RecordTest
        athletes={registry.rows.map(r => ({ athleteId: r.athleteId, name: r.name }))}
        protocol={protocol}
        onSaved={() => { void load(); }}
      />
      <RegistryList
        registry={registry}
        onStartRound={() => setRoundOpen(true)}
        onAnalyse={row => setAnalysing(row.lastTestId)}
      />

      {/* The test the ROW is showing, not "this athlete's latest test" refetched here. The
          registry has already decided which test is current — newest, counted, right protocol —
          and asking the question twice is how the screen ends up analysing a test the row above
          it is not displaying. Re-reads the registry after an approval, because approving moves
          the athlete's band and the per-band rollup below is drawn from it. */}
      <TestAnalysisSheet
        open={analysing !== null}
        onOpenChange={open => { if (!open) setAnalysing(null); }}
        testId={analysing}
        onApproved={() => { void load(); }}
      />

      {/* The round's candidates are the registry's OWN rows, unmodified: the list the coach is
          looking at is the list the round is built from, so the banner's count and the round's
          count cannot be two different opinions. Who among them is actually invited is
          `buildRound`'s decision, and it needs the board too — which the sheet reads for itself
          on opening, because the board component beside it fetches its own data and holds it
          privately. */}
      <TestRoundSheet
        open={roundOpen}
        onOpenChange={setRoundOpen}
        candidates={registry.rows}
        protocol={protocol}
        onDone={() => { void load(); window.dispatchEvent(new Event(TESTS_CHANGED_EVENT)); }}
      />
    </div>
  );
}

/**
 * How many submitted test results are waiting on staff — the badge the academy shell
 * puts on its tracking area. The same read the registry makes (SWR shares it when both
 * are mounted), and 0 while loading, on error, or before the pending table exists.
 */
export function usePendingTestsCount(protocol = '30min'): number {
  const { data } = useApi<RegistryResponse & { tableMissing?: boolean }>(
    scoped(`/api/academy/tests?protocol=${encodeURIComponent(protocol)}`),
  );
  return pendingCountOf(data);
}

/** Pure, for the hook and its test. */
export function pendingCountOf(data: { pending?: unknown[] | null } | null | undefined): number {
  return Array.isArray(data?.pending) ? data!.pending!.length : 0;
}
