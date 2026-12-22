import { NextResponse } from 'next/server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { readHub } from '@/lib/academy/hub-server';
import { sendNotification } from '@/lib/notifications/send';
import {
  coachesToRemind, isReminderKind, reminderCopy, reminderObjectId,
  MAX_REMINDER_COACHES, REMINDER_DEDUP_WINDOW_MS, REMINDER_NOTIFICATION_KIND,
} from '@/lib/academy/reminders';

export const dynamic = 'force-dynamic';

/**
 * POST /api/academy/reminders { kind: 'plan' | 'reply' | 'contact', coachIds?: string[] } — MANAGER ONLY
 * (a coach never fans out reminders). The manager's "תזכורת" on broken service promises
 * (design/academy-wire/server-routes.md B4, Q-167).
 *
 * Who: every coach with at least one broken promise of `kind` among their trainees (the same rows the
 * hub's `counts.byCoach` comes from). `coachIds` narrows that list; it never adds a coach who owes nothing.
 * Idempotent per (kind, coach, plan week): the notification is keyed on `${kind}:${weekStart}` with a
 * 7-day window (lib/notifications/dedup.ts), so a second press the same week sends nothing new.
 * Response: { sent, coachIds, deduped } — coachIds are the coaches it went to this time.
 *
 * Gated on `native_academy_hub` (default off): off → 404, before anything is read or sent.
 */
export async function POST(request: Request) {
  const { denied, caller } = await requireAcademyManager(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('native_academy_hub', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const kind = body?.kind;
    if (!isReminderKind(kind)) return NextResponse.json({ error: 'kind must be plan, reply or contact' }, { status: 400 });
    let only: Set<string> | null = null;
    if (body?.coachIds !== undefined) {
      const raw = body.coachIds;
      if (!Array.isArray(raw) || raw.length > MAX_REMINDER_COACHES || !raw.every((x) => typeof x === 'string' && x.length > 0)) {
        return NextResponse.json({ error: 'coachIds must be a list of ids' }, { status: 400 });
      }
      only = new Set(raw as string[]);
    }

    // The manager's whole scope (scope null), read as the coach view so the manager-only extras
    // (retention, pipeline, buckets) are not computed for nothing. Promise rules are the hub's.
    const hub = await readHub({ view: 'coach', views: ['manager'], callerId: caller.athleteId, scope: null });
    const targets = coachesToRemind(hub.trainees, kind, only);
    const objectId = reminderObjectId(kind, hub.weekStart);

    const sentTo: string[] = [];
    let deduped = 0;
    for (const [coachId, n] of targets) {
      const r = await sendNotification(REMINDER_NOTIFICATION_KIND, [coachId], {
        url: '/dashboard/academy',
        tag: `academy-reminder-${kind}`,
        actorAthleteId: caller.athleteId,
        objectId,
        dedupWindowMs: REMINDER_DEDUP_WINDOW_MS,
        copy: (locale) => reminderCopy(kind, n, locale),
      });
      if (r.recipients > 0) sentTo.push(coachId);
      deduped += r.deduped;
    }
    return NextResponse.json({ sent: sentTo.length, coachIds: sentTo, deduped });
  } catch (e) {
    console.error('POST /api/academy/reminders', e);
    return NextResponse.json({ error: 'Failed to send reminders' }, { status: 500 });
  }
}
