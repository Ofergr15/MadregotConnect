import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { raceLiveTick } from '@/lib/race-live/server';
import { vercelCronFlagOn } from '@/lib/race-live/vercel-cron-gate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PullBody = z.looseObject({ eventId: z.string().optional() });

/** One pull per event per this many ms (per server instance), so a double tap never polls twice. */
export const PULL_COOLDOWN_MS = 15_000;
const lastPull = new Map<string, number>();

/** Tests only: forget the cooldowns. */
export function resetPullCooldowns() { lastPull.clear(); }

/**
 * POST /api/admin/race-live/pull {eventId} — staff "pull now" (R12, PR #497): one raceLiveTick for
 * that race right away instead of waiting for the next minute of the Vercel cron. Polls even when the
 * timer says it isn't due yet (`force`), so staff see the organizer's newest splits now.
 *
 * Behind the same switch as the Vercel cron, `race_live_vercel_cron` (club scope, default off): off →
 * 404, so nothing here exists until the owner turns the cron on. Errors are never swallowed: a tick
 * that reports errors, or throws, answers 500 with a code and the errors, and is logged.
 */
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  try {
    if (!(await vercelCronFlagOn(db))) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
  } catch (error) {
    console.error('race-live pull: flag read failed', errorCode(error));
    return NextResponse.json({ error: 'flag read failed', code: 'flag_read_failed' }, { status: 500 });
  }
  const parsed = await parseJsonBody(request, PullBody);
  if (!parsed.ok) return parsed.response;
  const eventId = String(parsed.data.eventId || '').trim();
  if (!eventId) return NextResponse.json({ error: 'eventId required', code: 'bad_request' }, { status: 400 });

  const now = Date.now();
  if (now - (lastPull.get(eventId) ?? 0) < PULL_COOLDOWN_MS) {
    return NextResponse.json({ error: 'pulled moments ago', code: 'slow_down' }, { status: 429 });
  }
  lastPull.set(eventId, now);

  try {
    const out = await raceLiveTick({ db, eventId, force: true });
    console.info(`[race-live pull] event=${eventId} by=${caller.athleteId || caller.email} races=${out.races} polled=${out.polled} changed=${out.changed} pushed=${out.pushed} errors=${out.errors.length}`);
    if (out.races === 0) return NextResponse.json({ ...out, error: 'no active race-live config for this event', code: 'not_active' }, { status: 404 });
    if (out.errors.length) {
      console.error(`[race-live pull] event=${eventId} errors:`, out.errors);
      return NextResponse.json({ ...out, error: 'race-live tick reported errors', code: 'race_live_tick_errors' }, { status: 500 });
    }
    return NextResponse.json(out);
  } catch (error) {
    console.error('race-live pull failed', errorCode(error));
    const message = error instanceof Error && error.message ? error.message : 'tick failed';
    return NextResponse.json({ error: message, code: 'race_live_tick_failed', errors: [message] }, { status: 500 });
  }
}
