'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, FileText, GraduationCap, Link2, Mail, MessageCircle, Phone, Plus, RotateCcw, Undo2, UserPlus } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { AcademyRegistrations, IntakeAnswers, IntakeTags } from '@/components/AcademyRegistrations';
import { ageFrom, whatsappNumber } from '@/lib/academy/intake-display';
import { cn } from '@/lib/utils';
import { EmptyState, LoadingBlock, SegmentedControl, Sheet, SaveFailed, LoadError, PartialNote } from '@/components/ui';
import {
  buildFunnel,
  candidateTimeline,
  placeCandidate,
  STAGES,
  type CandidateEvent,
  type CandidateRow,
  type FunnelBoard,
  type FunnelCandidate,
  type StageOwner,
  type TimelineStep,
  PARKED_STAGES,
} from '@/lib/academy/funnel';
import type { Characterization } from '@/lib/academy/characterization';
import { loadCharacterization, saveCharacterization, saveUnknown } from '@/lib/academy/load-characterization';
import { latestEcho } from '@/lib/academy/latest-echo';
import type { LinkableAthlete } from '@/lib/academy/link';
import { CharacterizationSheet } from './CharacterizationForm';
import { LinkAthleteSheet } from './LinkAthleteSheet';
import { AcceptSheet, EmailHistory, InviteSheet, type CandidateEmail, type FunnelCoach, type FunnelPack } from './AdmitSheets';
import { initialsOf } from './types';

// ── The candidates board ─────────────────────────────────────────────────────
//
// One question, answered at a glance: WHO IS STUCK, AND WITH WHOM. Today that
// answer lives in one person's memory and in WhatsApp history, which is why the
// two places candidates are actually lost — the characterization call nobody
// scheduled, and the 30-minute test nobody ran — are invisible until somebody
// happens to remember a name.
//
// Three things about the shape of this screen, all of them load-bearing:
//
//  * **A section per stage that holds somebody; the empty ones fold into one line.**
//    They used to stay as full sections ("an empty stage is the shape of the
//    funnel"), and with one candidate that was nine headers and eight "אין אף אחד"
//    cards — 650px to say one name. The shape is kept, in a single thin line that
//    names every empty stage in order, so nothing about the funnel disappears. The mockup's
//    horizontal kanban became vertical sections for the same reason every other
//    board in this app did: on a 375 px phone a column you have to scroll
//    sideways to reach is a column nobody reads.
//
//  * **One red thing.** `stuck` is the only alarm colour, and it is per-stage:
//    four days of silence is negligence while waiting for a phone call and
//    perfectly normal while waiting for somebody to find a morning for a test.
//    A board where everybody old is red stops being read by week three.
//
//  * **The owner is on the section header, not the card.** Four people are
//    responsible for different steps, and the useful reading is "these six are
//    mine" — not six cards each restating a name. `trainee` says `אצל המתאמן`,
//    because a board that files "he has not run the test yet" under the coach's
//    tasks tells the coach to chase himself.
//
// All the arithmetic is in `lib/academy/funnel.ts`, tested, and this file does
// none of it: the board is `buildFunnel(rows, now)` and the card is
// `candidateTimeline(row)`. `now` is taken in the browser on purpose — the number
// on every card is "days waiting", which is relative to the reader's own today,
// and a server-side count would show an Israeli coach yesterday's number at 00:30.

/** What the card knows beyond the pure funnel row: contact, and migration 126's invite trail. */
type CardExtras = {
  email?: string | null;
  phone?: string | null;
  /** Another address they asked for in the form after they were accepted. Nothing was changed. */
  askedEmail?: { email: string; at: string } | null;
  invitedAt?: string | null;
  acceptedAt?: string | null;
  emails?: CandidateEmail[];
  /** The card is on the account the form opened, which may really be a club member's duplicate. */
  linkedFromForm?: boolean;
  /** The club member this card most likely is (a Strava signup the email could not find). */
  clubMatch?: ClubMatchHint | null;
  /** The form's answers (the card's, else the linked account's). Null before the form. */
  intake?: Record<string, any> | null;
  /** The trainee's coach, by name, once one is assigned. */
  coachName?: string | null;
  /** Their coaches' ids — chosen up front for an existing trainee, so accepting is one tap. */
  coachIds?: string[];
  /** The level they asked for and the one staff chose; the academy pack they are in now. */
  level?: { asked: number | null; staff: number | null };
  track?: { asked: 'teams' | 'online' | null; staff: 'teams' | 'online' | null };
  bandId?: string | null;
};

/** `lib/academy/link-server.ts` ClubMatch, as the board reads it. */
type ClubMatchHint = { athleteId: string; name: string; confidence: 'exact' | 'likely'; text: string; hasStrava: boolean };

interface FunnelResponse {
  candidates: (CandidateRow & CardExtras)[];
  events: CandidateEvent[];
  tableMissing?: boolean;
  /** Whether this reader may invite and accept (manager or academy coach). */
  me?: { canAdmit: boolean; isManager: boolean; athleteId: string | null };
  coaches?: FunnelCoach[];
  packs?: FunnelPack[];
  notRead?: string[];
  /** False before migration 135: the accept takes one coach. */
  multiCoach?: boolean;
}

/**
 * `busy` is one key, because only one request at a time is in flight and the spinner belongs on
 * the control that was tapped. Stages fill that slot by their own key, so leaving and coming
 * back need keys no stage can ever be: the leading underscores are what guarantee that, since
 * every real stage key is a bare word from `STAGES`.
 */
const ARCHIVE = '__archive';
const RESTORE = '__restore';
/** Linking and unlinking share a key: they are the same control, in its two directions. */
const LINK = '__link';

type T = ReturnType<typeof useTranslations<'candidateFunnel'>>;

/** Who to chase. A role, because staffing changes without the funnel changing. */
function ownerLabel(t: T, owner: StageOwner): string {
  return t(`owner.${owner}`);
}

/** A bare number or date inside a sentence: isolated LTR so it never swaps places in RTL. */
const num = (c: ReactNode) => <bdi dir="ltr">{c}</bdi>;

