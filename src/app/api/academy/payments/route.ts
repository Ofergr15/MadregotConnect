import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { BILLING_COLUMNS, loadRoster, PAYMENT_COLUMNS, toBilling, toPayment } from '@/lib/academy/payments-server';
import { isMissingColumn, isMissingTable, selectKnownColumns } from '@/lib/supabase/schema-drift';
import { isFeatureEnabled } from '@/lib/features/server';
import { israelToday } from '@/lib/utils';
import {
  buildPaymentBoard, mentorPayouts, perTraineeEconomics, periodOf,
  type BillingStatus, type CoachPayRecord, type PaymentRecord,
  type TraineeBillingInput,
} from '@/lib/academy/payments';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Payment status beside coaching status — flow-map row 12, and the last section of the mockup.
 *
 *   GET  /api/academy/payments?period=2026-09-01   → the board, the KPIs and the mentor payouts
 *   GET  /api/academy/payments?mode=eligible       → { mayPay, reason? } — the hub's cheap "may I open it?"
 *   POST /api/academy/payments                     → mark a status, mark a month paid or free, set a rate
 *
 * ── MANAGER ONLY, BOTH WAYS ───────────────────────────────────────────────────────────────
 *
 * Unlike every other academy staff route, a coach gets nothing here. What one trainee pays and
 * what a mentor earns are the two facts in this app that no colleague is entitled to, and the
 * mockup says so itself: "מודול קטן ומוגן — רק אתה". A coach-scoped version of this screen would
 * still show one mentor what the club's arrangement with their trainees is.
 *
 * ── NOTHING HERE MOVES MONEY, AND NOTHING HERE SENDS A MESSAGE ─────────────────────────────
 *
 * The money stays in GO. These writes record STATE — a link was sent, a standing order exists,
 * this month was collected — which is the part that lives in a spreadsheet today. A payment
 * reminder is text the coach copies (`paymentReminderText`); the app does not chase anybody for
 * money, because whether it ever should is an open question and not a default to infer.
 */

/** The action → stored status map, and the timestamp each one owns. */
const STATUS_ACTIONS: Record<string, { status: BillingStatus; stamp?: string }> = {
  link_sent: { status: 'link_sent', stamp: 'link_sent_at' },
  activate: { status: 'active', stamp: 'activated_at' },
  failed: { status: 'failed', stamp: 'failed_at' },
  cancel: { status: 'cancelled', stamp: 'cancelled_at' },
  // Back to the start, for a status set by mistake. It clears nothing: the timestamps are the
  // record of what happened, and erasing them would make a re-sent link look like a first one.
  reset: { status: 'none' },
};


/**
 * An amount somebody could actually be charged, or null.
 *
 * The same reasoning as the pace bounds on the analysis route: this number multiplies into the
 * revenue KPI and the mentor payout table, so a slipped decimal is not a cosmetic error. The
 * bounds mirror migration 115's own CHECK, so the app refuses what the database would refuse
 * rather than surfacing a constraint violation.
 */
function money(value: unknown, max = 6000): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100) / 100;
}

/** The academy roster this screen is about: everybody being coached, with their band and mentor. */

