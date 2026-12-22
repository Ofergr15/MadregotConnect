import { createHash } from 'crypto';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { buildPaymentBoard, paymentReminderText, type PaymentRecord } from '@/lib/academy/payments';
import { BILLING_COLUMNS, RosterReadError, loadRoster, toBilling } from '@/lib/academy/payments-server';
import { REMINDABLE, monthKey } from '@/lib/finance/summary';
import { notifyAthlete } from '@/lib/push';

export const dynamic = 'force-dynamic';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

/** One id per person per month: the reminder's inbox row is saved under it before the push, so a second one can't be. */
function reminderId(athleteId: string, month: string): string {
  const h = createHash('sha256').update(`payment_reminder:${athleteId}:${month}`, 'utf8').digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * POST /api/admin/finance/remind { athleteId } — כספים › "תזכורת": one in-app notification to that
 * academy trainee, with the same words the payments screen offers to copy (paymentReminderText),
 * which point at the GO link they already have. Owner's default for the open channel question
 * (mockup v3: "התראה באפליקציה … עם הקישור הקיים של GO"). No WhatsApp, no email, no money moved.
 *
 * MANAGER ONLY. The athlete must be on this month's board and actually owe something — the server
 * decides that from the same rows, so a stale screen can't chase a month that was paid since.
 *
 * 200 { ok, state, delivered, subscriptions, reached }: `reached` false = it is in their in-app inbox, no device took it.
 * 409 `code` says which of the two it is: `nothing_owed` (paid, or nothing due) or `already_reminded` (this
 * calendar month; `sentAt` = when).
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(caller.isSuperUser || caller.role === 'admin')) {
      return NextResponse.json({ error: 'Manager access required' }, { status: 403 });
    }
    const body = (await request.json().catch(() => ({}))) as { athleteId?: unknown };
    const athleteId = typeof body.athleteId === 'string' ? body.athleteId.trim() : '';
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

    const db = createServerClient();
    const billing = await db.from('academy_billing').select(BILLING_COLUMNS).eq('athlete_id', athleteId);
    // Any read error → 503 and nothing sent. A failed read must never look like "unpaid" / "awaiting_link"
    // (QA 25.11 #2: someone who already paid could get a reminder).
    if (billing.error) {
      if (!isMissingTable(billing.error)) console.error('remind: academy_billing read failed:', billing.error.message);
      return NextResponse.json({ error: isMissingTable(billing.error) ? 'payments not set up' : 'payments unavailable' }, { status: 503 });
    }
    let trainees: Awaited<ReturnType<typeof loadRoster>>;
    try {
      trainees = await loadRoster(db);
    } catch (err) {
      if (!(err instanceof RosterReadError)) throw err;
      console.error('remind:', err.message);
      return NextResponse.json({ error: 'payments unavailable' }, { status: 503 });
    }
    const roster = trainees.filter((t) => t.athleteId === athleteId);
    if (!roster.length) return NextResponse.json({ error: 'not an academy trainee' }, { status: 404 });

    const now = new Date();
    const month = monthKey(now);
    const period = `${month}-01`;
    const paid = await db.from('academy_payments').select('athlete_id, period, amount_ils, source').eq('athlete_id', athleteId).eq('period', period);
    if (paid.error) {
      console.error('remind: academy_payments read failed:', paid.error.message);
      return NextResponse.json({ error: 'payments unavailable' }, { status: 503 });
    }
    const payments: PaymentRecord[] = (paid.data || []).map((r) => ({
      athleteId: String(r.athlete_id), period: String(r.period),
      amountIls: r.amount_ils == null ? null : Number(r.amount_ils), source: (r.source as PaymentRecord['source']) || 'manual',
    }));
    const b = (billing.data || [])[0];
    const board = buildPaymentBoard({
      trainees: [{ ...roster[0], billing: b ? toBilling(b as Record<string, unknown>) : null }], payments, period, today: now,
    });
    const row = board.rows[0];
    if (!row || !REMINDABLE.has(row.state)) return NextResponse.json({ error: 'nothing to remind', code: 'nothing_owed', state: row?.state ?? null }, { status: 409 });

    // One reminder per athlete per calendar month. The in-app inbox row notifyAthlete writes
    // (scheduled_notifications, kind payment_reminder) is the record — no new table needed. This read answers the
    // common case; two requests at once both pass it, and `onceId` below lets only one of them send.
    const prior = await db.from('scheduled_notifications').select('id, last_sent_at')
      .eq('kind', 'payment_reminder').eq('audience_type', 'athlete').eq('audience_id', athleteId)
      .gte('last_sent_at', `${period}T00:00:00Z`).limit(1);
    if (prior.error) {
      console.error('remind: dedupe read failed:', prior.error.message);
      return NextResponse.json({ error: 'reminders unavailable' }, { status: 503 });
    }
    if (prior.data?.length) {
      return NextResponse.json({ error: 'already reminded this month', code: 'already_reminded', state: row.state, sentAt: prior.data[0].last_sent_at ?? null }, { status: 409 });
    }

    const monthHe = new Intl.DateTimeFormat('he-IL', { month: 'long', timeZone: 'UTC' }).format(new Date(`${period}T00:00:00Z`));
    const text = paymentReminderText(row, monthHe);
    const result = await notifyAthlete({
      athleteId, kind: 'payment_reminder', actorAthleteId: caller.athleteId ?? null,
      title: 'תזכורת תשלום · אקדמיה', body: text, url: '/dashboard/notifications', tag: `payment-reminder-${athleteId}-${month}`,
      onceId: reminderId(athleteId, month),
    });
    if (result.once === 'duplicate') return NextResponse.json({ error: 'already reminded this month', code: 'already_reminded', state: row.state, sentAt: null }, { status: 409 });
    if (result.once === 'unavailable') return NextResponse.json({ error: 'reminders unavailable' }, { status: 503 });
    if (result.once === 'failed') return NextResponse.json({ error: 'send failed', code: 'send_failed' }, { status: 502 });
    return NextResponse.json({
      ok: true, state: row.state, delivered: result.delivered, subscriptions: result.subscriptions,
      reached: (result.delivered ?? 0) > 0,
    }, NO_STORE);
  } catch (err) {
    console.error('POST /api/admin/finance/remind failed:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