/** `2026-09-14` / ISO → `14.09`. */
function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}.${month}`;
}

/**
 * How long they have been waiting, in the words a person would use.
 *
 * `0` is `היום` and not `0 ימים`: a candidate somebody spoke to this morning is
 * the one row on the board that needs no action, and a zero next to a unit reads
 * as a measurement that failed.
 */
function waitLabel(t: T, days: number): string {
  if (days <= 0) return t('today');
  if (days === 1) return t('yesterday');
  return t('waitDays', { days });
}

// ── One card ─────────────────────────────────────────────────────────────────

function CandidateCard({
  candidate,
  onOpen,
  likelyMember = false,
}: {
  candidate: FunnelCandidate;
  onOpen: (id: string) => void;
  /** Probably somebody already in the club: the card has a match waiting to be confirmed. */
  likelyMember?: boolean;
}) {
  const t = useTranslations('candidateFunnel');
  // Source and goal are half of what tells the coach who this person is, and the
  // wait is the other half. All three on one line, because the card's whole job
  // is to be skimmed.
  const facts = [sourceLabel(t, candidate.source, true), candidate.goal].filter(Boolean);

  return (
    <button
      type="button"
      onClick={() => onOpen(candidate.id)}
      className="w-full flex items-center gap-3 px-4 py-3 min-h-[56px] text-start active:bg-page/60"
    >
      <span className={cn(
        'shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold',
        candidate.stuck ? 'bg-accent-red/10 text-accent-red' : 'bg-page text-ink-500',
      )}>
        {initialsOf(candidate.name)}
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] font-medium text-ink-900 truncate" dir="auto">{candidate.name}</span>
        <span className="block text-xs text-ink-400 truncate" dir="auto">
          {facts.join(' · ')}
          {facts.length > 0 && ' · '}
          {/* NOT wrapped in `<bdi dir="ltr">`. It was, and it rendered `6 ימים בשלב`
              as `ימים בשלב 6` — forcing LTR on a phrase that BEGINS with a number
              lays the number out at the left end, which in an RTL line is last.
              A bdi belongs around a bare number or a date, never around Hebrew. */}
          {waitLabel(t, candidate.daysWaiting)}
        </span>
      </span>
      {likelyMember && (
        <span className="shrink-0 rounded-full bg-[#FFF4E5] px-2 py-0.5 text-xs font-bold text-[#8A4B00]">
          {t('inClub')}
        </span>
      )}
      {candidate.stuck && (
        <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-accent-red/10 px-2 py-0.5 text-xs font-bold text-accent-red">
          <AlertTriangle className="h-3 w-3" />
          {t('stuck')}
        </span>
      )}
      <ChevronLeft className="shrink-0 h-4 w-4 text-ink-400" />
    </button>
  );
}

// ── The board ────────────────────────────────────────────────────────────────

export function FunnelBoardView({
  board,
  onOpen,
  onAdd,
  likelyMembers,
  onOpenRegistrations,
  registrationsPending,
}: {
  board: FunnelBoard;
  onOpen: (id: string) => void;
  onAdd?: () => void;
  /**
   * The platform registrations (AcademyRegistrations) — what the first stage turns
   * into. A row above the stages opens them, so the people who filled the form are
   * reachable from the funnel and not only from a separate section.
   */
  onOpenRegistrations?: () => void;
  /** How many of those wait for approval; the row's badge. */
  registrationsPending?: number;
  /** Card ids with a club match waiting on the card. */
  likelyMembers?: ReadonlySet<string>;
}) {
  // Collapsed by default, and nothing about it is coloured. The people who left are the one
  // group on this screen that needs no action, so they are reachable and quiet — but they must
  // be REACHABLE, because archiving is reversible and a count with no rows behind it is a
  // dead end: somebody who said no in March and came back in September would have to be typed
  // in again, losing the four steps they already did.
  const [showArchived, setShowArchived] = useState(false);
  const t = useTranslations('candidateFunnel');

  return (
    <div>
      <div className="flex items-baseline justify-between px-1 pb-3">
        <div className="flex items-baseline gap-3">
          {/* A Hebrew count agrees with its number, and every one of these three counters
              spends most of its life at 1 — a board with a single candidate would have read
              `1 מועמדים`, `1 תקועים`, `1 יצאו`, which is the kind of mistake that makes a
              screen look machine-written. One is spelled out and the verb goes singular; from
              two up the digit is what somebody is actually reading off the board. Same
              judgement as `waitLabel`, where 0 and 1 are words rather than numbers. */}
          <span className="text-[15px] font-bold text-ink-900">
            {t.rich('liveCount', { n: board.live, num })}
          </span>
          {/* The second number is the whole point of the screen, so it is the
              only coloured thing in the header — and it disappears entirely when
              it is zero rather than rendering a grey `0 תקועים`, which reads as
              a broken counter on the one day the board is clean. */}
          {board.stuck > 0 && (
            <span className="text-[15px] font-bold text-accent-red">
              {t.rich('stuckCount', { n: board.stuck, num })}
            </span>
          )}
        </div>
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            className="inline-flex items-center gap-1 min-h-[44px] px-2 text-xs font-medium text-brand-600"
          >
            <Plus className="h-4 w-4" />
            {t('newCandidate')}
          </button>
        )}
      </div>

      {onOpenRegistrations && (
        <button
          type="button"
          onClick={onOpenRegistrations}
          className="mb-4 flex min-h-[52px] w-full items-center gap-3 rounded-card bg-card px-4 text-start active:bg-page/60"
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-600 text-white"><FileText className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-ink-900">{t('registrations')}</span>
            <span className="block text-xs text-ink-400">{t('registrationsHint')}</span>
          </span>
          {!!registrationsPending && (
            <span className="shrink-0 rounded-pill bg-accent-red px-2 py-0.5 text-xs font-bold text-white"><bdi dir="ltr">{registrationsPending}</bdi></span>
          )}
          <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" />
        </button>
      )}

      {board.live === 0 ? (
        <EmptyState
          icon={UserPlus}
          title={t('empty.title')}
          description={t('empty.description')}
        />
      ) : null}

      {board.live > 0 && (
        <div className="space-y-5">
          {board.columns.filter(column => column.candidates.length > 0).map(column => (
            <div key={column.spec.key}>
              <p className="px-4 mb-1.5 text-xs font-bold uppercase tracking-wider text-ink-400">
                {column.spec.waiting}
                <span className="font-normal normal-case"> · {ownerLabel(t, column.spec.owner)}</span>
              </p>
              <div className="overflow-hidden rounded-card bg-card divide-y divide-page">
                {column.candidates.map(candidate => (
                  <CandidateCard key={candidate.id} candidate={candidate} onOpen={onOpen} likelyMember={likelyMembers?.has(candidate.id)} />
                ))}
              </div>
            </div>
          ))}
          <EmptyStagesLine names={board.columns.filter(column => column.candidates.length === 0).map(column => column.spec.waiting)} />
        </div>
      )}

      {board.archived > 0 && (
        <div className="mt-5">
          <button
            type="button"
            onClick={() => setShowArchived(v => !v)}
            aria-expanded={showArchived}
            // 48 and not 44. At exactly 44 the audit probed the vertical reach as 41.5 —
            // the top 1.5px of the row does not answer a tap, which on a target sized to
            // the floor puts it under the floor. A full-width disclosure row is an iOS
            // list row, and 48 is what that is elsewhere in the app.
            className="flex w-full items-center gap-1.5 min-h-[48px] px-4 text-xs font-bold uppercase tracking-wider text-ink-400"
          >
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', !showArchived && 'ltr:-rotate-90 rtl:rotate-90')} />
            {t.rich('archivedCount', { n: board.archived, num })}
          </button>
          {showArchived && (
            <div className="overflow-hidden rounded-card bg-card divide-y divide-page">
              {board.archivedCandidates.map(candidate => (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={() => onOpen(candidate.id)}
                  className="w-full flex items-center gap-3 px-4 py-3 min-h-[44px] text-start active:bg-page/60"
                >
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm text-ink-500 truncate" dir="auto">{candidate.name}</span>
                    {/* The reason, not the date: "why is he not on the board" is the
                        question this row exists to answer, and a date answers it only
                        for whoever already remembers the conversation. */}
                    {candidate.archivedReason && (
                      <span className="block text-xs text-ink-400 truncate" dir="auto">{candidate.archivedReason}</span>
                    )}
                  </span>
                  <ChevronLeft className="shrink-0 h-4 w-4 text-ink-400" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The empty stages, in funnel order, as one quiet line: `ריקים: שיחת היכרות · טסט 30 דקות`.
 * The "ממתין ל" every label opens with is dropped — the line's own heading says it.
 */
export function emptyStageLabel(waiting: string): string {
  // `ממתין ל`, escaped: the stage labels come from lib/academy/funnel.ts, and this only trims them.
  return waiting.replace(/^\u05DE\u05DE\u05EA\u05D9\u05DF\s+\u05DC/, '');
}

function EmptyStagesLine({ names }: { names: string[] }) {
  const t = useTranslations('candidateFunnel');
  if (!names.length) return null;
  return (
    <p className="px-4 text-xs leading-relaxed text-ink-400">
      <span className="font-bold">{t('emptyStages')} </span>
      {names.map(emptyStageLabel).join(' · ')}
    </p>
  );
}

// ── One candidate's card ─────────────────────────────────────────────────────

/**
 * All the steps, done or not, in order.
 *
 * Every stage is listed whether or not it happened, because the card's promise is
 * that no step disappears — which is also what lets it become the trainee's own
 * history once they join, with no "starting over". A card listing only completed
 * steps would answer "what happened" and not "what is left", and the second
 * question is the one somebody opens this for.
 */
export function CandidateTimelineView({
  steps,
  onStep,
  onUnstep,
  busy,
}: {
  steps: TimelineStep[];
  onStep?: (stage: string) => void;
  onUnstep?: (stage: string) => void;
  busy?: string | null;
}) {
  // Undo is offered on the LAST completed step and nowhere else.
  //
  // The correction a person actually makes is "I just ticked that by mistake". An
  // undo on every green step invites un-ticking step one while steps two to five
  // stand, and that produces exactly the history nobody performed that the board
  // is built to refuse — the funnel reads the first MISSING step as the current
  // one, so the candidate would jump back five sections while their later steps
  // sit above the gap. Fixing a genuinely wrong middle step means un-ticking down
  // to it, which is slower on purpose.
  const lastDone = steps.reduce((found, step, index) => (step.at ? index : found), -1);
  const t = useTranslations('candidateFunnel');

  return (
    <ol className="space-y-0">
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        const state = step.at ? 'done' : step.current ? 'current' : 'todo';
        return (
          <li key={step.spec.key} className="flex gap-3">
            {/* The rail. The line is on the bullet's column and stops at the last
                step, so the timeline reads as finite — a rail running past the
                final step suggests something below it. */}
            <div className="shrink-0 flex flex-col items-center pt-1">
              <span className={cn(
                'w-5 h-5 rounded-full flex items-center justify-center',
                state === 'done' && 'bg-accent-700 text-white',
                state === 'current' && 'border-2 border-brand-600 bg-card',
                state === 'todo' && 'border border-ink-400/40 bg-card',
              )}>
                {state === 'done' && <Check className="h-3 w-3" strokeWidth={3} />}
                {state === 'current' && <span className="w-1.5 h-1.5 rounded-full bg-brand-600" />}
              </span>
              {!last && <span className={cn('w-px flex-1 min-h-[18px]', step.at ? 'bg-accent-700/40' : 'bg-ink-400/20')} />}
            </div>

            <div className={cn('flex-1 min-w-0 pb-3', last && 'pb-0')}>
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <p className={cn(
                    'text-[15px] leading-snug',
                    state === 'todo' ? 'text-ink-400' : 'font-medium text-ink-900',
                  )} dir="auto">
                    {step.spec.done}
                  </p>
                  {step.at ? (
                    <p className="text-xs text-ink-400" dir="auto">
                      <bdi dir="ltr">{shortDate(step.at)}</bdi>
                      {step.recordedBy && ` · ${step.recordedBy}`}
                    </p>
                  ) : step.current ? (
                    <p className="text-xs text-brand-600">
                      {step.spec.owner === 'trainee'
                        ? t('waitingForTrainee')
                        : t('waitingFor', { owner: ownerLabel(t, step.spec.owner) })}
                    </p>
                  ) : null}
                  {/* The one free-text field in the funnel: the sentence a human
                      wants to read three weeks later. Never truncated — a note
                      cut off mid-word is worse than no note. */}
                  {step.note && (
                    <p className="mt-1 rounded-lg bg-page px-2.5 py-1.5 text-xs leading-relaxed text-ink-700" dir="auto">
                      {step.note}
                    </p>
                  )}
                </div>

                {step.at
                  ? onUnstep && index === lastDone && (
                      <button
                        type="button"
                        aria-label={t('undoStep', { step: step.spec.done })}
                        onClick={() => onUnstep(step.spec.key)}
                        disabled={busy === step.spec.key}
                        className="shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center text-ink-400 disabled:opacity-40"
                      >
                        <Undo2 className="h-4 w-4" />
                      </button>
                    )
                  : step.current && onStep && (
                      // Only the OPEN step can be ticked. Ticking step seven
                      // while four is missing produces a history nobody
                      // performed, and the funnel reads the first missing step
                      // as the current one — so the board would not move.
                      <button
                        type="button"
                        onClick={() => onStep(step.spec.key)}
                        disabled={busy === step.spec.key}
                        // `h-11 self-start` and not `min-h-[44px]`: a min-height on a
                        // `rounded-full` element inside a flex row stretched to the
                        // whole row's height and rendered as a 90 px green circle.
                        className="shrink-0 self-start h-11 rounded-full bg-accent-700 px-4 text-xs font-bold text-white disabled:opacity-50"
                      >
                        {t('done')}
                      </button>
                    )}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ── v3's card (academy-form-v3.html, "מה המנהל רואה") ────────────────────────
//
// Who this is and where they are, before anything else: the seven steps as one line
// of dots at the top (blue behind them, a bold ring on the current one, grey ahead),
// and under it the one thing that is waiting, whose it is and since when, with the
// button that records it. Then the answers, sorted by what the reader is deciding.

/** The stages that have a word under their dot (`candidateFunnel.stageShort.*`). Seven of them share 358px, so one short word each. */
const STAGE_SHORT = new Set([
  'form', 'characterization', 'signup', 'test', 'analysis', 'first_plan', 'whatsapp',
]);

/**
 * Parked stages (lib/academy/funnel.ts PARKED_STAGES: the WhatsApp groups) are drawn, so the
 * line says seven steps, but they stay grey and nothing on the card
 * offers to tick them.
 */
const PARKED = PARKED_STAGES;

/** `form` / `club` / `manager`, and everything else is Instagram. */
function sourceKey(source: string | null | undefined): 'form' | 'club' | 'manager' | 'instagram' {
  return source === 'form' || source === 'club' || source === 'manager' ? source : 'instagram';
}

/** Where the card came from, as the end of "התקבל היום · …". */
function sourcePhrase(t: T, source: string | null | undefined): string {
  return t(`sourcePhrase.${sourceKey(source)}`);
}

/** Whole local days from `iso` to `now`: 0 today, 1 yesterday. */
function daysAgo(iso: string, now: string): number {
  const a = new Date(iso);
  const b = new Date(now);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.max(0, Math.round((day(b) - day(a)) / 86_400_000));
}

/** "היום", "אתמול", or "ב־14.10". */
function whenLabel(t: T, iso: string, now: string): ReactNode {
  const d = daysAgo(iso, now);
  if (d === 0) return t('today');
  if (d === 1) return t('yesterday');
  return t.rich('whenOn', { date: shortDate(iso), num });
}

/** The seven dots. RTL, so the first step is on the right and the line fills leftwards. */
export function StageLine({ steps }: { steps: TimelineStep[] }) {
  const t = useTranslations('candidateFunnel');
  return (
    <ol className="mt-3.5 grid grid-cols-7" aria-label={t('stages')}>
      {steps.map((step, i) => {
        const parked = PARKED.has(step.spec.key);
        const state = parked ? 'todo' : step.at ? 'done' : step.current ? 'now' : 'todo';
        // The segment toward the previous dot is blue when this one has been reached.
        const reached = i > 0 && !parked && (step.at || step.current) && steps[i - 1].at;
        const nextReached = i < steps.length - 1 && !PARKED.has(steps[i + 1].spec.key) && step.at && (steps[i + 1].at || steps[i + 1].current);
        return (
          <li key={step.spec.key} className="flex min-w-0 flex-col items-center"
            aria-label={t(state === 'done' ? 'stepDone' : state === 'now' ? 'stepNow' : 'stepTodo', { step: step.spec.done })}
            aria-current={state === 'now' ? 'step' : undefined}>
            <div className="relative flex h-6 w-full items-center justify-center">
              {i > 0 && <span aria-hidden="true" className={cn('absolute right-0 top-1/2 h-0.5 w-1/2 -translate-y-1/2', reached ? 'bg-brand-600' : 'bg-[#E6E6EC]')} />}
              {i < steps.length - 1 && <span aria-hidden="true" className={cn('absolute left-0 top-1/2 h-0.5 w-1/2 -translate-y-1/2', nextReached ? 'bg-brand-600' : 'bg-[#E6E6EC]')} />}
              <span aria-hidden="true" className={cn(
                'relative z-[1] rounded-full',
                state === 'done' && 'h-3.5 w-3.5 bg-brand-600',
                state === 'now' && 'h-5 w-5 border-[3px] border-brand-600 bg-white shadow-[0_0_0_4px_#EEF0FF]',
                state === 'todo' && 'h-3.5 w-3.5 border-2 border-[#BFC0C9] bg-white',
              )} />
            </div>
            <span aria-hidden="true" className={cn('mt-1 text-center text-xs font-bold leading-tight', state === 'now' ? 'text-brand-600' : 'text-ink-400')}>
              {STAGE_SHORT.has(step.spec.key) ? t(`stageShort.${step.spec.key}`) : step.spec.done}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The step that is waiting: its words, whose it is, since when, and the button that records
 * it. Past the stage's own threshold (`stuckAfterDays`) the card goes soft yellow. There is no
 * candidate reminder to send yet, so stuck is shown and not acted on: the button stays the
 * same tick, the colour is the message.
 */
export function NowCard({
  placed,
  ownerName,
  onStep,
  busy,
}: {
  placed: FunnelCandidate;
  ownerName: string;
  onStep?: (stage: string) => void;
  busy?: string | null;
}) {
  const t = useTranslations('candidateFunnel');
  const stage = placed.waitingFor;
  const spec = STAGES.find(s => s.key === stage);
  if (!spec) return null;

  if (PARKED.has(spec.key)) {
    return (
      <div className="mt-3 rounded-[13px] bg-[#F6F6F9] px-3 py-2.5">
        <b className="block text-[14.5px] font-black text-ink-500">{spec.waiting}</b>
        <span className="block text-[12.5px] text-ink-400">{t('paymentsInactive')}</span>
      </div>
    );
  }

  const stuck = placed.stuck;
  // An existing trainee on the way in (no calls): the form, then the manager's approval.
  const existing = placed.source === 'existing';
  const label = existing && spec.key === 'signup' ? t('existingWaitingApproval')
    : existing && spec.key === 'form' ? t('existingWaitingForm')
    : spec.waiting;
  const since = placed.daysWaiting <= 0 ? t('sinceToday')
    : placed.daysWaiting === 1 ? t('sinceYesterday')
    : t.rich('sinceDays', { n: placed.daysWaiting, num });
  return (
    <div className={cn('mt-3 flex items-center gap-2.5 rounded-[13px] px-3 py-2', stuck ? 'bg-[#FBF3E2]' : 'bg-[#EEF0FF]')}>
      <div className="min-w-0 flex-1">
        <b className={cn('block text-[14.5px] font-black', stuck ? 'text-[#8A5A00]' : 'text-brand-600')} dir="auto">{label}</b>
        <span className="block text-[12.5px] text-[#4A4B57]" dir="auto">
          {t.rich('nowLine', { name: ownerName, owner: c => <bdi>{c}</bdi>, since: () => since })}
          {stuck && ` ${t('overNormal')}`}
        </span>
      </div>
      {onStep && (
        <button
          type="button"
          onClick={() => onStep(spec.key)}
          disabled={busy === spec.key}
          className={cn('h-11 shrink-0 whitespace-nowrap rounded-[10px] px-3 text-[13px] font-extrabold text-white disabled:opacity-50', stuck ? 'bg-[#8A5A00]' : 'bg-brand-600')}
        >
          {busy === spec.key ? t('saving') : t('markDone')}
        </button>
      )}
    </div>
  );
}

/** WhatsApp, call, mail: three buttons, each greyed when the card has no such detail. */
function ContactButtons({ phone, email }: { phone?: string | null; email?: string | null }) {
  const t = useTranslations('candidateFunnel');
  const wa = whatsappNumber(phone);
  const cls = 'flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#E6E6EC] bg-white text-[14px] font-bold text-[#33343F]';
  const off = 'pointer-events-none opacity-40';
  return (
    <div className="grid grid-cols-3 gap-2">
      <a href={wa ? `https://wa.me/${wa}` : undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!wa} className={cn(cls, !wa && off)}>
        <MessageCircle className="h-4 w-4 text-[#12753A]" aria-hidden="true" />{t('whatsapp')}
      </a>
      <a href={phone ? `tel:${String(phone).replace(/[^\d+]/g, '')}` : undefined} aria-disabled={!phone} className={cn(cls, !phone && off)}>
        <Phone className="h-4 w-4 text-ink-500" aria-hidden="true" />{t('call')}
      </a>
      <a href={email ? `mailto:${email}` : undefined} aria-disabled={!email} className={cn(cls, !email && off)}>
        <Mail className="h-4 w-4 text-ink-500" aria-hidden="true" />{t('emailButton')}
      </a>
    </div>
  );
}

