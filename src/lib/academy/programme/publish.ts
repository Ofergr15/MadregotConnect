/**
 * One publish of the whole programme (drawing 156): every trainee's week is saved first, then the watches, then the messages.
 *
 * WHAT MAKES A SECOND PRESS SAFE. Before anything is written, the row says who is about to get which week (`version`), and that somebody is
 * publishing (`claimedAt`): a second press meanwhile is refused. Whoever has it is never written again. A save whose answer was lost is known by
 * its version (people.ts settled). A watch is asked what it has before it is sent to (weekAlreadyThere). The messages are written down as
 * going out BEFORE they go: stopped in between, nobody knows, and they are not sent again. If that note can't be written they don't go.
 *
 * A week of their own is never written over: it is looked for before, and once more in the write itself (`firstBy`), also when it has the very
 * same days: two people may publish one file at one moment, and only the one whose week it is tells the trainee.
 *
 * `levels`: these alone. Nobody on another level is written, sent to or told, and nothing that failed there is tried again.
 *
 * Whoever is away gets nothing at all: no week, and for one who had it before they were away, no watch and no message.
 */
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { ParsedWorkout } from '@/lib/ai/types';
import { errorCode } from '@/lib/errors/swallowed';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import { lockView } from '@/lib/plan-builder/lock';
import { partsFreed, readLock } from '@/lib/plan-builder/server';
import { weekVersionOf } from '@/lib/plan-builder/week-version';
import { israelToday } from '@/lib/utils';
import { askForMany, type Handed } from '@/lib/watch/group-message';
import { loadSeniorSeed, loadTraineeWeeks } from '../book-server';
import { daysFrom, loadTestBasis, weekAlreadyThere, writeWeek } from '../coach-tools-server';
import { hasWorkoutOn } from '../day-send';
import { academyWeekAsk, planSavedMessage } from '../loop-notify';
import { alertAcademyWatchFailed } from '../watch-failed-alert';
import { saveDraftDoc, type Db, type DraftRow, type PersonGave, type ProgrammeDoc } from './draft';
import { settled, type Person, type Scope } from './people';
import { planOf, readiness } from './state';

/** No step is begun after this long: the app waits 60 s. */
const STOP_AFTER_MS = 40_000;
const AT_ONCE = 4;

async function eachOf<T>(list: T[], job: (x: T) => Promise<void>): Promise<void> {
  const queue = [...list];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let x = queue.shift(); x !== undefined; x = queue.shift()) await job(x); }));
}

/**
 * The level's plan as this trainee's week. In the week that is running, the days before today stay what they had: the club's for whoever
 * follows it, nothing for the others (as a copied week, api/academy/copy-week). null = none of its days is left. Throws when not read.
 */
async function weekFor(db: Db, p: Person, week: string, plan: ParsedWorkout[], today: string): Promise<{ workouts: ParsedWorkout[]; passed: ParsedWorkout[] } | null> {
  const open = new Set(daysFrom(week, today));
  const ahead = plan.filter((w) => open.has(w.dayOfWeek));
  if (!ahead.length) return null;
  let passed: ParsedWorkout[] = [];
  if (open.size < 7 && !(await noClubWeekIds(db, [p.id])).has(p.id)) {
    const basis = await loadTestBasis(db, [p.id], { orThrow: true });
    passed = (await loadSeniorSeed(db, p.id, week, basis[p.id]?.thresholdSec ?? null, { orThrow: true, clearPacks: true })).filter((w) => !open.has(w.dayOfWeek));
  }
  const free = (await partsFreed(db, week, { workouts: ahead }, p.id))?.workouts ?? ahead;
  return { workouts: normalizeParsedWorkouts({ workouts: [...passed, ...free].sort((a, b) => a.dayOfWeek - b.dayOfWeek) }).workouts, passed };
}

