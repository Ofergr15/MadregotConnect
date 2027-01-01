import { NextResponse } from 'next/server';
import { RevChanged, anySaved, isPublishing, saveDraftDoc, type DraftRow } from '@/lib/academy/programme/draft';
import { isWeek, notRead, refuse } from '@/lib/academy/programme/route-gate';
import { NOW_SEND_BUDGET_SEC } from '@/lib/plan-builder/constants';
import { DraftChanged } from '@/lib/plan-builder/draft-version';
import { PacksDiffer } from '@/lib/plan-builder/from-packs';
import { groupState, groupTargets, publishAcademyGroup, readGroupDraft, readTo, startGroupDraft, withWorkouts, type To } from '@/lib/plan-builder/group-week';
import { publishPackWeek } from '@/lib/plan-builder/pack-week-publish';
import { gate, type Gate } from '@/lib/plan-builder/group-week-gate';
import { stripAnnotations } from '@/lib/plan-builder/provenance';
import { badDayBody } from '@/lib/plans/bad-day';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MOST_WORKOUTS = 40;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
/**
 * One week for one pack, one level of the academy or one coach's trainees (switch `group_weeks`, off).
 * The contract, with every answer and code: docs/contracts/group-weeks.md. Only POST and DELETE of a pack reach anybody.
 *
 *   GET    ?week=                                       whom the caller may write one for
 *   GET    ?week=&to=pack:1|level:2|coach:<id>          the draft, or what a pack has now, and who gets it
 *   PUT    { week, to, rev, workouts }                  saves the draft (`rev` null = there was none)
 *   POST   { week, to, rev, send, notify, message? }    publishes it
 *   DELETE ?week=&to=&rev=                              throws the draft away
 *   DELETE ?week=&to=pack:1&own=1&send=1&notify=1       the pack goes back to the club's week
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams, week = q.get('week'), raw = q.get('to'), to = readTo(raw);
  const g = await gate(req, to);
  if (g.denied) return g.denied;
  if (!isWeek(week)) return refuse(400, 'bad_week');
  try {
    if (raw === null) return json(await groupTargets(g.db, g.caller, week));
    if (!to) return refuse(400, 'bad_to');
    return await show(g, week, to, await readGroupDraft(g.db, g.me, week, to));
  } catch (e) { return notRead(e); }
}

async function show(g: Extract<Gate, { denied: null }>, week: string, to: To, row: DraftRow | null, more: object = {}, status = 200): Promise<Response> {
  const state = await groupState(g.db, g.caller, week, to, row);
  return state ? json({ ...state, ...more }, status) : refuse(403, 'not_yours');
}
const changed = async (g: Extract<Gate, { denied: null }>, week: string, to: To) => {
  const state = await groupState(g.db, g.caller, week, to, await readGroupDraft(g.db, g.me, week, to));
  return state ? refuse(409, 'rev_changed', { state }) : refuse(403, 'not_yours');
};

export async function PUT(req: Request) {
  const body = await req.json().catch(() => null) as { week?: unknown; to?: unknown; rev?: unknown; workouts?: unknown } | null;
  const to = readTo(body?.to);
  const g = await gate(req, to);
  if (g.denied) return g.denied;
  if (!isWeek(body?.week)) return refuse(400, 'bad_week');
  if (!to) return refuse(400, 'bad_to');
  const { week, rev, workouts } = body as { week: string; rev: unknown; workouts: unknown };
  if (!(rev === null || typeof rev === 'number') || !Array.isArray(workouts) || workouts.length > MOST_WORKOUTS) return refuse(400, 'bad_body');
  const bad = badDayBody(workouts, 'publish');
  if (bad) return json(bad, 400);
  try {
    // Before anything is written: the group has to be the caller's.
    if (!(await groupState(g.db, g.caller, week, to, null))) return refuse(403, 'not_yours');
    const clean = normalizeParsedWorkouts(stripAnnotations({ workouts })).workouts;
    const row = await readGroupDraft(g.db, g.me, week, to);
    if (row && isPublishing(row.result)) return refuse(409, 'publishing');
    if ((row ? Number(row.result.rev) : null) !== rev) return await changed(g, week, to);
    if (row && anySaved(row.result)) return refuse(409, 'already_published');
    return await show(g, week, to, row ? await saveDraftDoc(g.db, row, withWorkouts(row.result, clean)) : await startGroupDraft(g.db, g.me, week, to, clean));
  } catch (e) { return e instanceof RevChanged ? changed(g, week, to).catch(notRead) : notRead(e); }
}

export async function POST(req: Request) {
  const until = Date.now() + NOW_SEND_BUDGET_SEC * 1000;
  const body = await req.json().catch(() => null) as { week?: unknown; to?: unknown; rev?: unknown; send?: unknown; notify?: unknown; message?: unknown } | null;
  const to = readTo(body?.to);
  const g = await gate(req, to);
  if (g.denied) return g.denied;
  if (!isWeek(body?.week)) return refuse(400, 'bad_week');
  if (!to) return refuse(400, 'bad_to');
  const week = body!.week as string, { rev, send, notify, message } = body!;
  // Refused rather than guessed: the one sends to watches, the other writes to people.
  if (typeof rev !== 'number' || typeof send !== 'boolean' || typeof notify !== 'boolean' || (message != null && typeof message !== 'string')) return refuse(400, 'bad_body');
  try {
    const row = await readGroupDraft(g.db, g.me, week, to);
    if (!row) return refuse(404, 'no_draft');
    if (isPublishing(row.result)) return refuse(409, 'publishing');
    if (String(rev) !== row.result.rev) return await changed(g, week, to);
    if (to.kind === 'pack') {
      const out = await publishPackWeek(g.db, week, to.pack, row.result.levels[1]?.base ?? [], g.me, { send, notify, message: message?.trim() || null }, until);
      if ('stop' in out) return refuse(409, out.stop);
      // It is out: the draft has done its work. Left open it is only the same week again.
      const kept = await saveDraftDoc(g.db, row, row.result, 'cancelled').then(() => null, () => row);
      return await show(g, week, to, kept, { published: out.done });
    }
    const state = await groupState(g.db, g.caller, week, to, row);
    if (!state) return refuse(403, 'not_yours');
    if (!('canPublish' in state) || !state.canPublish) return refuse(409, 'nobody', { state });
    const out = await publishAcademyGroup(g.db, g.caller, week, to, row, { send, notify });
    if (!out) return refuse(403, 'not_yours');
    // Read again for its `rev` now; not written down at the end = by what this publish knows.
    const now = out.recorded ? await readGroupDraft(g.db, g.me, week, to).catch(() => null) : null;
    return await show(g, week, to, now ?? out.row, out.recorded ? {} : { recorded: false });
  } catch (e) { return failed(e, g, week, to); }
}

function failed(e: unknown, g: Extract<Gate, { denied: null }>, week: string, to: To): Response | Promise<Response> {
  if (e instanceof RevChanged) return changed(g, week, to).catch(notRead);
  // The club's week was written meanwhile, by another door: nothing of this one is out.
  if (e instanceof DraftChanged) return refuse(409, 'club_week_changed');
  if (e instanceof PacksDiffer) return json({ error: e.message, code: e.code }, 422);
  return notRead(e);
}

export async function DELETE(req: Request) {
  const until = Date.now() + NOW_SEND_BUDGET_SEC * 1000;
  const q = new URL(req.url).searchParams, week = q.get('week'), to = readTo(q.get('to'));
  const g = await gate(req, to);
  if (g.denied) return g.denied;
  if (!isWeek(week)) return refuse(400, 'bad_week');
  if (!to) return refuse(400, 'bad_to');
  try {
    const row = await readGroupDraft(g.db, g.me, week, to);
    if (q.get('own') === '1') {
      const [send, notify] = [q.get('send'), q.get('notify')];
      if (to.kind !== 'pack' || ![send, notify].every((x) => x === '0' || x === '1')) return refuse(400, 'bad_body');
      const out = await publishPackWeek(g.db, week, to.pack, null, g.me, { send: send === '1', notify: notify === '1' }, until);
      return 'stop' in out ? refuse(409, out.stop) : await show(g, week, to, row, { published: out.done });
    }
    if (!row) return refuse(404, 'no_draft');
    if (isPublishing(row.result)) return refuse(409, 'publishing');
    if (q.get('rev') !== row.result.rev) return await changed(g, week, to);
    if (anySaved(row.result)) return refuse(409, 'already_published');
    await saveDraftDoc(g.db, row, row.result, 'cancelled');
    return await show(g, week, to, null);
  } catch (e) { return failed(e, g, week, to); }
}
