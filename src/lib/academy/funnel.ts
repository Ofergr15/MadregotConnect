/**
 * The intake funnel: who is on the way into the academy, and what they are waiting for.
 *
 * Seven steps, four people responsible, and today the whole thing lives in one person's memory
 * and in WhatsApp history. The board this feeds has one job — "who is stuck, and with whom" —
 * and the two waits where candidates are actually lost are both invisible right now: the
 * characterization call nobody scheduled, and the test nobody ran.
 *
 * Three decisions here are the product, which is why they are in a tested module rather than
 * inside a component:
 *
 *  1. **A candidate sits in the stage they are WAITING FOR, not the one they last completed.**
 *     The board's columns are `ממתין לשיחת אפיון`, not `מילא טופס`. Same rows either
 *     way; completely different question. "Who is waiting for me" is answerable, and the
 *     answer is the next phone call. "Who filled in the form" is a report.
 *
 *  2. **The wait is measured from the last thing that happened to that person**, not from the
 *     day they arrived. Counting from `created_at` makes every old candidate look stuck and
 *     the colour stops meaning anything by week three — which is exactly how the WhatsApp
 *     history fails today.
 *
 *  3. **Joining is not leaving.** Signing up to the platform is step 3 of 7: the athlete row
 *     exists while the test, the analysis and the first plan are all still ahead. A funnel that ends at signup hides the half where people are lost.
 *
 * Pure: no clock, no database, no fetch. `today` is passed in, because a funnel that reads the
 * machine's clock cannot be tested for the one case that matters (the day somebody tips over
 * into stuck) and, at 02:00 in a +03:00 club, would disagree with the coach's own calendar.
 */

/**
 * The seven steps, in the order the academy actually performs them (Ofer, 2027-01-01).
 *
 * There were nine. The getting-to-know call and the characterization call are one conversation, so
 * they are one step, `characterization`; the standing order is not a step for now. Rows already
 * recorded under the old keys stay in the table: see `LEGACY_STAGES` and `RETIRED_STAGE_KEYS`.
 */
export type FunnelStage =
  /**
   * The registration form arrived.
   *
   * Stamped at creation for anybody who enters THROUGH the form, so they appear on the board
   * already waiting for the characterization call. The `form` column is therefore the Instagram case
   * specifically: a DM came in, somebody opened a row by hand, and the form has not come back.
   */
  | 'form'
  /**
   * The call: getting to know them and the professional characterization, in one conversation.
   * The deliberate selling point (a human, immediately) and the input to the first plan.
   */
  | 'characterization'
  /** They signed up on the training platform and connected a watch. */
  | 'signup'
  /** The 30-minute test was actually run. */
  | 'test'
  /** The test was analysed: thresholds derived, band assigned, summary written. */
  | 'analysis'
  /** The first week of training exists. */
  | 'first_plan'
  /** Added to the two WhatsApp groups — their mentor's, and the academy's. */
  | 'whatsapp';

/**
 * Who the board is waiting on. A ROLE and not a person: the academy has a manager who does
 * intake calls and a coach who does characterization and analysis, and staffing changes
 * without the funnel changing.
 *
 * `trainee` is the important one. Some of the steps are not the club's to do — the
 * candidate fills in the form, connects the watch, runs the test — and a board that
 * files those under "my tasks" tells the coach to chase himself.
 */
export type StageOwner = 'manager' | 'coach' | 'trainee';

export interface StageSpec {
  key: FunnelStage;
  /** The board column: what this candidate is waiting for. */
  waiting: string;
  /** The card's line once the step is done. */
  done: string;
  owner: StageOwner;
  /**
   * Days of silence after which this wait is stuck.
   *
   * GUESSES, every one, and they are the numbers most worth replacing with Ofer's own: a
   * threshold too low turns the board permanently red and a coach stops reading the colour,
   * which is a worse outcome than no colour at all. The shape of the guess is defensible even
   * if the values are not — the CALL is short (a candidate who filled in a form and
   * heard nothing for three days is a candidate cooling off, and the whole selling point is
   * the immediate human answer), and the two steps that need the trainee to physically do
   * something on a specific morning are long (a week to fit a 30-minute test around a life is
   * not negligence).
   */
  stuckAfterDays: number;
}

