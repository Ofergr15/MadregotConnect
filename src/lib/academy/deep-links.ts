// Where an academy notification lands when it is tapped.
//
// One builder for every sender (the thread's messages, the mentor's weekly review,
// the test reminders) and for the inbox, which rewrites the rows already sent, so
// the screen that reads these parameters and the code that writes them cannot
// drift. The scheme — read by dashboard/academy/page.tsx:
//
//   ?thread=mine                      the trainee's own conversation, opened in its sheet
//   ?tab=threads&thread=<traineeId>   staff: the threads tab with that trainee's open
//   ?test=mine                        the trainee's test / invitation card, raised — under the
//                                     trainee experience v2, the progress tab's 7ג instead
//   ?test=entry                       the "לבקש מכולם" request's entry card — under v2, the
//                                     home's (/dashboard?test=entry) instead
//   ?tab=tests[&athlete=<traineeId>]  staff: the tests tab; `athlete` = whose test a push is about (the page
//                                     and older apps ignore it)
//   ?open=<YYYY-MM-DD>                the trainee's board with that day's workout open
//   ?view=month                       the trainee's board on the month
//
// Every one of these used to be the bare `/dashboard/academy`, so a push saying
// "Dana answered you" opened a screen with the answer three scrolls away.

export const ACADEMY_PATH = '/dashboard/academy';

/** The conversation a thread notification is about, from the RECIPIENT's side. */
/**
 * The coach's "טופס התאמה" for one trainee, open. It lives on the trainee's page
 * (week?athleteId=, TraineeHeader → TraineeSetupBanner), NOT in the conversation, so a
 * thread link with &setup=1 opened the chat and the form never appeared (QA 11-18).
 */
export function academySetupUrl(traineeId: string): string {
  return `${academyTraineeUrl(traineeId)}&setup=1`;
}

/** One trainee's page, for their coaches and the managers. It asks by itself who may see it. */
export function academyTraineeUrl(traineeId: string): string {
  return `/dashboard/academy/week?athleteId=${encodeURIComponent(traineeId)}`;
}

export function academyThreadUrl(opts: { recipientIsStaff: boolean; traineeId: string | null | undefined }): string {
  if (!opts.recipientIsStaff) return `${ACADEMY_PATH}?thread=mine`;
  return opts.traineeId
    ? `${ACADEMY_PATH}?tab=threads&thread=${encodeURIComponent(opts.traineeId)}`
    : `${ACADEMY_PATH}?tab=threads`;
}

/** A test reminder / invitation, from the recipient's side. */
export function academyTestUrl(opts: { recipientIsStaff: boolean; traineeId?: string | null }): string {
  if (!opts.recipientIsStaff) return `${ACADEMY_PATH}?test=mine`;
  return `${ACADEMY_PATH}?tab=tests${opts.traineeId ? `&athlete=${encodeURIComponent(opts.traineeId)}` : ''}`;
}

const THREAD_KINDS = new Set(['academy_message', 'academy_feedback']);
const TEST_KINDS = new Set(['academy_test_before', 'academy_test_after']);

/**
 * A notification already stored with the old bare url, rewritten on read.
 *
 * Only an EXACT `/dashboard/academy` is touched: anything more specific was
 * written on purpose and is left alone. For a thread row seen by staff the actor
 * is the best guess at whose thread it was — on a message the trainee wrote, it
 * is the trainee; when the actor is unknown the threads tab still beats the home.
 */
export function upgradeLegacyAcademyUrl(
  kind: string,
  url: string,
  ctx: { viewerIsStaff: boolean; actorAthleteId?: string | null },
): string {
  if (url !== ACADEMY_PATH) return url;
  if (THREAD_KINDS.has(kind)) {
    return academyThreadUrl({ recipientIsStaff: ctx.viewerIsStaff, traineeId: ctx.actorAthleteId ?? null });
  }
  if (TEST_KINDS.has(kind)) return academyTestUrl({ recipientIsStaff: ctx.viewerIsStaff });
  return url;
}