/** The one rule for this screen, for the board and for the eligibility answer alike. */
const mayManagePayments = (caller: { isSuperUser?: boolean; role?: string | null }) =>
  !!(caller.isSuperUser || caller.role === 'admin');

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    // The hub's question — "show the payments entry?" — answered from the caller alone: no roster,
    // no billing, no money read. It used to fetch the whole board and look at the status code.
    // A verified session is still required (above); the answer is only about the caller.
    if (new URL(request.url).searchParams.get('mode') === 'eligible') {
      return NextResponse.json(
        mayManagePayments(caller) ? { mayPay: true } : { mayPay: false, reason: 'not_manager' },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (!mayManagePayments(caller)) {
      return NextResponse.json({ error: 'Manager access required' }, { status: 403 });
    }

    const supabase = createServerClient();
    const asked = new URL(request.url).searchParams.get('period');
    const period = periodOf(asked || israelToday());
    if (!period) return NextResponse.json({ error: 'period is not a date' }, { status: 400 });

    const billing = await supabase.from('academy_billing').select(BILLING_COLUMNS);
    // Migration 115 is pasted by hand like every other one. Until it is, the roster is known and
    // the payment state is not — and the board must not be computed from that, because "nobody has
    // a standing order" would render as eighteen people being coached for free.
    if (billing.error && isMissingTable(billing.error)) {
      return NextResponse.json({ period, tableMissing: true, trainees: (await loadRoster(supabase)).length, board: null });
    }
    // The same for a read that failed: an error, never "nobody has a standing order".
    if (billing.error) {
      console.error('academy payments: billing not read:', errorCode(billing.error));
      return NextResponse.json({ error: 'Failed to read billing', code: 'server-error' }, { status: 500 });
    }
    const billingFor = new Map((billing.data || []).map(r => {
      const rec = toBilling(r as Record<string, unknown>);
      return [rec.athleteId, rec];
    }));

    const paid = await selectKnownColumns(
      (cols) => supabase.from('academy_payments').select(cols).eq('period', period), PAYMENT_COLUMNS);
    // A failed read must not render as "nobody paid" — that would put the whole roster on the unpaid list.
    if (paid.error) return NextResponse.json({ error: 'Failed to read payments', code: 'server-error' }, { status: 500 });
    const payments: PaymentRecord[] = ((paid.data || []) as unknown as Record<string, unknown>[]).map(toPayment);

    const roster = await loadRoster(supabase, { period, paidIds: new Set(payments.map(p => p.athleteId)) });

    const rates = await supabase
      .from('academy_coach_pay')
      .select('coach_id, per_trainee_ils, monthly_flat_ils, active');
    if (rates.error && !isMissingTable(rates.error)) return NextResponse.json({ error: 'Failed to read coach pay', code: 'server-error' }, { status: 500 });
    const coachPay: CoachPayRecord[] = (rates.data || []).map(r => ({
      coachId: String(r.coach_id),
      perTraineeIls: r.per_trainee_ils === null || r.per_trainee_ils === undefined ? null : Number(r.per_trainee_ils),
      monthlyFlatIls: r.monthly_flat_ils === null || r.monthly_flat_ils === undefined ? null : Number(r.monthly_flat_ils),
      active: r.active !== false,
    }));

    const trainees: TraineeBillingInput[] = roster.map(t => ({
      ...t, billing: billingFor.get(t.athleteId) ?? null,
    }));
    const board = buildPaymentBoard({ trainees, payments, period, today: new Date() });
    const payouts = mentorPayouts({ rows: board.rows, rates: coachPay });

    // The per-trainee breakdown, at the average fee and the average mentor cost. Deliberately an
    // average and labelled as one: a per-trainee figure computed from one person's fee would read
    // as the club's economics when it is one row of it.
    const fees = board.rows.map(r => r.monthlyAmountIls).filter((n): n is number => typeof n === 'number');
    const avgFee = fees.length ? fees.reduce((a, b) => a + b, 0) / fees.length : 0;
    const mentorTotal = payouts.reduce((sum, p) => sum + p.payoutIls, 0);
    const economics = avgFee > 0
      ? perTraineeEconomics({
          monthlyAmountIls: avgFee,
          mentorIls: board.rows.length ? mentorTotal / board.rows.length : 0,
        })
      : null;

    return NextResponse.json({
      period,
      tableMissing: false,
      board,
      payouts,
      economics,
      // What the economics were computed from, so a screen can say "average of 12 recorded fees"
      // rather than presenting an average as a price.
      economicsBasis: { feesRecorded: fees.length, trainees: board.rows.length, mentorTotalIls: mentorTotal },
      ratesMissing: payouts.some(p => p.rateMissing),
    });
  } catch (err) {
    console.error('GET /api/academy/payments failed:', errorCode(err));
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayManagePayments(caller)) {
      return NextResponse.json({ error: 'Manager access required' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const action = String(body.action || '');
    const supabase = createServerClient();
    const now = new Date().toISOString();

    // ── What a mentor is paid. Keyed by coach, not by trainee. ──────────────────────────────
    if (action === 'set_coach_pay') {
      const coachId = String(body.coachId || '');
      if (!coachId) return NextResponse.json({ error: 'coachId is required' }, { status: 400 });
      const perTrainee = money(body.perTraineeIls);
      const flat = money(body.monthlyFlatIls, 40000);
      // Migration 115's own CHECK. Refused here so the screen gets a sentence instead of a
      // constraint violation: a mentor row with neither amount cannot produce a payout, and a
      // payout table that silently omits a mentor is how somebody gets underpaid.
      if (perTrainee === null && flat === null) {
        return NextResponse.json({ error: 'A rate needs an amount', code: 'no_amount' }, { status: 400 });
      }

      // The write replaces both amounts, so it has to come from somebody who knew both. The board
      // used to answer only the average, and a phone installed before `stored…Ils` fills its form
      // with it: a flat 3000 over ten trainees came back as 300 per trainee, or was counted twice.
      // A screen that knows says what it saw (`expectedPerTraineeIls` + `expectedMonthlyFlatIls`,
      // null for "none"). Without both of them, a recorded flat fee is left alone.
      const stored = await supabase.from('academy_coach_pay')
        .select('per_trainee_ils, monthly_flat_ils').eq('coach_id', coachId).maybeSingle();
      if (stored.error) {
        if (isMissingTable(stored.error)) return NextResponse.json({ error: 'Migration 115 has not run', code: 'table_missing' }, { status: 503 });
        console.error('set_coach_pay could not read the stored rate:', errorCode(stored.error));
        return NextResponse.json({ error: 'Could not save the rate' }, { status: 500 });
      }
      const storedPer = money(stored.data?.per_trainee_ils);
      const storedFlat = money(stored.data?.monthly_flat_ils, 40000);
      // The same save sent again (the answer to the first one was lost) is not a conflict.
      if (perTrainee !== storedPer || flat !== storedFlat) {
        const current = { storedPerTraineeIls: storedPer, storedMonthlyFlatIls: storedFlat };
        if ('expectedPerTraineeIls' in body && 'expectedMonthlyFlatIls' in body) {
          if (money(body.expectedPerTraineeIls) !== storedPer || money(body.expectedMonthlyFlatIls, 40000) !== storedFlat) {
            return NextResponse.json({
              error: 'The rate changed since it was read', code: 'rate_changed',
              message: 'התעריף השתנה מאז שהמסך נטען. צריך לרענן ולבדוק שוב.', ...current,
            }, { status: 409 });
          }
        } else if (storedFlat) {
          return NextResponse.json({
            error: 'A flat fee is recorded and the request does not say it was seen', code: 'stored_flat',
            message: 'למאמן הזה רשום סכום קבוע בחודש, והגרסה הזו לא מציגה אותו. כדי לשנות את התעריף צריך לעדכן את האפליקציה.', ...current,
          }, { status: 409 });
        }
      }
      const { error } = await supabase.from('academy_coach_pay').upsert({
        coach_id: coachId,
        per_trainee_ils: perTrainee,
        monthly_flat_ils: flat,
        note: typeof body.note === 'string' ? body.note : null,
        updated_at: now,
        updated_by: caller.athleteId,
      }, { onConflict: 'coach_id' });
      if (error) {
        if (isMissingTable(error)) return NextResponse.json({ error: 'Migration 115 has not run', code: 'table_missing' }, { status: 503 });
        console.error('set_coach_pay failed:', errorCode(error));
        return NextResponse.json({ error: 'Could not save the rate' }, { status: 500 });
      }
      return NextResponse.json({ ok: true });
    }

    const athleteId = String(body.athleteId || '');
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

    // Every write is about somebody the club actually coaches. Read from the database rather than
    // trusted from the body: this is the only place in the app where a stray id would attach a
    // payment record to a person who is not in the academy at all. Somebody who left it stays on the
    // board of the months they trained in, so a late payment or an ended order can still be recorded.
    const { data: athlete, error: athleteError } = await supabase
      .from('athletes')
      .select('id, is_academy, academy_joined_on')
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    if (athleteError) {
      console.error('academy payments: trainee not read:', errorCode(athleteError));
      return NextResponse.json({ error: 'Could not read the trainee' }, { status: 500 });
    }
    if (!athlete) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!athlete.is_academy && !athlete.academy_joined_on) {
      const coached = await supabase.from('academy_coach_history').select('athlete_id').eq('athlete_id', athleteId);
      if (coached.error && !isMissingTable(coached.error)) return NextResponse.json({ error: 'Failed to read the academy history', code: 'server-error' }, { status: 500 });
      if (!coached.data?.length) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    // ── This month was collected. ───────────────────────────────────────────────────────────
    if (action === 'mark_paid' || action === 'unmark_paid' || action === 'mark_free') {
      const period = periodOf(body.period ? String(body.period) : israelToday());
      if (!period) return NextResponse.json({ error: 'period is not a date' }, { status: 400 });

      if (action === 'unmark_paid') {
        const { error } = await supabase.from('academy_payments')
          .delete().eq('athlete_id', athleteId).eq('period', period);
        if (error) {
          if (isMissingTable(error)) return NextResponse.json({ error: 'Migration 115 has not run', code: 'table_missing' }, { status: 503 });
          console.error('unmark_paid failed:', errorCode(error));
          return NextResponse.json({ error: 'Could not undo the marking' }, { status: 500 });
        }
        return NextResponse.json({ ok: true, period });
      }

      // A free month is the same row with no amount, so a month is either paid or free and never both.
      if (action === 'mark_free') {
        if (!(await isFeatureEnabled('native_mgmt_payment_month', caller.athleteId, supabase).catch(() => false))) {
          return NextResponse.json({ error: 'Unknown action', code: 'feature_off' }, { status: 404 });
        }
        const { error } = await supabase.from('academy_payments').upsert({
          athlete_id: athleteId, period, kind: 'free', amount_ils: null, source: 'manual',
          marked_at: now, marked_by: caller.athleteId, note: typeof body.note === 'string' ? body.note : null,
        }, { onConflict: 'athlete_id,period' });
        if (error) {
          // Without `kind` the row would read as a paid month, so nothing is saved.
          if (isMissingTable(error) || isMissingColumn(error, 'kind')) {
            return NextResponse.json({ error: 'Migration 474 has not run', code: 'table_missing' }, { status: 503 });
          }
          console.error('mark_free failed:', errorCode(error));
          return NextResponse.json({ error: 'Could not mark the free month', code: 'server-error' }, { status: 500 });
        }
        return NextResponse.json({ ok: true, period, state: 'free' });
      }

      // The amount falls back to the agreed monthly fee, and is COPIED rather than joined: the
      // fee changes, and what September was paid must keep saying what September was paid.
      let amount = money(body.amountIls);
      if (amount === null) {
        const { data: row, error: feeError } = await supabase.from('academy_billing')
          .select('monthly_amount_ils').eq('athlete_id', athleteId).maybeSingle();
        // Saved without a sum, the month would count as paid with nothing collected.
        if (feeError && !isMissingTable(feeError)) {
          console.error('mark_paid could not read the fee:', errorCode(feeError));
          return NextResponse.json({ error: 'Could not mark it paid' }, { status: 500 });
        }
        amount = money(row?.monthly_amount_ils);
      }
      const mark = {
        athlete_id: athleteId,
        period,
        amount_ils: amount,
        // Always 'manual' from this route. The other value exists for an automation that has not
        // been decided on, and writing it from a human tap would erase the distinction.
        source: 'manual',
        marked_at: now,
        marked_by: caller.athleteId,
        note: typeof body.note === 'string' ? body.note : null,
      };
      const save = (row: Record<string, unknown>) =>
        supabase.from('academy_payments').upsert(row, { onConflict: 'athlete_id,period' });
      // `kind` is named so that a free month marked as paid stops being free.
      let { error } = await save({ ...mark, kind: 'paid' });
      if (isMissingColumn(error, 'kind')) ({ error } = await save(mark));
      if (error) {
        if (isMissingTable(error)) return NextResponse.json({ error: 'Migration 115 has not run', code: 'table_missing' }, { status: 503 });
        console.error('mark_paid failed:', errorCode(error));
        return NextResponse.json({ error: 'Could not mark it paid' }, { status: 500 });
      }
      return NextResponse.json({ ok: true, period, amountIls: amount });
    }

    // ── The standing order behind the coaching. ─────────────────────────────────────────────
    const transition = STATUS_ACTIONS[action];
    if (!transition) return NextResponse.json({ error: 'Unknown action', code: 'bad_action' }, { status: 400 });

    const patch: Record<string, unknown> = {
      athlete_id: athleteId,
      status: transition.status,
      updated_at: now,
      updated_by: caller.athleteId,
    };
    if (transition.stamp) patch[transition.stamp] = now;
    if ('monthlyAmountIls' in body) patch.monthly_amount_ils = money(body.monthlyAmountIls);
    if (typeof body.note === 'string') patch.note = body.note;

    const { error } = await supabase.from('academy_billing').upsert(patch, { onConflict: 'athlete_id' });
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ error: 'Migration 115 has not run', code: 'table_missing' }, { status: 503 });
      console.error('academy billing status write failed:', errorCode(error));
      return NextResponse.json({ error: 'Could not save the status' }, { status: 500 });
    }
    return NextResponse.json({ ok: true, status: transition.status });
  } catch (err) {
    console.error('POST /api/academy/payments failed:', errorCode(err));
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