export const STAGES: readonly StageSpec[] = [
  { key: 'form', waiting: 'ממתין לטופס הרשמה', done: 'מילא טופס הרשמה', owner: 'trainee', stuckAfterDays: 4 },
  { key: 'characterization', waiting: 'ממתין לשיחת אפיון', done: 'שיחת אפיון', owner: 'manager', stuckAfterDays: 2 },
  { key: 'signup', waiting: 'ממתין להרשמה לפלטפורמה', done: 'נרשם לפלטפורמה', owner: 'trainee', stuckAfterDays: 4 },
  { key: 'test', waiting: 'ממתין לטסט 30 דקות', done: 'טסט 30 דקות', owner: 'trainee', stuckAfterDays: 7 },
  { key: 'analysis', waiting: 'ממתין לניתוח הטסט', done: 'ניתוח הטסט ושיבוץ רמה', owner: 'coach', stuckAfterDays: 2 },
  { key: 'first_plan', waiting: 'ממתין לתוכנית ראשונה', done: 'תוכנית אימונים ראשונה', owner: 'coach', stuckAfterDays: 3 },
  { key: 'whatsapp', waiting: 'ממתין לצירוף לקבוצות', done: 'צורף לקבוצות WhatsApp', owner: 'manager', stuckAfterDays: 2 },
] as const;

const SPEC = new Map<string, StageSpec>(STAGES.map(s => [s.key, s]));

/** An old key that says a step of today was done. Read, never written by this build. */
export const LEGACY_STAGES: Readonly<Record<string, FunnelStage>> = { intro_call: 'characterization' };

/** Old keys an app already installed still sends. Recorded as sent, so its own list stays right. */
export const RETIRED_STAGE_KEYS: readonly string[] = ['intro_call', 'standing_order'];

/** Every key that says this step was done: its own, then the old ones. Undoing a step takes them all. */
export const keysOfStage = (stage: string): string[] =>
  [stage, ...Object.keys(LEGACY_STAGES).filter(k => LEGACY_STAGES[k] === stage)];

/**
 * One event per step: the earliest under the step's own key, and an old key's only when there is no
 * such event. With both calls on record the step is dated by the later, professional one, because
 * that is when the wait for the next step began; the note of the first call is kept beside it.
 */
function eventByStage(events: CandidateEvent[], candidateId: string): Map<FunnelStage, CandidateEvent> {
  const first = new Map<string, CandidateEvent>();
  for (const event of events) {
    if (event.candidateId !== candidateId) continue;
    const seen = first.get(event.stage);
    if (!seen || event.occurredAt < seen.occurredAt) first.set(event.stage, event);
  }
  const out = new Map<FunnelStage, CandidateEvent>();
  for (const { key } of STAGES) {
    const found = keysOfStage(key).map(k => first.get(k)).filter((e): e is CandidateEvent => !!e);
    if (!found.length) continue;
    const notes = [...new Set([...found].reverse().map(e => e.note?.trim()).filter(Boolean))];
    out.set(key, { ...found[0], stage: key, note: notes.length ? notes.join(' · ') : null });
  }
  return out;
}

/** A row of `academy_candidates`, as far as this cares. */
export interface CandidateRow {
  id: string;
  name: string;
  goal?: string | null;
  source?: string | null;
  /** Set at signup — step 3 — so this says nothing about being finished. */
  athleteId?: string | null;
  archivedAt?: string | null;
  archivedReason?: string | null;
  /** ISO. The clock starts here for the first stage. */
  createdAt: string;
  /** The form link went out (migration 126). With no `acceptedAt`, an existing trainee is still on the way in. */
  invitedAt?: string | null;
  acceptedAt?: string | null;
}

/** A row of `academy_candidate_events`. */
export interface CandidateEvent {
  candidateId: string;
  /** A `FunnelStage`, or something a future migration wrote — see `buildFunnel`. */
  stage: string;
  occurredAt: string;
  recordedBy?: string | null;
  note?: string | null;
}

export type CandidateStatus =
  /** Still on the way in. */
  | 'live'
  /** All the steps recorded: a trainee, not a candidate. Off the board. */
  | 'joined'
  /** Left without joining. Off the board, and NOT deleted. */
  | 'archived';

