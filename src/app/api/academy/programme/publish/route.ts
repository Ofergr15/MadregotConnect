import { NextResponse } from 'next/server';
import { RevChanged, isPublishing, type DraftRow } from '@/lib/academy/programme/draft';
import { publishProgramme } from '@/lib/academy/programme/publish';
import { isWeek, load, notRead, programmeGate, refuse, show } from '@/lib/academy/programme/route-gate';
import { readiness } from '@/lib/academy/programme/state';
import { settled } from '@/lib/academy/programme/people';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST { week, rev, send, notify, levels? } → the draft with `publication`: by name, who got the week and who did not and why
 * (docs/contracts/academy-one-programme.md, "Publish"; lib/academy/programme/publish.ts says what makes a second press safe).
 * `levels`: one pack at a time (Ofer, 31.12.2026). Without it, all of them as before.
 * Only to the caller's own trainees, or to all of them for whoever manages the academy.
 */
export async function POST(req: Request) {
  const g = await programmeGate(req);
  if (g.denied) return g.denied;
  const body = await req.json().catch(() => null) as { week?: unknown; rev?: unknown; send?: unknown; notify?: unknown; levels?: unknown } | null;
  if (!isWeek(body?.week)) return refuse(400, 'bad_week');
  const week = body.week;
  // Refused rather than guessed: the one sends to watches, the other writes to people.
  if (typeof body.rev !== 'number' || typeof body.send !== 'boolean' || typeof body.notify !== 'boolean') return refuse(400, 'bad_body');
  // Never read as "all of them": a list that is empty or not one is refused.
  const asked = body.levels;
  if (asked !== undefined && (!Array.isArray(asked) || !asked.length || !asked.every((n) => Number.isInteger(n)))) return refuse(400, 'bad_level');
  const levels = asked === undefined ? undefined : [...new Set(asked as number[])].sort((a, b) => a - b);
  let row: DraftRow | null, scope: Awaited<ReturnType<typeof load>>['scope'], out: Awaited<ReturnType<typeof publishProgramme>>;
  try {
    ({ row, scope } = await load(g, week));
    if (!row || row.status !== 'done') return refuse(404, 'no_draft');
    if (isPublishing(row.result)) return refuse(409, 'publishing');
    if (String(body.rev) !== row.result.rev) return refuse(409, 'rev_changed', { state: await show(week, row, scope) });
    if (levels?.some((n) => !scope.bands.some((b) => b.number === n))) return refuse(400, 'bad_level');
    const { blocked } = readiness(settled(row, scope), scope, levels);
    if (blocked.length) return refuse(409, 'not_ready', { blocked });
    out = await publishProgramme(g.db, g.caller, week, row, scope, { send: body.send, notify: body.notify, levels });
  } catch (e) { return e instanceof RevChanged ? refuse(409, 'rev_changed') : notRead(e); }
  // From here on the weeks are out: the answer says who has them, also when the people can not be read again.
  try { scope = (await load(g, week)).scope; } catch (e) { console.error('[academy/programme] answered by the list of before the publish:', (e as { code?: string })?.code); }
  return NextResponse.json({ ...(await show(week, out.row, scope)), ...(out.recorded ? {} : { recorded: false }) }, { headers: { 'Cache-Control': 'no-store' } });
}
