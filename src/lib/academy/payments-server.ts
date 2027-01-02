/**
 * The academy payments reads, shared by GET /api/academy/payments and GET /api/admin/finance so the
 * two screens compute the same board from the same rows (moved verbatim from the payments route).
 */
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { isRosterTrainee } from '@/lib/academy/report';
import type { BillingRecord, BillingStatus, PaymentRecord, TraineeBillingInput } from '@/lib/academy/payments';

export const BILLING_COLUMNS =
  'athlete_id, status, monthly_amount_ils, link_sent_at, activated_at, failed_at, cancelled_at, note';

/** `kind` is migration 474: read through selectKnownColumns, so a database without it answers with paid months only. */
export const PAYMENT_COLUMNS = 'athlete_id, period, amount_ils, source, kind';

export function toPayment(row: Record<string, unknown>): PaymentRecord {
  return {
    athleteId: String(row.athlete_id),
    period: String(row.period),
    amountIls: row.amount_ils === null || row.amount_ils === undefined ? null : Number(row.amount_ils),
    source: (row.source as PaymentRecord['source']) || 'manual',
    kind: row.kind === 'free' ? 'free' : 'paid',
  };
}

export function toBilling(row: Record<string, unknown>): BillingRecord {
  return {
    athleteId: String(row.athlete_id),
    status: (row.status as BillingStatus) || 'none',
    monthlyAmountIls: row.monthly_amount_ils === null || row.monthly_amount_ils === undefined
      ? null : Number(row.monthly_amount_ils),
    linkSentAt: (row.link_sent_at as string) ?? null,
    activatedAt: (row.activated_at as string) ?? null,
    failedAt: (row.failed_at as string) ?? null,
    cancelledAt: (row.cancelled_at as string) ?? null,
    note: (row.note as string) ?? null,
  };
}

/**
 * The trainees a payments screen is about. Somebody who left the club (removed, or deleted the account) keeps `is_academy`
 * and is one of them only in a month (`month.period`, 'YYYY-MM-01') that they still trained in, through the month they
 * left, or that has a payment of theirs (`month.paidIds`): the debt, the money and their coach's pay belong to it.
 * Without a month, or when nobody wrote down when they left, they are not.
 * Somebody who left only the academy follows the same rule, by the day their coaching ended (`leftTheAcademy`).
 * Throws when the trainees could not be read: an empty roster reads as "nobody owes anything".
 */
export async function loadRoster(supabase: ReturnType<typeof createServerClient>, month?: { period: string; paidIds: ReadonlySet<string> }) {
  const read = (cols: string) => supabase.from('athletes').select(cols).eq('coach_id', COACH_ID).eq('is_academy', true);
  const columns = 'id, name, status, academy_coach_id, academy_band_id, academy_joined_on';
  let athletes = await read(`${columns}, removed_at`);
  if (isMissingColumn(athletes.error)) athletes = await read(columns); // before migration 209
  if (athletes.error) throw athletes.error;
  const inMonth = (r: Record<string, unknown>) => !!month
    && (month.paidIds.has(String(r.id)) || (!!r.removed_at && israelToday(new Date(String(r.removed_at))).slice(0, 7) >= month.period.slice(0, 7)));
  // Only by whether they left: somebody not let in yet may already have a payment link out.
  const rows = ((athletes.data || []) as unknown as Array<Record<string, unknown>>)
    .filter((r) => isRosterTrainee({ is_academy: true, status: r.status as string | null }) || inMonth(r));
  if (month) rows.push(...await leftTheAcademy(supabase, columns, month, rows));

  // The band and the mentor's name are words beside the money, not part of it.
  const { data: bandRows, error: bandsError } = await supabase.from('academy_bands').select('id, band_number');
  if (bandsError && !isMissingTable(bandsError)) noteSwallowed('payments roster: bands', bandsError);
  const bandNumber = new Map((bandRows || []).map(b => [String(b.id), Number(b.band_number)]));

  // Mentor names, looked up rather than joined: `academy_coach_id` points at another athletes row,
  // and a self-join through PostgREST would carry every column of it.
  const coachIds = [...new Set(rows.map(r => r.academy_coach_id).filter(Boolean).map(String))];
  const coachName = new Map<string, string>();
  if (coachIds.length) {
    const { data: coaches, error: coachesError } = await supabase.from('athletes').select('id, name').in('id', coachIds);
    if (coachesError) noteSwallowed('payments roster: mentor names', coachesError);
    for (const c of coaches || []) coachName.set(String(c.id), String(c.name || ''));
  }

  return rows.map<Omit<TraineeBillingInput, 'billing'>>(r => ({
    athleteId: String(r.id),
    name: String(r.name || ''),
    bandNumber: r.academy_band_id ? bandNumber.get(String(r.academy_band_id)) ?? null : null,
    coachId: r.academy_coach_id ? String(r.academy_coach_id) : null,
    coachName: r.academy_coach_id ? coachName.get(String(r.academy_coach_id)) ?? null : null,
    academySince: (r.academy_joined_on as string) ?? null,
  }));
}

/**
 * Club members who left only the academy (`is_academy` off) and belong to this month. The day they left is not a column:
 * it is the last day of their coaching (`academy_coach_history.ended_on`, written by applyAcademyMembership), so somebody
 * who had no coach when they left is here only in a month they paid for. Their coach is the last one they had: leaving
 * clears `academy_coach_id`. A read that fails stops the board, which would otherwise miss a debt without saying so.
 */
async function leftTheAcademy(
  supabase: ReturnType<typeof createServerClient>, columns: string, month: { period: string; paidIds: ReadonlySet<string> },
  known: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const ended = await supabase.from('academy_coach_history').select('athlete_id').gte('ended_on', month.period);
  if (ended.error && !isMissingTable(ended.error)) throw new Error(`academy_coach_history: ${ended.error.message}`);
  const here = new Set(known.map((r) => String(r.id)));
  const ids = [...new Set([...(ended.data || []).map((r) => String(r.athlete_id)), ...month.paidIds])].filter((id) => !here.has(id));
  if (!ids.length) return [];
  const people = await supabase.from('athletes').select(`${columns}, is_academy`).eq('coach_id', COACH_ID).in('id', ids);
  if (people.error) throw new Error(`athletes: ${people.error.message}`);
  // Still in the academy and not on the roster: they left the club, which has its own date.
  const left = ((people.data || []) as unknown as Array<Record<string, unknown>>).filter((r) => !r.is_academy);
  if (!left.length || ended.error) return left;
  const pairs = await supabase.from('academy_coach_history').select('athlete_id, coach_id, started_on, created_at').in('athlete_id', left.map((r) => String(r.id)));
  if (pairs.error) throw new Error(`academy_coach_history: ${pairs.error.message}`);
  const last = new Map<string, { coachId: string | null; at: string }>();
  for (const p of pairs.data || []) {
    const at = `${p.started_on} ${p.created_at ?? ''}`;
    const seen = last.get(String(p.athlete_id));
    if (!seen || at > seen.at) last.set(String(p.athlete_id), { coachId: p.coach_id ? String(p.coach_id) : null, at });
  }
  return left.map((r) => ({ ...r, academy_coach_id: r.academy_coach_id ?? last.get(String(r.id))?.coachId ?? null }));
}