export interface FunnelCandidate {
  id: string;
  name: string;
  goal: string | null;
  source: string | null;
  status: CandidateStatus;
  /** The stage they are waiting for; `null` only when every stage is done. */
  waitingFor: FunnelStage | null;
  owner: StageOwner | null;
  /** ISO of the last thing that happened to them — the moment this wait began. */
  waitingSince: string;
  /** Whole days of silence, floored. Today is 0. */
  daysWaiting: number;
  /** Past this stage's threshold. Drives the one red thing on the board. */
  stuck: boolean;
  /** Completed stages, in funnel order. */
  done: FunnelStage[];
  archivedAt: string | null;
  archivedReason: string | null;
}

export interface FunnelColumn {
  spec: StageSpec;
  /** Stuck first, then longest wait first — the order to work through them. */
  candidates: FunnelCandidate[];
}

export interface FunnelBoard {
  columns: FunnelColumn[];
  /** Everybody on the board. */
  live: number;
  /** How many of those are past their stage's threshold. The header's second number. */
  stuck: number;
  joined: number;
  archived: number;
  /**
   * The ones who left, most recently first.
   *
   * The rows themselves and not just the count, because archiving is reversible — somebody who
   * said no in March and came back in September keeps every step they already did — and a
   * count alone leaves no way back. They are off the columns, so nothing about this puts them
   * in front of the coach's work.
   */
  archivedCandidates: FunnelCandidate[];
}

/**
 * Whole days between two ISO instants, floored, never negative.
 *
 * Floored rather than rounded because "stuck after 2 days" has to mean two full days have
 * passed. Clamped at zero because an `occurred_at` in the future is a typo in a date field —
 * a call logged as next Tuesday — and a negative wait would sort that row to the top of the
 * board as the most urgent thing in the academy.
 */
function daysBetween(fromISO: string, toISO: string): number {
  const from = Date.parse(fromISO);
  const to = Date.parse(toISO);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.floor((to - from) / 86_400_000));
}

/**
 * Stages drawn on the line but not worked on right now (Ofer, 2026-10-16): adding to the
 * WhatsApp groups. A candidate is never
 * "waiting for" a parked stage and never stuck on one, so somebody who finished everything
 * else reads as joined instead of sitting in a column nobody is working.
 */
/**
 * A card for somebody who was ALREADY training in the academy before the app (the migration
 * path; Ofer's own card, set by hand on 2026-10-17). They never went through the funnel, so
 * whatever stages are on record — usually just "form" — they have joined. Not `accepted_at`:
 * a regular applicant is accepted at signup, step 3 of seven, and the board still follows them
 * through the test and the first plan.
 */
export const EXISTING_SOURCE = 'existing';

export const PARKED_STAGES: ReadonlySet<string> = new Set(['whatsapp']);

/**
 * An existing trainee on the way into the app (academy-onboarding/existing-trainee-flow.html):
 * their details form went out and the manager has not approved yet. On the board until then —
 * without the characterization call, which they had long ago.
 */
export function isExistingOnTheWay(c: Pick<CandidateRow, 'source' | 'invitedAt' | 'acceptedAt'>): boolean {
  return c.source === EXISTING_SOURCE && !!c.invitedAt && !c.acceptedAt;
}
const EXISTING_SKIPS: ReadonlySet<string> = new Set(['characterization']);

/**
 * One candidate's position in the funnel.
 *
 * `waitingFor` is the first stage with no event, which is what makes an out-of-order history
 * readable: a test recorded before the characterization call leaves them waiting for the call,
 * because that is the step that is genuinely missing. `waitingSince` is the LATEST event of any
 * kind rather than the previous stage's, for the same reason — the wait began the last time
 * anything at all happened to this person.
 */