const ROW = 'flex w-full items-center justify-between gap-2 min-h-[48px] rounded-[14px] border border-[#E6E6EC] bg-white px-3.5 text-sm font-bold text-ink-900';
const FOOT_BTN = 'flex h-[54px] items-center justify-center gap-1.5 rounded-[15px] text-[16.5px] font-extrabold disabled:opacity-50';

export function CandidateSheet({
  candidate,
  events,
  open,
  onOpenChange,
  onStep,
  onUnstep,
  onArchive,
  onRestore,
  onCharacterize,
  characterizationState = 'empty',
  onLink,
  linkedAthleteName,
  onConfirmMatch,
  onInvite,
  onAccept,
  onOpenTrainee,
  now,
  busy,
  failed,
}: {
  candidate: (CandidateRow & CardExtras) | null;
  events: CandidateEvent[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStep?: (stage: string) => void;
  onUnstep?: (stage: string) => void;
  onArchive?: (reason: string) => void;
  onRestore?: () => void;
  /** Opens the characterization form (funnel step 3), which is the one step with answers. */
  onCharacterize?: () => void;
  /**
   * Whether those answers exist yet, because an empty form and a filled one are the difference
   * between "have the call" and "look at what he said".
   *
   * `error` is its own state and not a silently empty form: the save is a PUT of the whole
   * form, so a blank form opened over answers nobody could read would erase them on the first
   * keystroke. When the read failed, the row says so and does not open.
   */
  characterizationState?: 'loading' | 'empty' | 'filled' | 'error';
  /** Opens the sheet that joins this candidate to the athlete account they registered. */
  onLink?: () => void;
  /**
   * The name of that account, when there is one. The name and not a boolean, because "linked"
   * is not the useful fact — WHO it is linked to is, and a wrong link is the most expensive
   * mistake on this board. Seeing the name on the card is what makes it findable.
   */
  linkedAthleteName?: string | null;
  /** "זה הוא, להתאים": link the card to `candidate.clubMatch`. The name on the button is the confirm. */
  onConfirmMatch?: (athleteId: string) => void;
  /** Send the personal form link. Absent for readers who may not write to candidates. */
  onInvite?: () => void;
  /** Let them in: coach, approval, the "you're in" mail. Same audience as onInvite. */
  onAccept?: () => void;
  /** After acceptance: the trainee's own card. Absent where there is no roster to open. */
  onOpenTrainee?: (athleteId: string) => void;
  /** The reader's today (ISO), the same one the board measures waits against. */
  now?: string;
  busy?: string | null;
  /** The last change on this card was not saved. */
  failed?: boolean;
}) {
  const steps = useMemo(
    () => (candidate ? candidateTimeline(candidate, events) : []),
    [candidate, events],
  );
  const [today] = useState(() => new Date().toISOString());
  const nowISO = now ?? today;
  const placed = useMemo(
    () => (candidate ? placeCandidate(candidate, events, nowISO) : null),
    [candidate, events, nowISO],
  );

  // The reason lives in the same sheet rather than in a ConfirmSheet on top of it. Two stacked
  // drawers is the wrong shape for this anyway: a `ConfirmSheet` has one verb and no field, and
  // the field is the point — "he said no in September" is the answer to why somebody is not on
  // the board, and a confirm dialog can only collect the fact that he is gone.
  const [leaving, setLeaving] = useState(false);
  const [reason, setReason] = useState('');
  // The full history (dates, who recorded, notes, undo) folds under the dots.
  const [historyOpen, setHistoryOpen] = useState(false);

  // A fresh card must not inherit the previous one's half-typed reason, and reopening the same
  // card should start closed — `candidate.id` covers both, since the sheet stays mounted.
  const candidateId = candidate?.id ?? null;
  useEffect(() => { setLeaving(false); setReason(''); setHistoryOpen(false); }, [candidateId]);
  const t = useTranslations('candidateFunnel');

  if (!candidate || !placed) return null;

  const intake = candidate.intake ?? null;
  const age = ageFrom(intake?.birthDate, new Date(nowISO));
  const city = typeof intake?.city === 'string' ? intake.city.trim() : '';
  const who = [
    age ? t.rich('age', { age, num }) : null,
    city || null,
    // A roster name is Latin by rule, so it is isolated or its words swap in an RTL line.
    candidate.coachName ? t.rich('whoCoach', { name: candidate.coachName, num }) : null,
  ].filter(Boolean);
  const firstName = candidate.name.trim().split(/\s+/)[0] || candidate.name;
  const ownerName = placed.owner === 'manager' ? t('managerFull')
    : placed.owner === 'coach' ? (candidate.coachName || ownerLabel(t, 'coach'))
    : firstName;
  const archived = !!candidate.archivedAt;

  // The pinned foot: the decision while one is open, then the way to the trainee.
  const foot = archived
    ? onRestore && (
        <button type="button" onClick={onRestore} disabled={busy === RESTORE}
          className={cn(FOOT_BTN, 'flex-1 border border-[#E6E6EC] bg-white text-ink-700')}>
          <RotateCcw className="h-4 w-4" />
          {t('restore')}
        </button>
      )
    : leaving && onArchive ? (
        <div className="w-full">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-500">{t('leaveReason')}</span>
            <input
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder={t('leavePlaceholder')}
              className="w-full min-h-[44px] rounded-[14px] border border-[#E6E6EC] bg-white px-3 text-[16px] text-ink-900 placeholder:text-ink-400 focus:border-brand-600 focus:outline-none"
              dir="auto"
              autoFocus
            />
          </label>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => onArchive(reason.trim())} disabled={busy === ARCHIVE}
              className="flex-1 min-h-[48px] rounded-[14px] bg-accent-red text-sm font-bold text-white disabled:opacity-50">
              {busy === ARCHIVE ? t('saving') : t('archiveConfirm')}
            </button>
            <button type="button" onClick={() => { setLeaving(false); setReason(''); }}
              className="min-h-[48px] rounded-[14px] border border-[#E6E6EC] bg-white px-4 text-sm font-medium text-ink-500">
              {t('cancel')}
            </button>
          </div>
        </div>
      )
    : candidate.acceptedAt
      ? onOpenTrainee && candidate.athleteId && (
          <button type="button" onClick={() => onOpenTrainee(candidate.athleteId!)}
            className={cn(FOOT_BTN, 'flex-1 border border-[#E6E6EC] bg-white text-[#4A4B57]')}>
            {t('openTrainee')}
          </button>
        )
      : (onArchive || onAccept) && (
          <>
            {onArchive && (
              // Same door as before ("יצא מהתהליך"): it asks why, then takes them off the board.
              <button type="button" onClick={() => setLeaving(true)}
                className={cn(FOOT_BTN, onAccept ? 'w-24 shrink-0' : 'flex-1', 'border border-[#E6E6EC] bg-white text-[#B42318]')}>
                {t('reject')}
              </button>
            )}
            {onAccept && (
              <button type="button" onClick={onAccept} className={cn(FOOT_BTN, 'flex-1 bg-brand-600 text-white')}>
                <GraduationCap className="h-4 w-4" />
                {t('acceptToAcademy')}
              </button>
            )}
          </>
        );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={candidate.name}
      titleClassName="sr-only"
      bodyClassName="bg-[#F6F6F9] px-0 pb-0 pt-0"
      footer={foot ? (
        <div className="flex gap-2.5 border-t border-[#E6E6EC] bg-[#F6F6F9] px-4 pb-3 pt-3">{foot}</div>
      ) : undefined}
    >
      {/* Who, and where in the steps. */}
      <div className="border-b border-[#E6E6EC] bg-white px-4 pb-3.5">
        <div className="flex items-center justify-between gap-2">
          <button type="button" onClick={() => onOpenChange(false)}
            className="-ms-1 flex min-h-[44px] items-center gap-0.5 px-1 text-[15px] font-semibold text-brand-600">
            <ChevronRight className="h-4 w-4" aria-hidden="true" />{t('back')}
          </button>
          <span className="min-w-0 truncate text-[13px] text-ink-400">
            {candidate.acceptedAt
              ? t.rich('inAcademySince', { date: shortDate(candidate.acceptedAt), num })
              : t.rich('received', {
                  when: () => whenLabel(t, candidate.createdAt, nowISO),
                  source: sourcePhrase(t, candidate.source),
                })}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-3">
          <span className="grid h-[50px] w-[50px] shrink-0 place-items-center rounded-full bg-[#EEF0FF] text-[17px] font-black text-brand-600">
            {initialsOf(candidate.name)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[20px] font-black text-ink-900" dir="auto">{candidate.name}</p>
            {who.length > 0 && (
              <p className="truncate text-[13px] text-ink-400" dir="auto">
                {who.map((w, i) => <span key={i}>{i > 0 && ' · '}{w}</span>)}
              </p>
            )}
          </div>
        </div>
        <StageLine steps={steps} />
        {archived ? (
          // Archived is not deleted, and the reason is the answer to "why is he not on the
          // board" — so it takes the now-card's place.
          <div className="mt-3 rounded-[13px] bg-[#F6F6F9] px-3 py-2.5 text-[13px] text-ink-700" dir="auto">
            {t.rich('archivedOn', { date: shortDate(candidate.archivedAt!), num })}
            {candidate.archivedReason && ` · ${candidate.archivedReason}`}
          </div>
        ) : (
          <NowCard placed={placed} ownerName={ownerName} onStep={onStep} busy={busy} />
        )}
        {failed && <SaveFailed className="mt-2" />}
      </div>

      <div className="space-y-2.5 px-4 pb-5 pt-3">
        {/* A club member who came through the form. Most often a Strava signup, whose
            placeholder address the form could never recognise, so it opened a second account.
            The name is the confirm; "מישהו אחר…" is the search over the whole roster. */}
        {candidate.clubMatch && !archived && onLink && (
          <div className="rounded-[14px] bg-[#FFF4E5] px-3 py-2.5">
            <p className="text-[13.5px] font-bold text-[#8A4B00]" dir="auto">{t('clubMatchTitle')}</p>
            <div className="mt-2 flex items-center gap-2.5 rounded-card bg-card px-2.5 py-2">
              <span className="shrink-0 w-9 h-9 rounded-full bg-[#FC4C02] text-white text-xs font-bold flex items-center justify-center">
                {initialsOf(candidate.clubMatch.name)}
              </span>
              <span className="min-w-0 flex-1">
                <bdi dir="ltr" className="block truncate text-sm font-bold text-ink-900">{candidate.clubMatch.name}</bdi>
                <span className="block truncate text-xs text-ink-500" dir="auto">
                  {[candidate.clubMatch.hasStrava ? t('strava') : '', candidate.clubMatch.text].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className={cn(
                'shrink-0 rounded-pill px-2 py-0.5 text-xs font-bold text-white',
                candidate.clubMatch.confidence === 'exact' ? 'bg-accent-700' : 'bg-brand-600',
              )}>
                {candidate.clubMatch.confidence === 'exact' ? t('matchExact') : t('matchLikely')}
              </span>
            </div>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => onConfirmMatch?.(candidate.clubMatch!.athleteId)}
                disabled={!onConfirmMatch || busy === LINK}
                className="flex-1 min-h-[44px] rounded-card bg-brand-600 text-sm font-bold text-white disabled:opacity-50"
              >
                {busy === LINK ? t('linking') : t('confirmMatch')}
              </button>
              <button
                type="button"
                onClick={onLink}
                className="flex-1 min-h-[44px] rounded-card bg-card text-sm font-bold text-ink-500"
              >
                {t('otherPerson')}
              </button>
            </div>
          </div>
        )}

        <IntakeTags intake={intake} />
        <ContactButtons phone={candidate.phone} email={candidate.email} />
        {candidate.askedEmail && (
          <p data-testid="asked-email" className="rounded-[14px] border border-[#E6E6EC] bg-white px-3.5 py-3 text-[13.5px] text-ink-700">
            {t.rich('askedEmail', { date: shortDate(candidate.askedEmail.at), num })}{' '}
            <bdi dir="ltr" className="break-all font-bold">{candidate.askedEmail.email}</bdi>
          </p>
        )}
        {!intake && (
          <p className="rounded-[14px] border border-dashed border-[#E6E6EC] bg-white px-3.5 py-3 text-[13.5px] text-ink-400">
            {t('formNotFilled')}
          </p>
        )}
        <IntakeAnswers intake={intake} phone={candidate.phone} email={candidate.email} cityInHeader={!!city} />

        {/* Every step with its date, who recorded it and the note, plus the undo on the last
            one. Folded: the dots above say where they are; this says how they got there. */}
        <div className="overflow-hidden rounded-2xl border border-[#E6E6EC] bg-white">
          <button type="button" onClick={() => setHistoryOpen(o => !o)} aria-expanded={historyOpen}
            className="flex min-h-[48px] w-full items-center justify-between px-3.5 text-sm font-bold text-ink-900">
            {t('allSteps')}
            <ChevronDown className={cn('h-4 w-4 text-ink-400 transition-transform', historyOpen && 'rotate-180')} />
          </button>
          {historyOpen && (
            <div className="px-3.5 pb-3">
              <CandidateTimelineView
                steps={steps.map(s => (PARKED.has(s.spec.key) ? { ...s, current: false } : s))}
                onStep={archived ? undefined : onStep}
                onUnstep={archived ? undefined : onUnstep}
                busy={busy}
              />
            </div>
          )}
        </div>

        {/* The characterization form. One step has ANSWERS behind it — what he
            wants, which mornings he has, what hurts — and they are the input to the first
            training plan, so they need a door that is not a tick mark. */}
        {onCharacterize && !archived && (
          <button
            type="button"
            onClick={onCharacterize}
            disabled={characterizationState === 'loading' || characterizationState === 'error'}
            className={cn(ROW, 'disabled:opacity-60')}
          >
            <span className="flex items-center gap-2" dir="auto">
              <ClipboardList className="h-4 w-4 text-ink-500" />
              {t('characterization')}
            </span>
            <span
              className={cn(
                'text-xs font-medium',
                characterizationState === 'error' ? 'text-accent-red-ink' : 'text-ink-400',
              )}
              dir="auto"
            >
              {t(`charState.${characterizationState}`)}
            </span>
          </button>
        )}

        {/* The account this candidate registered with. The seam between the two doors the same
            human arrives through — staff open the candidate row, the person registers
            themselves — and steps 5-9 are all facts about an ATHLETE. */}
        {onLink && !archived && (
          <button type="button" onClick={onLink} className={ROW}>
            <span className="flex items-center gap-2" dir="auto">
              <Link2 className="h-4 w-4 text-ink-500" />
              {t('appAccount')}
            </span>
            <span className="min-w-0 truncate text-xs font-medium text-ink-400" dir="auto">
              {candidate.linkedFromForm
                ? t('newAccountFromForm')
                : linkedAthleteName
                // LTR, because a roster name is Latin by rule (`lib/names/latin.ts`) and a
                // Latin name in an RTL run puts its last word first.
                ? <bdi dir="ltr">{linkedAthleteName}</bdi>
                : t('notLinked')}
            </span>
          </button>
        )}

        {/* Invite is for the stage before the form (it IS the form). It stays visible after
            use, with the date, because "did we already send it" is the question. */}
        {onInvite && !archived && (
          <button type="button" onClick={onInvite} className={ROW}>
            <span className="flex items-center gap-2" dir="auto">
              <Mail className="h-4 w-4 text-ink-500" />
              {t('invite')}
            </span>
            <span className="text-xs font-medium text-ink-400" dir="auto">
              {candidate.invitedAt ? t.rich('invitedOn', { date: shortDate(candidate.invitedAt), num }) : t('notInvited')}
            </span>
          </button>
        )}
        {/* After the accept the foot opens the trainee, so the accept itself is reachable
            here: the sheet re-sends the mail and changes the coach. */}
        {onAccept && !archived && candidate.acceptedAt && (
          <button type="button" onClick={onAccept} className={ROW}>
            <span className="flex items-center gap-2" dir="auto">
              <GraduationCap className="h-4 w-4 text-ink-500" />
              {t('acceptRow')}
            </span>
            <span className="text-xs font-medium text-ink-400" dir="auto">
              {t.rich('accepted', { date: shortDate(candidate.acceptedAt), num })}
            </span>
          </button>
        )}

        <EmailHistory emails={candidate.emails ?? []} />
      </div>
    </Sheet>
  );
}

