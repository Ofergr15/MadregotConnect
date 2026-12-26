import type { createServerClient } from '@/lib/supabase/server';
import { isUnder21 } from '@/lib/athletes/injury-right';
import type { JourneyPerson } from '@/lib/onboarding/journey';
import { logCode } from '@/lib/log-code';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { namesById } from './leavers';
import { tenureOf } from './tenure';

// The fields that member_lifecycle adds to answers that were there before. The caller asks for them only when the switch is on
// for whoever reads, and a read that fails adds nothing: the answer is then the one of before.

type Db = ReturnType<typeof createServerClient>;

/** A request that has waited longer than this is marked, and only marked (owner, 23.12). */
export const OLD_JOIN_DAYS = 60;
export const isOldJoin = (askedAt: string | null | undefined, now = Date.now()): boolean => !!askedAt && now - new Date(askedAt).getTime() > OLD_JOIN_DAYS * 86_400_000;

/** Hours a request may wait for an answer: amber from the first, red from the second. */
export const SLA_HOURS = { warn: 24, late: 72 } as const;

export interface TenureFields { tenureMonths: number; tenureSince: string; tenureBasis: string }

/** How long each approved member is with us. Nobody under 21 is in it, nor somebody who was not let in. */
export async function tenures(db: Db): Promise<Map<string, TenureFields>> {
  type Row = { id: string; created_at: string | null; approved_at: string | null; is_academy: boolean | null; academy_joined_on: string | null; birth_date: string | null; is_youth?: boolean | null };
  const cols = 'id, created_at, approved_at, is_academy, academy_joined_on, birth_date';
  const read = (c: string) => fetchAllRows<Row>((a, b) => db.from('athletes').select(c).eq('approved', true).order('id').range(a, b).returns<Row[]>());
  try {
    const rows = await read(`${cols}, is_youth`).catch((err) => { if (isMissingColumn(err, 'is_youth')) return read(cols); throw err; });
    return new Map(rows.filter((r) => !isUnder21(r)).flatMap((r) => {
      const t = tenureOf({ createdAt: r.created_at, approvedAt: r.approved_at, isAcademy: r.is_academy, academyJoinedOn: r.academy_joined_on });
      return t ? [[r.id, { tenureMonths: t.months, tenureSince: t.since, tenureBasis: t.basis }] as const] : [];
    }));
  } catch (err) {
    console.error('[lifecycle] tenure not read:', logCode(err));
    return new Map();
  }
}

const waitsForStaff = (p: JourneyPerson) => p.lane === 'club' && (p.at === 'requested' || (p.at === 'approved' && p.owner === 'staff'));

/** The joiners' board with how long each waits against the hours above, the door they came by and who decided. */
export async function withDecisions<J extends { journey: { club: { people: JourneyPerson[] } } }>(db: Db, board: J): Promise<J> {
  type Req = { id: string; channel: string | null; decided_by_id: string | null; approved_at: string | null; rejected_at: string | null };
  const people = board.journey.club.people;
  const ids = [...new Set(people.map((p) => p.requestId).filter((x): x is string => !!x))];
  try {
    const rows: Req[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await db.from('signup_requests').select('id, channel, decided_by_id, approved_at, rejected_at').in('id', ids.slice(i, i + 100));
      if (error) throw error;
      rows.push(...((data ?? []) as unknown as Req[]));
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    const names = await namesById(db, rows.map((r) => r.decided_by_id));
    const more = (p: JourneyPerson) => {
      const r = p.requestId ? byId.get(p.requestId) : undefined;
      const at = r?.approved_at ?? r?.rejected_at ?? null;
      const waits = waitsForStaff(p);
      return {
        sla: !waits ? null : p.waitingHours >= SLA_HOURS.late ? 'late' : p.waitingHours >= SLA_HOURS.warn ? 'warn' : 'ok',
        channel: r?.channel ?? null, decidedBy: at ? { name: (r?.decided_by_id && names.get(r.decided_by_id)) || null, at } : null,
        olderThan60Days: waits && isOldJoin(p.startedAt),
      };
    };
    return { ...board, slaHours: SLA_HOURS, journey: { ...board.journey, club: { ...board.journey.club, people: people.map((p) => ({ ...p, ...more(p) })) } } };
  } catch (err) {
    console.error('[lifecycle] decisions not read:', logCode(err));
    return board;
  }
}