/** What the academy page should do with its query string. Pure, so the page's reading is tested. */
export interface AcademyDeepLink {
  tab: string | null;
  /** `mine` for the trainee's own thread, a trainee id for staff, null for none. */
  thread: string | null;
  /** The trainee asked to see their test card. */
  test: boolean;
  /**
   * `test=entry`: the "לבקש מכולם" request (academy-existing-trainees) — the "חסר לנו הטסט
   * האחרון שלך" card near the top, not the tests card at the bottom that `test=mine` scrolls to.
   */
  entry: boolean;
  /** The trainee's board: a day whose workout opens on arrival (YYYY-MM-DD), else null. */
  open: string | null;
  /** The trainee's board: which of its two views. */
  view: BoardView;
}

export type BoardView = 'week' | 'month';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function readAcademyDeepLink(params: { get(name: string): string | null }): AcademyDeepLink {
  const thread = (params.get('thread') || '').trim();
  return {
    tab: params.get('tab'),
    thread: thread ? thread : null,
    test: params.get('test') === 'mine',
    entry: params.get('test') === 'entry',
    open: DATE.test(params.get('open') || '') ? params.get('open') : null,
    view: params.get('view') === 'month' ? 'month' : 'week',
  };
}

/**
 * The trainee's board (trainee-experience-v2 screens 2/3): the week, or the month, and
 * optionally one day's workout opened over it — the link a morning reminder or a coach's
 * "look at Tuesday" lands on.
 */
export function academyBoardUrl(opts: { open?: string | null; view?: BoardView } = {}): string {
  const q = new URLSearchParams();
  if (opts.view === 'month') q.set('view', 'month');
  if (opts.open && DATE.test(opts.open)) q.set('open', opts.open);
  const s = q.toString();
  return s ? `${ACADEMY_PATH}?${s}` : ACADEMY_PATH;
}

/** The trainee's progress tab (trainee-experience-v2, screen 7; `body` = 8, `tests` = 7ג). */
export const TRAINEE_PROGRESS_PATH = `${ACADEMY_PATH}/progress`;

export function traineeProgressUrl(view?: 'body' | 'tests'): string {
  return view ? `${TRAINEE_PROGRESS_PATH}?view=${view}` : TRAINEE_PROGRESS_PATH;
}

/** The v2 trainee home with its "חסר לנו הטסט האחרון שלך" card raised (TraineeToday reads it). */
export const TRAINEE_ENTRY_URL = '/dashboard?test=entry';

/**
 * Where `?test=mine` / `?test=entry` go under the trainee experience v2: the tests moved
 * off the board to 7ג (`progress?view=tests`), and the entry card lives on the v2 home
 * (TraineeToday) — the board has none — so a test reminder or a "לבקש מכולם" request
 * tapped on the phone lands where its card is. Null when the page should handle the link
 * itself — staff, or v2 off (the old home raises its own cards).
 */
export function traineeTestRedirect(link: Pick<AcademyDeepLink, 'test' | 'entry'>, opts: { traineeV2: boolean; isStaff: boolean }): string | null {
  if (!opts.traineeV2 || opts.isStaff) return null;
  // `test=mine` rides along so 7ג scrolls the next test / the tests card into view.
  if (link.test) return `${traineeProgressUrl('tests')}&test=mine`;
  // The flag can be on for one trainee while TRAINEE_V2_FOR_ALL is off, so the request's
  // link is the classic one and this is where such a trainee gets moved to the home.
  if (link.entry) return TRAINEE_ENTRY_URL;
  return null;
}

/** Where the "לבקש מכולם" request lands: the v2 home (the card is near its top), else the academy tab's card. */
export function testEntryUrl(opts: { traineeV2: boolean }): string {
  return opts.traineeV2 ? TRAINEE_ENTRY_URL : `${ACADEMY_PATH}?test=entry`;
}