/** Writes and sends. Throws only before anything was written (RevChanged, a read that failed). The answer is in the row it returns, and `recorded: false` = the row could not be written at the end. */
export async function publishProgramme(db: Db, caller: VerifiedCaller, week: string, row: DraftRow, scope: Scope, opts: { send: boolean; notify: boolean; levels?: number[]; /** Another draft's own question to the owner (./group-week.ts). */ askKey?: string }): Promise<{ row: DraftRow; recorded: boolean }> {
  const startedAt = Date.now(), late = () => Date.now() - startedAt >= STOP_AFTER_MS;
  const today = israelToday(), me = caller.athleteId!;
  let doc: ProgrammeDoc = settled(row, scope);
  const people: Record<string, PersonGave> = Object.fromEntries(Object.entries(doc.publication?.people ?? {}).map(([id, g]) =>
    // A publish that was cut while its messages went out.
    [id, g.message === 'sending' ? { ...g, message: 'unknown' as const } : { ...g }]));
  const { left } = readiness(doc, scope, opts.levels);
  const byId = new Map(scope.people.map((p) => [p.id, p]));

  // What each is about to get, before anybody gets anything.
  const weeks = new Map<string, NonNullable<Awaited<ReturnType<typeof weekFor>>>>();
  await eachOf(left, async (p) => {
    const g: PersonGave = people[p.id] = { level: p.level!, reason: 'no_time' };
    if (late()) return;
    try {
      const mine = await weekFor(db, p, week, planOf(doc.levels[p.level!]), today);
      if (!mine) { g.reason = 'no_days_left'; return; }
      weeks.set(p.id, mine);
      g.version = weekVersionOf(mine.workouts);
    } catch (e) { g.reason = 'not_read'; console.error('[academy/programme] a week was not built:', errorCode(e)); }
  });

  let recorded = true;
  const note = async (claimedAt: string | null, must = false) => {
    doc = { ...doc, publication: { claimedAt, people: structuredClone(people) } };
    try { row = await saveDraftDoc(db, row, doc); recorded = true; } catch (e) {
      if (must) throw e;
      recorded = false;
      console.error('[academy/programme] a publish is not written down:', errorCode(e));
    }
    return recorded;
  };
  const claim = new Date().toISOString();
  await note(claim, true);

  // 1. the weeks
  await eachOf(left.filter((p) => weeks.has(p.id)), async (p) => {
    const g = people[p.id], mine = weeks.get(p.id)!;
    if (late()) return;
    try {
      if (lockView(await readLock(db, week, p.id), me).state === 'other') { g.reason = 'being_edited'; return; }
    } catch (e) { g.reason = 'not_read'; console.error('[academy/programme] who edits a week was not read:', errorCode(e)); return; }
    try {
      const res = await writeWeek(db, { athleteId: p.id, weekStart: week, workouts: mine.workouts, from: mine.passed, pushDays: [], enteredBy: me, takenBackIsEmpty: { hadWeek: false }, firstBy: row.id }, { ifChanged: 'stopAny' });
      if (res.status === 'failed') { g.reason = res.changed ? 'week_changed' : 'save_failed'; return; }
      g.saved = true;
      delete g.reason;
    } catch (e) { g.reason = 'save_failed'; console.error('[academy/programme] a week was not saved:', errorCode(e)); }
  });
  await note(claim);

  // 2. the watches
  const mine = Object.entries(people).filter(([id, g]) => g.saved && (!opts.levels || opts.levels.includes(g.level)) && byId.has(id) && !byId.get(id)!.away);
  const handed = new Map<string, Handed>();
  let failed = 0, sent = 0;
  await eachOf(mine, async ([id, g]) => {
    if (g.watch && g.watch !== 'not_yet' && g.watch !== 'failed') return;
    if (!opts.send) { g.watch ??= 'not_asked'; return; }
    if (!byId.get(id)!.hasGarmin) { g.watch = 'no_watch'; return; }
    if (late()) { g.watch ??= 'not_yet'; return; }
    try {
      const now = (await loadTraineeWeeks(db, [id], week, { orThrow: true, skipTakenBack: true }))[id];
      // A coach changed it, or took it back, since: it is that coach's to send.
      if (!now?.planId || weekVersionOf(now.workouts) !== g.version) { g.watch = 'not_asked'; return; }
      const pushDays = daysFrom(week, today).filter((d) => hasWorkoutOn(now.workouts, d));
      if (!pushDays.length) { g.watch = 'not_asked'; return; }
      const w = { athleteId: id, weekStart: week, workouts: now.workouts, pushDays };
      if ((await weekAlreadyThere(db, w)) === 'sent') { g.watch = 'sent'; return; }
      const res = await writeWeek(db, { ...w, from: now.workouts, enteredBy: null }, {
        cleanDayOnce: true, ifChanged: 'stopAny', onWatchFailed: () => {},
        hand: (message, updated) => { handed.set(id, { message, updated, weeks: [week] }); },
      });
      if (res.status === 'sent') { g.watch = 'sent'; sent += 1; }
      else if (res.status === 'saved') g.watch = 'no_watch';
      else if (res.stage === 'save') g.watch = 'not_asked';
      else { g.watch = 'failed'; failed += 1; }
    } catch (e) { g.watch = 'failed'; failed += 1; console.error('[academy/programme] a watch was not sent to:', errorCode(e)); }
  });

  // 3. the messages. All of them are one question while the owner approves group messages.
  const toTell = mine.filter(([, g]) => g.message === undefined || g.message === 'not_yet');
  if (!opts.notify) for (const [, g] of toTell) g.message = 'not_asked';
  else if (toTell.length) {
    for (const [, g] of toTell) g.message = 'sending';
    if (await note(claim)) {
      const list = toTell.map(([id, g]): Handed => handed.get(id) ?? {
        message: planSavedMessage({ athleteId: id, actorId: me, date: null, weeks: [week], failedWatch: g.watch === 'failed',
          days: planOf(doc.levels[g.level]).filter((w) => daysFrom(week, today).includes(w.dayOfWeek)).length }),
        updated: false, weeks: [week],
      });
      const { waits, lost } = await askForMany(db, list, { packKey: opts.askKey ?? `academy-programme:${week}:${me}${opts.levels ? `:${opts.levels.join(',')}` : ''}`, askAs: academyWeekAsk([week]), own: { today } });
      for (const [id, g] of toTell) g.message = waits.has(id) ? 'waits' : lost.has(id) ? 'lost' : 'sent';
    } else for (const [, g] of toTell) g.message = 'not_yet';
  }
  await note(null);
  if (!recorded) await note(null);
  if (failed) await alertAcademyWatchFailed({ about: week, failed, total: failed + sent }).catch((e) => console.error('[academy/programme] staff were not told of a watch:', errorCode(e)));
  return { row: { ...row, result: doc }, recorded };
}
