import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requirePackLeader } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { daysSinceRun, loadPack, packMembers, packSession, planPublishedAt } from '@/lib/packs/server';
import { forLeader } from '@/lib/packs/leader-safe';
import { toMoment } from '@/lib/packs/moments';
import { internalErrorBody } from '@/lib/api-error';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Shown where the session's title goes: the app reads `today: null` as "אין אימון היום". */
const NOT_LOADED = 'האימון לא נטען';

/**
 * GET /api/packs/:id/home — the leader's home: today's session, who read the plan, days since
 * each member's last run, and the pack's moments. Leader of THIS pack or staff
 * (`requirePackLeader`). Never a verdict, HR or pain: the response goes through `forLeader`.
 *
 * `readPlan` = the member opened the app (athletes.last_seen_at) after this week's group plan
 * was published — there is no per-plan read receipt.
 * `daysSinceRun` goes as far back as the last run on record. Null with `noRunOnRecord: true` = there is none; null with
 * false = it could not be read.
 * `todayRead: false` = the plan was not read, or nobody can say which week is the pack's: `today` then carries only the words that say so.
 * `planState`: 'out' | 'not_out' | 'not_read'. Only with 'out' do `readCount` and `readPlan` mean that somebody has not read it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await requirePackLeader(request, id);
    if (denied) return denied;
    const db = createServerClient();
    const pack = await loadPack(db, id);
    if (!pack) return NextResponse.json({ error: 'not found' }, { status: 404 });
    const today = israelToday();
    const [members, read, published, { data: moments, error: momentsError }] = await Promise.all([
      packMembers(db, id, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser }),
      packSession(db, today, id, { strict: true }).then((session) => ({ ok: true, session }), (err: unknown) => {
        console.error('[packs] home: the session was not read:', id, errorCode(err));
        return { ok: false, session: { date: today, title: NOT_LOADED, paceText: null, time: null, place: null } };
      }),
      planPublishedAt(db, today, { strict: true }).then((at) => ({ at, state: at ? 'out' : 'not_out' }), (err: unknown) => {
        console.error('[packs] home: the plan\'s publish time was not read:', id, errorCode(err));
        return { at: null, state: 'not_read' };
      }),
      db.from('pack_moments').select('id, kind, body, send_at, sent_at, ready_by').eq('pack_id', id)
        .order('send_at', { ascending: true, nullsFirst: false }).limit(50),
    ]);
    // The apps hide the card of messages to send when the list is empty, so a list that was not read is an error.
    if (momentsError && !isSchemaMissing(momentsError)) throw momentsError;
    const publishedAt = published.at;
    const since = await daysSinceRun(db, members.map((m) => m.athleteId), today);
    const rows = members.map((m) => {
      const days = since.get(m.athleteId) ?? null;
      return {
        athleteId: m.athleteId, name: m.name, avatarUrl: m.avatarUrl,
        readPlan: !!publishedAt && !!m.lastSeenAt && m.lastSeenAt >= publishedAt,
        daysSinceRun: days === 'none' ? null : days,
        noRunOnRecord: days === 'none',
      };
    });
    const { ok: todayRead, session } = read;
    return NextResponse.json(forLeader({
      todayRead,
      planState: published.state,
      today: session ? { date: session.date, title: session.title, paceText: session.paceText, time: session.time, place: session.place } : null,
      readCount: rows.filter((r) => r.readPlan).length,
      memberCount: rows.length,
      members: rows,
      moments: ((moments || []) as any[]).map(toMoment),
    }));
  } catch (err: any) {
    console.error('GET /api/packs/[id]/home error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}
