'use client';

import { useMemo, useState } from 'react';
import { bandMeaning, levelName } from '@/lib/academy/bands';
import { BandPaces } from './BandPaces';
import {
  ArrowLeftRight, CalendarX, ChevronLeft, ClipboardList, Copy, Gauge, MessageSquare, PauseCircle, Plus, Sparkles, Timer, Trophy, TrendingUp, UserPlus, Users, Watch, HeartPulse,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { COMPLIANCE_HEX } from '@/lib/academy/compliance';
import type { TraineeStrip } from '@/lib/academy/coach-tools-payload';
import type { ReadinessAlert } from '@/lib/academy/readiness-board';
import { cn } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';
import { TrendMark } from './book/ui';
import { EmptyState, SkeletonList, SaveFailed } from '@/components/ui';
import {
  ageLabel, initialsLine, weekSquares,
  type AcademyHomeResponse, type GrowthWeek, type WaitingItem, type WaitingKind,
} from '@/lib/academy/home';
import type { Suggestion } from '@/lib/academy/suggestions';
import type { AcademyMembersResponse } from './types';
import { memberCoachIds } from '@/lib/academy/members';
import { ActionCards } from './ActionCards';
import type { ActionCard, ActionKind } from '@/lib/academy/action-cards';
import { AfterApprovalNote, TestApprovalCard, type Approval } from './completion/TestApprovalCard';

// The academy home, as phone 1 of the approved mockup (academy-manager-v5.html)
// draws it, top to bottom:
//
//   growth card   how many are in the academy, week after week: who was there
//                 (dark), who joined that week (light), a red dot where someone left
//   this week     three squares — on plan · behind · didn't run
//   suggestion    the one smart next step, with its ⋯
//   quick actions trainee · coach for a trainee · coach
//   waiting       "מחכה לך", most urgent first, one button each
//
// Above all of it, only when there is one: the readiness alert (trainee-experience-v2 C1) as
// a story card — the most tired trainee, whose pace-up suggestion is held — into the
// readiness board (?tab=readiness).
//
// Presentational: the shell (AcademyShell) owns the fetches, the suggestion and
// the waiting list, so the badges on the areas bar and the rows here are the
// same numbers.

export type SquareKey = 'onPlan' | 'behind' | 'notRun';
export type QuickKey = 'add' | 'move' | 'coach';

const VIOLET = '#5B21D6';

/** `<m>` in the messages: a number kept left to right inside the Hebrew line. */
const m = (c: React.ReactNode) => <bdi dir="ltr">{c}</bdi>;

export function AcademyHome({
  data, isLoading, prev, home, waiting, suggestion, suggestionBusy, suggestionFailed, capacity, isManager,
  onSquare, onSuggestion, onSuggestionMore, onQuick, onWaiting, strips, onStrip, readinessAlert, readinessHeld, onReadiness,
  actionCards, onAction, approvalCards, onApprovalDecided, onApprovalCorrect, onTrainee, threadsUnread, threadsCount, onThreads, onBandsChanged,
}: {
  data: AcademyMembersResponse | undefined;
  isLoading: boolean;
  /** Last week's payload, for the arrow on the plan percentage. */
  prev: AcademyMembersResponse | undefined;
  home: AcademyHomeResponse | undefined;
  waiting: WaitingItem[];
  suggestion: Suggestion | null;
  suggestionBusy?: boolean;
  /** The one-tap suggestion was not saved: said on its card. */
  suggestionFailed?: string | null;
  capacity: number;
  isManager: boolean;
  onSquare: (key: SquareKey) => void;
  onSuggestion: (s: Suggestion) => void;
  onSuggestionMore: (s: Suggestion) => void;
  onQuick: (key: QuickKey) => void;
  onWaiting: (item: WaitingItem) => void;
  /** "What to do now" (lib/academy/action-cards.ts), first on the home. */
  actionCards?: ActionCard[];
  onAction?: (kind: ActionKind) => void;
  /** This week per trainee, as colour squares (the coach tools' payload). */
  strips?: TraineeStrip[];
  onStrip?: (athleteId: string) => void;
  /** GET /api/academy/readiness's alert, when there is one. */
  readinessAlert?: ReadinessAlert | null;
  /** Their pace-up suggestion is held right now (the coach tools' `paused`). */
  readinessHeld?: boolean;
  onReadiness?: () => void;
  /**
   * Test submissions with their detail (academy-existing-trainees, phone 5): drawn as cards at
   * the top of "מחכה לך", in place of the one-line "טסט לאישור" row.
   */
  approvalCards?: Approval[];
  onApprovalDecided?: () => void;
  onApprovalCorrect?: (a: Approval) => void;
  /** Open one trainee's full picture (MemberSheet). */
  onTrainee?: (athleteId: string) => void;
  /** The academy threads this viewer sees, and how many messages are unread in them. */
  threadsUnread?: number;
  threadsCount?: number;
  onThreads?: () => void;
  /** Reload after a band's pace changes (BandPaces). */
  onBandsChanged?: () => void | Promise<void>;
}) {
  const [allWaiting, setAllWaiting] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const tc = useTranslations('actionCards');
  const th = useTranslations('academyHome');
  const members = useMemo(() => data?.members ?? [], [data]);
  const squares = useMemo(() => weekSquares(members), [members]);

  if (isLoading && !data) return <SkeletonList count={5} />;
  if (!data || members.length === 0) {
    return <EmptyState icon={Users} title={th('emptyTitle')} description={th('emptyBody')} />;
  }

  const approved = members.filter((m) => m.approved);
  const unpaired = approved.filter((m) => memberCoachIds(m).length === 0).length;
  const coachRows = (data.coaches ?? []).filter((c) => c.coachId);
  const rate = data.team.completionRate;
  const prevRate = prev?.team.completionRate ?? null;
  const rateDiff = rate !== null && prevRate !== null ? Math.round((rate - prevRate) * 100) : null;
  const cards = approvalCards ?? [];
  const rowsWaiting = cards.length ? waiting.filter((w) => w.kind !== 'approvals') : waiting;
  // The kinds an action card already counts (AcademyShell → buildActionCards).
  const covered = new Set<WaitingKind>(actionCards?.length ? ['pain', 'threads', 'form', 'registrations', 'approvals'] : []);
  const coveredRows = rowsWaiting.filter((w) => covered.has(w.kind));
  const otherRows = rowsWaiting.filter((w) => !covered.has(w.kind));

  return (
    <div className="space-y-2.5" dir="rtl">
      {readinessAlert && onReadiness && <ReadinessStory alert={readinessAlert} held={!!readinessHeld} onOpen={onReadiness} />}

      {/* What to do now (P2 item 16): a verb, one sentence with the count in it, one button. */}
      {!!actionCards?.length && <ActionCards cards={actionCards} onAction={(k) => onAction?.(k)} />}

      {/* The rest of the waiting list, one row each (a watch that missed a workout, a pace to
          decide…): no card speaks for these, so they stay in sight. What a card already
          counts — and the inline test approvals — sit behind one quiet toggle. */}
      {otherRows.length > 0 && (
        <div data-tour="coach-waiting" className="overflow-hidden rounded-card bg-card">
          {(allWaiting ? otherRows : otherRows.slice(0, 3)).map((w) => <WaitingRow key={w.key} item={w} onClick={() => onWaiting(w)} />)}
        </div>
      )}
      {otherRows.length > 3 && (
        <button type="button" onClick={() => setAllWaiting((v) => !v)} className="mx-1 -my-1 min-h-[44px] text-xs font-extrabold text-brand-600">
          {allWaiting ? th('less') : th('all')}
        </button>
      )}
      {(cards.length > 0 || coveredRows.length > 0) && (
        <button type="button" onClick={() => setListOpen((v) => !v)} aria-expanded={listOpen}
          className="mx-1 -my-1 block min-h-[44px] text-xs font-bold text-brand-600">
          {listOpen ? tc('hideList') : tc('showList')}
        </button>
      )}
      {listOpen && (
        <>
          {cards.map((a) => (
            <TestApprovalCard key={a.testId} approval={a} onDecided={() => onApprovalDecided?.()} onCorrect={(x) => onApprovalCorrect?.(x)} />
          ))}
          {/* What approving does, once under the cards (the mockup's green note). */}
          {cards.length > 0 && <AfterApprovalNote name={cards.length === 1 ? cards[0].name.split(' ')[0] || null : null} />}
          {coveredRows.length > 0 && (
            <div className="overflow-hidden rounded-card bg-card">
              {coveredRows.map((w) => <WaitingRow key={w.key} item={w} onClick={() => onWaiting(w)} />)}
            </div>
          )}
        </>
      )}

      {/* 1 · Growth */}
      <section className="rounded-card bg-card px-3 pb-2.5 pt-3" aria-label={th('academyTrainees')}>
        <div className="flex items-end justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <b className="text-[32px] font-black leading-none tracking-tight tabular-nums text-ink-700">{approved.length}</b>
            <span className="text-[13px] font-extrabold text-ink-500">{isManager ? th('academyTrainees') : th('myTrainees')}</span>
          </div>
          <div className="flex shrink-0 gap-1.5">
            {!!home?.month.joined && (
              <span className="rounded-pill bg-accent-600/15 px-2 py-0.5 text-xs font-black text-accent-900">
                <TrendMark up label={th('up')} /> {th.rich('joinedMonth', { count: home.month.joined, m })}
              </span>
            )}
            {!!home?.month.left && (
              <span className="rounded-pill bg-accent-red/10 px-2 py-0.5 text-xs font-black text-accent-red-ink">
                {th.rich('leftMonth', { count: home.month.left, m })}
              </span>
            )}
          </div>
        </div>
        <GrowthChart weeks={home ? home.weeks ?? [] : undefined} />
        <div className="mt-0.5 flex gap-3 text-xs font-bold text-ink-400">
          <span><i className="me-1 inline-block h-[9px] w-[9px] rounded-[3px] bg-brand-600 align-[-1px]" />{th('legendExisting')}</span>
          <span><i className="me-1 inline-block h-[9px] w-[9px] rounded-[3px] bg-[#9FA8FF] align-[-1px]" />{th('legendJoined')}</span>
          <span><i className="me-1 inline-block h-[9px] w-[9px] rounded-full bg-[#E5484D] align-[-1px]" />{th('legendLeft')}</span>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {isManager ? (
            <>
              <Mini value={coachRows.length} label={th('coaches')} />
              <Mini value={unpaired} label={th('noCoach')} tone={unpaired ? 'slow' : undefined} />
              <Mini value={home?.funnel?.live ?? '—'} label={th('onTheWayIn')} tone="violet" />
            </>
          ) : (
            <>
              <Mini value={<bdi dir="ltr">{data.team.activeThisWeek}/{approved.length}</bdi>} label={th('ranThisWeek')} />
              <Mini value={Math.round(data.team.weekKm)} label={th('kmThisWeek')} />
              <Mini value={Math.max(0, capacity - approved.length)} label={th('freeSpots')} tone="violet" />
            </>
          )}
        </div>
      </section>

      {/* 2 · This week, three squares */}
      <section className="rounded-card bg-card p-3" aria-label={th('weekTitle')}>
        <div className="mb-2 flex items-baseline justify-between px-0.5">
          <b className="text-[15px] font-black text-ink-700">{th('weekTitle')}</b>
          {rate !== null && (
            <span className="text-xs font-bold text-ink-400">
              {th.rich('ofPlan', { percent: Math.round(rate * 100), m })}
              {rateDiff !== null && rateDiff !== 0 && (
                <> · <span className={rateDiff > 0 ? 'text-accent-900' : 'text-accent-red-ink'}><TrendMark up={rateDiff > 0} label={th(rateDiff > 0 ? 'up' : 'down')} /> <bdi dir="ltr">{Math.abs(rateDiff)}%</bdi></span></>
              )}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-[7px]">
          <Square tone="good" n={squares.onPlan.length} label={th('onPlan')} names={squares.onPlan.map((m) => m.name)} onClick={() => onSquare('onPlan')} />
          <Square tone="slow" n={squares.behind.length} label={th('behind')} names={squares.behind.map((m) => m.name)} onClick={() => onSquare('behind')} />
          <Square tone="bad" n={squares.notRun.length} label={th('notRun')} names={squares.notRun.map((m) => m.name)} onClick={() => onSquare('notRun')} />
        </div>
      </section>

      {/* 3 · The smart suggestion */}
      {suggestion && (
        <section className="flex items-center gap-2.5 rounded-card border-[1.5px] border-[#D9D2FF] bg-gradient-to-br from-[#F2EDFF] to-[#E9ECFF] py-2 pe-2 ps-3" aria-label={th('suggestion')}>
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-card" style={{ color: VIOLET }}>
            <Sparkles className="h-[18px] w-[18px]" />
          </span>
          <span className="min-w-0 flex-1">
            <b className="block text-[13.5px] font-black leading-tight text-ink-700" dir="auto">{suggestion.title}</b>
            <small className="block break-words text-xs text-ink-500" dir="auto">{suggestion.sub}</small>
            {suggestionFailed && <SaveFailed text={suggestionFailed} />}
          </span>
          <button
            type="button"
            onClick={() => onSuggestion(suggestion)}
            disabled={suggestionBusy}
            className="min-h-[44px] shrink-0 rounded-xl px-3 text-[12.5px] font-extrabold text-white disabled:opacity-60"
            style={{ background: VIOLET }}
          >
            {suggestionBusy ? '…' : suggestion.primary}
          </button>
          <button
            type="button"
            onClick={() => onSuggestionMore(suggestion)}
            aria-label={th('suggestionMore')}
            className="grid h-11 w-9 shrink-0 place-items-center rounded-xl bg-card text-lg font-black leading-none"
            style={{ color: VIOLET }}
          >
            ⋯
          </button>
        </section>
      )}

      {/* 4 · Quick actions */}
      {/* The roster is the manager's to change; a coach's home has no such row. */}
      {isManager && (
        <div className="flex gap-1.5">
          <QuickButton icon={Plus} bg="bg-brand-600" label={th('quickTrainee')} onClick={() => onQuick('add')} />
          <QuickButton icon={ArrowLeftRight} bg="bg-accent-700" label={th('quickAssign')} onClick={() => onQuick('move')} />
          <QuickButton icon={UserPlus} bgStyle={VIOLET} label={th('quickCoach')} onClick={() => onQuick('coach')} />
        </div>
      )}

      {/* 6 · Each trainee's week, as the week list draws it (coach tools, phone 1) */}
      {!!strips?.length && <TraineeStrips strips={strips} onOpen={onStrip} />}

      {/* Every trainee on one line: coach · this week's personal plan · watch (academy-dash.html). */}
      {approved.length > 0 && onTrainee && <TraineeRows members={approved} showCoach={isManager} onOpen={onTrainee} />}

      {/* The chats: the manager is in every one of them. */}
      {onThreads && (threadsCount ?? 0) > 0 && (
        <button type="button" onClick={onThreads} className="flex min-h-[56px] w-full items-center gap-3 rounded-card bg-card px-3 text-start active:bg-page/60">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#F1EAFE] text-[#7C3AED]"><MessageSquare className="h-[18px] w-[18px]" /></span>
          <span className="min-w-0 flex-1">
            <b className="block text-sm font-extrabold text-ink-700">{th.rich('threads', { count: threadsCount ?? 0, m })}</b>
            <small className="block text-xs text-ink-500">{isManager ? th('threadsManager') : th('threadsCoach')}</small>
          </span>
          {!!threadsUnread && <bdi dir="ltr" className="rounded-pill bg-accent-red px-2 text-xs font-black leading-5 text-white">{threadsUnread}</bdi>}
          <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
        </button>
      )}

      {/* The coaches: whose weeks are written. */}
      {isManager && coachRows.length > 0 && <CoachPlansRow members={approved} coaches={coachRows} />}

      {/* The bands' paces — the one setting the planner prices everyone by. It lived on the old
          overview and was lost when the five-area shell replaced it (academy E2E F1, 2026-11-10).
          Collapsed to one line once every band is set; wears a warning while some are missing. */}
      {isManager && (data.bands?.length ?? 0) > 0 && onBandsChanged && (
        <BandPaces bands={data.bands} canEdit={data.scope === 'academy'} onChanged={onBandsChanged} />
      )}
    </div>
  );
}

const STRIPS_SHOWN = 4;

/** One trainee per row: name, then coach · plan this week · watch. */
function TraineeRows({ members, showCoach, onOpen }: {
  members: AcademyMembersResponse['members']; showCoach: boolean; onOpen: (athleteId: string) => void;
}) {
  const th = useTranslations('academyHome');
  return (
    <section aria-label={th('trainees')} data-tour="coach-trainees">
      <b className="mx-1 mb-1.5 block text-[15px] font-black text-ink-700">{th.rich('traineesCount', { count: members.length, m })}</b>
      <div className="overflow-hidden rounded-card bg-card">
        {members.map((m) => {
          const coach = (m.academyCoachNames ?? []).filter(Boolean).map((n) => n.split(' ')[0]).join(' · ');
          return (
            <button key={m.athleteId} type="button" onClick={() => onOpen(m.athleteId)} data-tour="coach-trainee" data-tour-athlete={m.athleteId}
              className="flex min-h-[58px] w-full items-center gap-3 border-b border-page px-3 py-2 text-start last:border-b-0 active:bg-page/60">
              <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-[#F1EAFE] text-xs font-black text-[#7C3AED]">
                {m.avatarUrl
                  ? <SizedImg src={m.avatarUrl} px={48} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                  : m.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('')}
              </span>
              <span className="min-w-0 flex-1">
                <b className="block truncate text-sm font-extrabold text-ink-700"><bdi>{m.name}</bdi></b>
                {m.band && (
                  <small className="block break-words text-xs text-ink-400">{levelName(m.band.name)}{bandMeaning(m.band) ? ` · ${bandMeaning(m.band)}` : ''}</small>
                )}
                <small className="block break-words text-xs text-ink-500">
                  {showCoach && (coach ? <><bdi>{coach}</bdi> · </> : <span className="text-band-3-ink">{th('noCoach')} · </span>)}
                  {m.hasPersonalPlan === false ? <span className="font-bold text-band-3-ink">{th('noPlan')}</span>
                    : m.hasPersonalPlan ? <span className="font-bold text-accent-900">{th('hasPlan')}</span> : null}
                  {m.hasPersonalPlan !== undefined && ' · '}
                  {m.hasGarmin ? th('watchConnected') : <span className="text-[#0B6BCB]">{th('watchNotConnected')}</span>}
                </small>
              </span>
              <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Per coach: how many of their trainees already have this week written. */
function CoachPlansRow({ members, coaches }: {
  members: AcademyMembersResponse['members']; coaches: AcademyMembersResponse['coaches'];
}) {
  const th = useTranslations('academyHome');
  const rows = coaches.map((c) => {
    const mine = members.filter((m) => !m.planOutside && (m.academyCoachIds ?? []).includes(c.coachId as string));
    return { id: c.coachId as string, name: (c.coachName ?? '').split(' ')[0], total: mine.length, written: mine.filter((m) => m.hasPersonalPlan).length };
  }).filter((r) => r.total > 0);
  if (!rows.length) return null;
  return (
    <section className="rounded-card bg-card px-3 py-2.5" aria-label={th('coaches')}>
      <b className="block text-[13px] font-black text-ink-500">{th('plansByCoach')}</b>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
        {rows.map((r) => (
          <span key={r.id} className="text-sm font-bold text-ink-700">
            <bdi>{r.name}</bdi> <bdi dir="ltr" className={r.written < r.total ? 'text-band-3-ink' : 'text-accent-900'}>{r.written}/{r.total}</bdi>
          </span>
        ))}
      </div>
    </section>
  );
}

function TraineeStrips({ strips, onOpen }: { strips: TraineeStrip[]; onOpen?: (athleteId: string) => void }) {
  const t = useTranslations('academyTools.strips');
  const [all, setAll] = useState(false);
  const shown = all ? strips : strips.slice(0, STRIPS_SHOWN);
  return (
    <>
      <div className="mx-1 -mb-0.5 mt-0.5 flex items-baseline justify-between">
        <b className="text-[15px] font-black text-ink-700">{t('title')}</b>
        {strips.length > STRIPS_SHOWN && (
          <button type="button" onClick={() => setAll((v) => !v)} className="-my-3 min-h-[44px] min-w-[44px] px-1 text-xs font-extrabold text-brand-600">
            {all ? t('less') : t('all')}
          </button>
        )}
      </div>
      <div className="overflow-hidden rounded-card bg-card">
        {shown.map((s) => (
          <button
            key={s.athleteId}
            type="button"
            onClick={() => onOpen?.(s.athleteId)}
            aria-label={t('openWeek', { name: s.name })}
            className="flex min-h-[58px] w-full items-center gap-2.5 border-b border-page/70 px-3 py-2 text-start last:border-0 active:bg-page/40"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#ECEBFF] text-xs font-black text-[#5B21D6]">{initialsLine([s.name], 1)}</span>
            <span className="min-w-0 flex-1">
              <b className="block truncate text-sm font-extrabold text-ink-700"><bdi>{s.name}</bdi></b>
              <small className="block text-xs text-ink-400">
                {s.planned ? t.rich('count', { done: s.done, planned: s.planned, m: (c) => <bdi dir="ltr">{c}</bdi> }) : t('none')}
              </small>
            </span>
            <span className="flex shrink-0 gap-1" aria-hidden>
              {/* One a workout: with days of two there can be more than seven, all of them drawn, narrower. */}
              {s.colors.map((c, i) => (
                <i key={i} className={cn('block h-[26px]', s.colors.length > 7 ? 'w-[9px]' : 'w-[26px]', 'overflow-hidden rounded-lg bg-page/70 shadow-[inset_0_0_0_1px_rgba(20,22,40,.06)]')}>
                  <i className="block h-[4px]" style={{ background: COMPLIANCE_HEX[c] }} />
                </i>
              ))}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

// ── Pieces ──────────────────────────────────────────────────────────────────

/** The readiness alert, as one tappable card into the board (the board says what to do). */
function ReadinessStory({ alert, held, onOpen }: { alert: ReadinessAlert; held: boolean; onOpen: () => void }) {
  const ta = useTranslations('readiness.alert');
  const gender = alert.gender ?? 'other';
  const first = alert.name.split(' ')[0] || alert.name;
  const key = alert.reasons.includes('veryTired') && alert.reasons.includes('rhr') ? 'both' : alert.reasons.includes('veryTired') ? 'veryTired' : 'rhr';
  const tags = { m: (c: React.ReactNode) => <bdi dir="ltr">{c}</bdi>, bdi: (c: React.ReactNode) => <bdi>{c}</bdi> };
  return (
    <button type="button" onClick={onOpen}
      className="flex min-h-[64px] w-full items-center gap-2.5 rounded-card bg-[#FDE7E5] py-2.5 pe-2 ps-3.5 text-start active:opacity-90">
      <span className="min-w-0 flex-1">
        <b className="block text-[14px] font-black leading-snug text-ink-700">{ta.rich(key, { ...tags, name: first, gender, n: Math.max(3, alert.aboveRun) })}</b>
        <small className="mt-0.5 block text-xs leading-snug text-ink-500">{held ? ta('held', { gender }) : ta('plain')} · {ta('story')}</small>
      </span>
      <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" />
    </button>
  );
}

function Mini({ value, label, tone }: { value: React.ReactNode; label: string; tone?: 'slow' | 'violet' }) {
  return (
    <div className="flex items-baseline justify-center gap-1.5 rounded-xl bg-page/60 px-2 py-1.5">
      <b className={cn('text-base font-black tabular-nums', tone === 'slow' ? 'text-band-3-ink' : 'text-ink-700')} style={tone === 'violet' ? { color: VIOLET } : undefined}>{value}</b>
      <span className="min-w-0 break-words text-xs font-extrabold leading-tight text-ink-500">{label}</span>
    </div>
  );
}

const SQUARE_TONE = {
  good: 'bg-accent-600/15 text-accent-900',
  slow: 'bg-band-3/15 text-band-3-ink',
  bad: 'bg-accent-red/10 text-accent-red-ink',
} as const;

function Square({ tone, n, label, names, onClick }: {
  tone: keyof typeof SQUARE_TONE; n: number; label: string; names: string[]; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} disabled={n === 0}
      className={cn('min-h-[76px] rounded-2xl px-2 pb-2 pt-2.5 text-center transition-transform active:scale-[0.98] disabled:active:scale-100', SQUARE_TONE[tone])}>
      <b className="block text-[26px] font-black leading-none tabular-nums">{n}</b>
      <span className="mt-0.5 block text-xs font-extrabold">{label}</span>
      <small className="mt-1 block break-words text-xs opacity-80" dir="ltr">{n ? initialsLine(names) : '—'}</small>
    </button>
  );
}

function QuickButton({ icon: Icon, bg, bgStyle, label, onClick }: {
  icon: React.ComponentType<{ className?: string }>; bg?: string; bgStyle?: string; label: string; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick}
      className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-2xl bg-card text-[12.5px] font-extrabold text-ink-700 active:bg-page/60">
      <span className={cn('grid h-6 w-6 place-items-center rounded-lg text-white', bg)} style={bgStyle ? { background: bgStyle } : undefined}>
        <Icon className="h-[15px] w-[15px]" />
      </span>
      {label}
    </button>
  );
}

const WAITING_ICON: Record<WaitingKind, { icon: React.ComponentType<{ className?: string }>; cls: string }> = {
  threads: { icon: MessageSquare, cls: 'bg-brand-600/10 text-brand-600' },
  dispatch: { icon: Watch, cls: 'bg-accent-red/10 text-accent-red' },
  form: { icon: ClipboardList, cls: 'bg-accent-600/15 text-accent-900' },
  registrations: { icon: ClipboardList, cls: 'bg-accent-600/15 text-accent-900' },
  stuck: { icon: Timer, cls: 'bg-band-3/15 text-band-3-ink' },
  approvals: { icon: TrendingUp, cls: 'bg-band-3/15 text-band-3-ink' },
  results: { icon: Trophy, cls: 'bg-band-3/15 text-band-3-ink' },
  pace: { icon: Gauge, cls: 'bg-accent-600/15 text-accent-900' },
  missed: { icon: CalendarX, cls: 'bg-[#FDF0E2] text-[#8A4308]' },
  copy: { icon: Copy, cls: 'bg-[#ECEBFF] text-[#5B21D6]' },
  paused: { icon: PauseCircle, cls: 'bg-[#FDF0E2] text-[#8A4308]' },
  no_plan: { icon: CalendarX, cls: 'bg-[#F1EAFE] text-[#7C3AED]' },
  quiet: { icon: Timer, cls: 'bg-[#FDF0E2] text-[#8A4308]' },
  no_test: { icon: Gauge, cls: 'bg-band-3/15 text-band-3-ink' },
  pain: { icon: HeartPulse, cls: 'bg-accent-red/10 text-accent-red-ink' },
};

const TOOL_KINDS = new Set<WaitingKind>(['pace', 'missed', 'copy', 'paused']);

function WaitingRow({ item, onClick }: { item: WaitingItem; onClick: () => void }) {
  const { icon: Icon, cls } = WAITING_ICON[item.kind];
  const age = ageLabel(item.ageHours);
  // The coach tools' rows explain themselves in a sentence (the mockup's phone 1), so they
  // wrap to two lines instead of cutting it off. RTL, not auto: a sentence that opens with a
  // Latin name ("Shahar מהיר מהתוכנית…") would otherwise be laid out left to right.
  const tool = TOOL_KINDS.has(item.kind);
  return (
    <button type="button" onClick={onClick}
      {...(item.kind === 'no_plan' && item.target.athleteId ? { 'data-tour': 'coach-trainee', 'data-tour-athlete': item.target.athleteId } : {})}
      className={cn('flex w-full items-center gap-2.5 border-b border-page/70 px-3 text-start last:border-0 active:bg-page/40', 'min-h-[58px] py-2')}>
      <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl', cls)}><Icon className="h-[18px] w-[18px]" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <b className={cn('text-sm font-extrabold text-ink-700', tool ? 'line-clamp-2 leading-tight' : 'truncate')} dir={tool ? 'rtl' : 'auto'}>{item.title}</b>
          {age && <bdi className="shrink-0 rounded-md bg-page/70 px-1.5 text-xs font-extrabold text-ink-400">{age}</bdi>}
        </span>
        <small className={cn('block text-xs text-ink-400', tool ? 'mt-0.5 line-clamp-2 leading-snug' : 'break-words')} dir={tool ? 'rtl' : 'auto'}>{item.sub}</small>
      </span>
      <span className="shrink-0 rounded-xl bg-brand-600/10 px-3 py-2 text-[12.5px] font-extrabold text-brand-600">{item.action}</span>
    </button>
  );
}

// ── The growth chart ────────────────────────────────────────────────────────

const fmtDay = (iso: string) => { const [, m, d] = iso.split('-').map(Number); return `${d}.${m}`; };

/**
 * Twelve weeks as stacked bars, time running left to right like every chart in
 * the app (so the SVG is LTR even in an RTL page). A tap on a bar names that week.
 */
export function GrowthChart({ weeks }: { weeks?: GrowthWeek[] }) {
  const th = useTranslations('academyHome');
  const locale = useLocale();
  const month = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }), [locale]);
  const [picked, setPicked] = useState<number | null>(null);
  const W = 334, H = 96, TOP = 14, BASE = 78;
  // Loading → a placeholder; loaded with no weeks (a read failed, or a brand-new academy)
  // → nothing, rather than a grey box that never fills.
  if (!weeks) return <div className="mt-2 h-[96px] animate-pulse rounded-xl bg-page/50" />;
  const n = weeks.length;
  if (!n) return null;
  const max = Math.max(1, ...weeks.map((w) => w.trainees));
  const slot = W / n;
  const bw = Math.min(20, slot - 8);
  const scale = (v: number) => (v / max) * (BASE - TOP - 8);
  const labels = new Set<number>([0, n - 1]);
  for (let i = 1; i < n - 1; i++) {
    if (weeks[i].weekStart.slice(5, 7) !== weeks[i - 1].weekStart.slice(5, 7) && i > 2 && i < n - 4) labels.add(i);
  }
  const p = picked !== null ? weeks[picked] : null;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 block w-full overflow-visible" style={{ direction: 'ltr' }} role="img"
        aria-label={th('chartLabel', { first: weeks[0].trainees, weeks: n, last: weeks[n - 1].trainees })}>
        {[BASE, (BASE + TOP) / 2, TOP].map((y) => <line key={y} x1={0} x2={W} y1={y} y2={y} stroke="#EEEEF3" />)}
        {weeks.map((w, i) => {
          const x = i * slot + (slot - bw) / 2;
          const hE = scale(w.existing);
          const hJ = scale(w.joined);
          const on = picked === i;
          return (
            <g key={w.weekStart} onClick={() => setPicked(on ? null : i)} style={{ cursor: 'pointer' }} opacity={picked === null || on ? 1 : 0.45}>
              <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" />
              {hE > 0 && <rect x={x} y={BASE - hE} width={bw} height={hE} rx={hJ > 0 ? 2 : 4} fill="#1525FF" />}
              {hJ > 0 && <rect x={x} y={BASE - hE - hJ - (hE > 0 ? 2 : 0)} width={bw} height={hJ} rx={4} fill="#9FA8FF" />}
              {w.left > 0 && <circle cx={x + bw / 2} cy={85} r={3.2} fill="#E5484D" />}
              {i === n - 1 && (
                <text x={x + bw / 2} y={BASE - hE - hJ - 6} textAnchor="middle" style={{ fontSize: 12, fontWeight: 900, fill: '#1F2030' }}>{w.trainees}</text>
              )}
              {labels.has(i) && (
                <text x={i === 0 ? 0 : i === n - 1 ? W : x + bw / 2} y={95} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} style={{ fontSize: 12, fill: '#5F5F5F' }}>
                  {i === n - 1 ? th('thisWeek') : month.format(new Date(`${w.weekStart}T12:00:00Z`))}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {p && (
        <div className="pointer-events-none absolute inset-x-0 top-0 mx-auto w-fit rounded-pill bg-ink-700 px-2.5 py-1 text-xs font-bold text-white">
          {th.rich('pickedWeek', { day: fmtDay(p.weekStart), count: p.trainees, m })}
          {p.joined > 0 && <> · <bdi dir="ltr">+{p.joined}</bdi></>}
          {p.left > 0 && <> · {th.rich('pickedLeft', { count: p.left, m })}</>}
        </div>
      )}
    </div>
  );
}