export function placeCandidate(
  candidate: CandidateRow,
  events: CandidateEvent[],
  nowISO: string,
): FunnelCandidate {
  const byStage = eventByStage(events, candidate.id);
  const completedAt = new Map<string, string>([...byStage].map(([stage, event]) => [stage, event.occurredAt]));

  const done = STAGES.filter(s => completedAt.has(s.key)).map(s => s.key);
  const onTheWay = isExistingOnTheWay(candidate);
  const next = STAGES.find(s => !completedAt.has(s.key) && !PARKED_STAGES.has(s.key) && !(onTheWay && EXISTING_SKIPS.has(s.key))) ?? null;

  const last = [...completedAt.values()].sort().pop();
  const waitingSince = last ?? candidate.createdAt;
  const daysWaiting = daysBetween(waitingSince, nowISO);

  const status: CandidateStatus = candidate.archivedAt
    ? 'archived'
    : next === null || (candidate.source === EXISTING_SOURCE && !onTheWay)
      ? 'joined'
      : 'live';

  return {
    id: candidate.id,
    name: candidate.name,
    goal: candidate.goal ?? null,
    source: candidate.source ?? null,
    status,
    waitingFor: next?.key ?? null,
    owner: next?.owner ?? null,
    waitingSince,
    daysWaiting,
    // Only a live candidate can be stuck. An archived one is not waiting for anything, and
    // colouring them red would put the people who said no at the top of the board forever.
    stuck: status === 'live' && next !== null && daysWaiting >= next.stuckAfterDays,
    done,
    archivedAt: candidate.archivedAt ?? null,
    archivedReason: candidate.archivedReason ?? null,
  };
}

/**
 * The whole board.
 *
 * Columns come back for every stage, empty ones included, because an empty `ממתין לטסט` is
 * information — it is the shape of the funnel — and a board whose columns appear and disappear
 * as people move cannot be read at a glance twice.
 *
 * An event whose `stage` is not one of these is IGNORED rather than trusted. The table has
 * no CHECK constraint on purpose (the stage list is product and lives here), so an unknown key
 * is either a future stage this build does not know about or a typo, and treating it as
 * progress would mark a step complete that nobody performed.
 */
export function buildFunnel({
  candidates,
  events,
  now,
}: {
  candidates: CandidateRow[];
  events: CandidateEvent[];
  /** ISO instant to measure waits against. */
  now: string;
}): FunnelBoard {
  const placed = candidates.map(c => placeCandidate(c, events, now));
  const live = placed.filter(c => c.status === 'live');

  const columns = STAGES.map(spec => ({
    spec,
    candidates: live
      .filter(c => c.waitingFor === spec.key)
      // Stuck above not-stuck, then the longest wait: the order to make the calls in.
      .sort((a, b) =>
        Number(b.stuck) - Number(a.stuck) ||
        b.daysWaiting - a.daysWaiting ||
        a.name.localeCompare(b.name)),
  }));

  const archivedCandidates = placed
    .filter(c => c.status === 'archived')
    // Most recently gone first: the one worth a second look is the one who just said no, and
    // a row with no `archived_at` (archived by hand in SQL) sorts last rather than first.
    .sort((a, b) => String(b.archivedAt ?? '').localeCompare(String(a.archivedAt ?? '')));

  return {
    columns,
    live: live.length,
    stuck: live.filter(c => c.stuck).length,
    joined: placed.filter(c => c.status === 'joined').length,
    archived: archivedCandidates.length,
    archivedCandidates,
  };
}

export interface TimelineStep {
  spec: StageSpec;
  /** ISO when it completed, or `null` while it has not. */
  at: string | null;
  recordedBy: string | null;
  note: string | null;
  /** The step the candidate is waiting for right now — exactly one, or none when finished. */
  current: boolean;
}

/**
 * One candidate's card: all the steps, in order, done or not.
 *
 * Every stage appears whether or not it happened, because the card's promise is that no step
 * disappears — the reason it can also serve as the trainee's history after they join. A card
 * that listed only completed steps would answer "what happened" and not "what is left", and
 * the second question is the one somebody opens this for.
 */
export function candidateTimeline(
  candidate: CandidateRow,
  events: CandidateEvent[],
): TimelineStep[] {
  const byStage = eventByStage(events, candidate.id);

  const next = STAGES.find(s => !byStage.has(s.key))?.key ?? null;
  const open = candidate.archivedAt ? null : next;

  return STAGES.map(spec => {
    const event = byStage.get(spec.key);
    return {
      spec,
      at: event?.occurredAt ?? null,
      recordedBy: event?.recordedBy ?? null,
      note: event?.note ?? null,
      current: spec.key === open,
    };
  });
}