// ── Opening a row by hand ────────────────────────────────────────────────────

/**
 * A new candidate, which in practice means an Instagram DM somebody wants to stop holding in
 * their head.
 *
 * Only the name is required. On day one there is often nothing else — no email, no phone, just
 * a handle and a sentence — and a form that demands contact details before it will remember a
 * person is a form that loses the person. The email arrives with the registration form and the
 * phone with the intro call, which is exactly what the funnel's first two steps are.
 */
export function AddCandidateSheet({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Resolves `true` when the row was created; the sheet closes and clears only then. */
  onCreate: (input: { name: string; source: string; goal: string; phone: string; email: string; formFilled: boolean }) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [source, setSource] = useState<'instagram' | 'form'>('instagram');
  const [goal, setGoal] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = useTranslations('candidateFunnel');

  async function save() {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setError(null);
    // `formFilled` is DERIVED from the source and is not a checkbox of its own. "Arrived
    // through the registration form" and "the form is filled in" are one fact, and two
    // controls that have to agree will eventually disagree — at which point a form applicant
    // sits in the `ממתין לטופס הרשמה` column that nobody needs to act on.
    const ok = await onCreate({
      name: trimmed,
      source,
      goal: goal.trim(),
      phone: phone.trim(),
      email: email.trim(),
      formFilled: source === 'form',
    });
    setSaving(false);
    if (!ok) {
      setError(t('addError'));
      return;
    }
    setName(''); setGoal(''); setPhone(''); setEmail(''); setSource('instagram');
    onOpenChange(false);
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('newCandidate')}>
      <div className="space-y-3 px-4 pb-6">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-500">{t('name')}</span>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder={t('namePlaceholder')}
            className={ADD_INPUT}
            dir="auto"
          />
        </label>

        <div>
          <span className="mb-1 block text-xs font-semibold text-ink-500">{t('sourceField')}</span>
          <SegmentedControl
            value={source}
            onChange={setSource}
            options={[
              { value: 'instagram', label: t('sourceLong.instagram') },
              { value: 'form', label: t('sourceLong.form') },
            ]}
            className="bg-page"
          />
          <p className="mt-1.5 text-xs leading-relaxed text-ink-400">
            {source === 'form' ? t('addFormHint') : t('addInstagramHint')}
          </p>
        </div>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-500">{t('goal')}</span>
          <input
            value={goal}
            onChange={e => setGoal(e.target.value)}
            placeholder={t('goalPlaceholder')}
            className={ADD_INPUT}
            dir="auto"
          />
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-500">{t('phone')}</span>
            <input
              value={phone}
              onChange={e => setPhone(e.target.value)}
              type="tel"
              inputMode="tel"
              className={ADD_INPUT}
              dir="ltr"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-500">{t('email')}</span>
            <input
              value={email}
              onChange={e => setEmail(e.target.value)}
              type="email"
              inputMode="email"
              autoCapitalize="none"
              className={ADD_INPUT}
              dir="ltr"
            />
          </label>
        </div>

        {error && (
          <p className="flex items-start gap-1.5 text-xs leading-relaxed text-accent-red-ink">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        <button
          type="button"
          onClick={() => void save()}
          disabled={!name.trim() || saving}
          className={cn(
            'min-h-[44px] w-full rounded-card text-sm font-bold',
            name.trim() && !saving ? 'bg-brand-600 text-white' : 'bg-page text-ink-400',
          )}
        >
          {saving ? t('saving') : t('add')}
        </button>
      </div>
    </Sheet>
  );
}

// 16px, or iOS Safari zooms the whole page the moment a field takes focus.
const ADD_INPUT =
  'w-full min-h-[44px] rounded-card bg-page px-3 text-[16px] text-ink-900 placeholder:text-ink-400';

// ── The mounted panel ────────────────────────────────────────────────────────

export function CandidateFunnel({
  showRegistrations = true,
  onOpenTrainee,
}: {
  /** The "טפסי הרשמה" row above the stages. Off if the shell shows registrations elsewhere. */
  showRegistrations?: boolean;
  /** The accepted candidate's trainee card (the shell's roster sheet). */
  onOpenTrainee?: (athleteId: string) => void;
} = {}) {
  const [registrationsOpen, setRegistrationsOpen] = useState(false);
  const { data: regData } = useApi<{ registrations?: unknown[] }>(showRegistrations ? '/api/academy/registrations' : null);
  const [data, setData] = useState<FunnelResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  /** The open card's id as of now, for async save handlers (a closure holds the old one). */
  const openIdNow = useRef(openId);
  useEffect(() => { openIdNow.current = openId; }, [openId]);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The characterization form, and the answers behind it. `undefined` means "not fetched yet"
  // and `null` means "fetched, and nobody has characterised him" — different facts, and the
  // form must not open on an empty shell while the real answers are still in flight.
  const [characterizing, setCharacterizing] = useState(false);
  const [characterization, setCharacterization] = useState<Characterization | null | undefined>(undefined);
  const echoes = useRef(latestEcho());
  const [charError, setCharError] = useState(false);
  const [charRead, setCharRead] = useState(0);
  // The roster, for joining a candidate to the account they registered. Fetched once, on the
  // first card that asks for it: it is 25 rows of staff-only data and most visits to this board
  // never open the sheet at all, so it does not belong on the board's own load.
  const [linking, setLinking] = useState(false);
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [roster, setRoster] = useState<LinkableAthlete[] | null>(null);
  const [rosterFailed, setRosterFailed] = useState(false);
  // The last change was refused: said where it was pressed, the card or the link sheet over it.
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); setLinkProblem(null); }, [openId, linking]);
  const [inviting, setInviting] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const t = useTranslations('candidateFunnel');

  // The reader's own today, read once per load rather than per render: a `now`
  // that changes on every render would make every memo below a lie, and nobody
  // is watching this screen at the instant midnight crosses.
  const [now] = useState(() => new Date().toISOString());

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/academy/candidates', { headers: await apiHeaders() });
      if (!res.ok) {
        setError(true);
        return;
      }
      setData(await res.json());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // /dashboard/academy?tab=funnel&candidate={id} — the staff "new applicant" mail's
  // button lands on that one card, not on the board to hunt for it. Once, on the
  // first load; an archived or unknown id just leaves the board as it is.
  const [deepLinked, setDeepLinked] = useState(false);
  useEffect(() => {
    if (!data || deepLinked) return;
    setDeepLinked(true);
    const id = new URLSearchParams(window.location.search).get('candidate');
    if (id && data.candidates.some(c => c.id === id && !c.archivedAt)) setOpenId(id);
  }, [data, deepLinked]);

  const board = useMemo(
    () => (data ? buildFunnel({ candidates: data.candidates, events: data.events, now }) : null),
    [data, now],
  );

  const open = data?.candidates.find(c => c.id === openId) ?? null;

  // The answers travel with the card, not with the form: the card's row says whether the form
  // is filled, so it has to know before anybody taps it.
  useEffect(() => {
    if (!openId) { setCharacterization(undefined); setCharError(false); return; }
    let live = true;
    setCharacterization(undefined);
    setCharError(false);
    void (async () => {
      try {
        const answers = await loadCharacterization(openId);
        if (live) setCharacterization(answers);
      } catch {
        // A failed read must NOT open an empty form. The save is a PUT of the whole form — that
        // is what lets an answer be taken back — so a blank form opened over answers nobody
        // could read would erase them on the first keystroke. The row says it did not load.
        if (live) setCharError(true);
      }
    })();
    return () => { live = false; };
  }, [openId, charRead]);

  /**
   * The club roster, read once and kept.
   *
   * `GET /api/athletes` already returns exactly what the matcher needs — id, name, email,
   * `is_academy`, `created_at`, the onboarding status and whether Strava is connected — so this needs no route of its own. It returns the whole
   * roster with email addresses, which is why it is only ever read from inside this staff-only
   * screen and only when the sheet is actually opened.
   */
  const loadRoster = useCallback(async () => {
    if (roster) return;
    setRosterFailed(false); // a read that failed once is asked for again, not remembered as failed
    try {
      const res = await fetch('/api/athletes', { headers: await apiHeaders() });
      if (!res.ok) { setRosterFailed(true); return; }
      const body = await res.json();
      const rows: unknown[] = Array.isArray(body) ? body : (body?.athletes ?? []);
      setRoster(
        rows.map(row => {
          const a = row as Record<string, unknown>;
          return {
            id: String(a.id),
            name: String(a.name ?? ''),
            email: typeof a.email === 'string' ? a.email : null,
            isAcademy: Boolean(a.isAcademy ?? a.is_academy),
            onboardingStatus: typeof a.onboardingStatus === 'string' ? a.onboardingStatus
              : typeof a.onboarding_status === 'string' ? a.onboarding_status : null,
            hasStrava: Boolean(a.hasStrava),
            createdAt: typeof a.createdAt === 'string' ? a.createdAt
              : typeof a.created_at === 'string' ? a.created_at : null,
          };
        }),
      );
    } catch {
      setRosterFailed(true);
    }
  }, [roster]);

  /**
   * Which athlete each candidate already holds, so the sheet can show the unique index rather
   * than let the coach discover it as a 409. Every candidate on the board, archived included:
   * somebody who left in March still holds their account, and the index does not care that
   * they are off the board.
   */
  const takenBy = useMemo(() => {
    const out: Record<string, string> = {};
    for (const c of data?.candidates ?? []) if (c.athleteId) out[c.athleteId] = c.id;
    return out;
  }, [data]);

  const likelyMembers = useMemo(
    () => new Set((data?.candidates ?? []).filter(c => c.clubMatch).map(c => c.id)),
    [data],
  );

  /** The candidate's last event, which is what "registered around then" is measured against. */
  const lastEventAt = useMemo(() => {
    if (!open) return null;
    const mine = (data?.events ?? [])
      .filter(e => e.candidateId === open.id)
      .map(e => e.occurredAt)
      .sort();
    return mine.length > 0 ? mine[mine.length - 1] : open.createdAt;
  }, [data, open]);

  /** Every write on the card goes through here: one request in flight, then re-read. */
  async function patch(payload: Record<string, unknown>, busyKey: string) {
    if (!openId || busy) return false;
    setBusy(busyKey);
    setFailed(false);
    setLinkProblem(null);
    try {
      const res = await fetch('/api/academy/candidates', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(await apiHeaders()) },
        body: JSON.stringify({ id: openId, ...payload }),
      });
      if (res.ok) await load();
      else {
        setFailed(true);
        // `message` is written for the screen (an account removed from the club); a bare `error` is not.
        setLinkProblem(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? null);
      }
      return res.ok;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function create(input: {
    name: string; source: string; goal: string; phone: string; email: string; formFilled: boolean;
  }) {
    const res = await fetch('/api/academy/candidates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await apiHeaders()) },
      body: JSON.stringify(input),
    }).catch(() => null);
    if (!res?.ok) return false;
    await load();
    return true;
  }

  if (loading) return <LoadingBlock />;

  // Migration 110 is pasted in by hand, so the route reports the tables' absence
  // rather than erroring — and this says which step is outstanding instead of
  // showing a board that looks permanently empty.
  if (data?.tableMissing) {
    return (
      <EmptyState
        icon={UserPlus}
        title={t('tableMissing.title')}
        description={t('tableMissing.description')}
      />
    );
  }

  // A re-read that failed keeps the board that was already read, and the card open on it.
  if (!board) {
    return <LoadError title={t('errorTitle')} description={t('loadError')} onRetry={() => { setLoading(true); void load(); }} />;
  }

  return (
    <>
      {error && <PartialNote text={t('loadError')} onRetry={() => { void load(); }} />}
      <FunnelBoardView
        board={board}
        onOpen={setOpenId}
        onAdd={() => setAdding(true)}
        likelyMembers={likelyMembers}
        onOpenRegistrations={showRegistrations ? () => setRegistrationsOpen(true) : undefined}
        registrationsPending={regData?.registrations?.length ?? 0}
      />
      {showRegistrations && (
        <Sheet open={registrationsOpen} onOpenChange={setRegistrationsOpen} title={t('registrations')}>
          {registrationsOpen && <AcademyRegistrations />}
        </Sheet>
      )}
      <CandidateSheet
        candidate={open}
        events={data?.events ?? []}
        open={openId !== null}
        onOpenChange={o => { if (!o) setOpenId(null); }}
        onStep={stage => void patch({ action: 'step', stage }, stage)}
        onUnstep={stage => void patch({ action: 'unstep', stage }, stage)}
        onArchive={reason => void (async () => {
          // The card closes only on success. Leaving it open on a failed request is what keeps
          // the typed reason on the screen instead of silently discarding it.
          if (await patch({ action: 'archive', reason }, ARCHIVE)) setOpenId(null);
        })()}
        onRestore={() => void patch({ action: 'restore' }, RESTORE)}
        onCharacterize={() => setCharacterizing(true)}
        characterizationState={
          charError ? 'error'
            : characterization === undefined ? 'loading'
            : characterization === null ? 'empty'
            : 'filled'
        }
        onLink={() => { void loadRoster(); setLinkProblem(null); setLinking(true); }}
        linkedAthleteName={
          open?.athleteId ? (roster?.find(a => a.id === open.athleteId)?.name ?? null) : null
        }
        onConfirmMatch={athleteId => void patch({ action: 'link', athleteId }, LINK)}
        onInvite={data?.me?.canAdmit ? () => setInviting(true) : undefined}
        onAccept={data?.me?.canAdmit ? () => setAccepting(true) : undefined}
        onOpenTrainee={onOpenTrainee ? id => { setOpenId(null); onOpenTrainee(id); } : undefined}
        now={now}
        busy={busy}
        failed={failed && !linking}
      />
      {open && data?.me?.canAdmit && (
        <>
          <InviteSheet
            open={inviting}
            onOpenChange={setInviting}
            candidateId={open.id}
            candidateName={open.name}
            onDone={() => void load()}
          />
          <AcceptSheet
            open={accepting}
            onOpenChange={setAccepting}
            candidateId={open.id}
            candidateName={open.name}
            coaches={data.coaches ?? []}
            isManager={data.me.isManager}
            myId={data.me.athleteId}
            linked={!!open.athleteId}
            presetCoachIds={open.coachIds}
            packs={data.packs}
            packsNotRead={data.notRead?.includes('packs')}
            level={open.level}
            track={open.track}
            bandId={open.bandId}
            multiCoach={data.multiCoach}
            onDone={() => void load()}
          />
        </>
      )}
      {open && (
        <LinkAthleteSheet
          open={linking}
          onOpenChange={setLinking}
          candidate={open}
          athletes={roster ?? []}
          takenBy={takenBy}
          since={lastEventAt}
          linkedAthlete={open.athleteId ? (roster?.find(a => a.id === open.athleteId) ?? null) : null}
          // Closes only on success. A failed link that closed the sheet would look like it
          // worked, and the card's row would say `לא מחובר` with nothing to explain why.
          onLink={id => void (async () => {
            if (await patch({ action: 'link', athleteId: id }, LINK)) setLinking(false);
          })()}
          onUnlink={() => void patch({ action: 'unlink' }, LINK)}
          busy={busy === LINK}
          failed={failed && !linkProblem}
          problem={linkProblem}
          // The roster read failed, as opposed to the roster being empty: a search box over
          // nothing says "no such athlete" to every query, which is a lie.
          loadFailed={rosterFailed}
          onRetryLoad={() => { void loadRoster(); }}
        />
      )}
      {open && characterization !== undefined && (
        <CharacterizationSheet
          open={characterizing}
          onOpenChange={o => {
            setCharacterizing(o);
            // A save is on its way, or got no answer: what is here may be older than it. Read again before the form can be
            // opened again.
            if (!o && saveUnknown(open.id)) setCharRead(n => n + 1);
          }}
          candidateName={open.name}
          candidateId={open.id}
          value={characterization}
          onSave={async next => {
            const ticket = echoes.current.begin();
            const { ok, echo, answer } = await saveCharacterization(open.id, next);
            if (!ok) return false;
            // The saved row and not the sent one, so the card's `מולא` and the form's fields
            // agree with what the table actually holds — a date the column refused is null
            // here, and the coach sees that rather than a value that only exists on screen.
            // Only the newest save's echo, and only while that candidate is still the open
            // card: a slow echo never reverts newer answers or lands on somebody else's card.
            // While the answers are being read, the read waits for the saves and brings them.
            if (echo && echoes.current.isLatest(ticket) && openIdNow.current === next.candidateId) {
              setCharacterization(was => (was === undefined ? was : echo));
            }
            return answer;
          }}
          // The SAME request the card's `בוצע` button makes, so one code path moves the funnel.
          onComplete={() => void patch({ action: 'step', stage: 'characterization' }, 'characterization')}
          completed={(data?.events ?? []).some(e => e.candidateId === open.id && e.stage === 'characterization')}
          busy={busy === 'characterization'}
          today={now}
        />
      )}
      <AddCandidateSheet open={adding} onOpenChange={setAdding} onCreate={create} />
    </>
  );
}

/** Where a card came from. 'club' and 'manager' are the members tab's two doors. */
function sourceLabel(t: T, source: string | null | undefined, short = false): string {
  return t(`${short ? 'sourceShort' : 'sourceLong'}.${sourceKey(source)}`);
}
