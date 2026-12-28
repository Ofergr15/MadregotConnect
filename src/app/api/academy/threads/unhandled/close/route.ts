import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { coverStart, openFrom } from '@/lib/academy/coach-cover';
import { coverOf } from '@/lib/academy/coach-cover-server';
import { closeEnabled, loadUnanswered, unhandledEnabled } from '@/lib/academy/ask-coach-unhandled-server';
import { closedKey, isClosed } from '@/lib/academy/ask-coach-unhandled';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// A refusal with a code of this route's own; the shared codes go through apiError.
const refuse = (status: number, error: string, code: string) => NextResponse.json({ error, code }, { status });

/**
 * POST /api/academy/threads/unhandled/close { athleteId, askedAt } → { closed: true, athleteId, askedAt }
 *
 * Row 99: a coach takes one question off "לא טופל" without writing an answer ("תודה", or answered on the track). Nothing is
 * sent to the trainee and nothing changes in the conversation; the evening reminder about that question stops, for
 * everybody. The trainee's next message is a new question and is in the list again.
 *
 * Who: whoever sees the question in GET …/unhandled: the academy manager, one of the trainee's own coaches, or whoever covers for one today. Refused
 * while viewing-as. `askedAt` is the row's own, so a question the coach has not seen is never closed: a newer message
 * is 409 `newer_question`, and one that was answered meanwhile is 409 `not_waiting`.
 * 404 while `ask_coach_unhandled` or `ask_coach_close` is off (club scope).
 * Contract: docs/native-contracts/academy-threads-unhandled.md.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    if (caller.viewingAsBy) return refuse(403, 'Read-only while viewing as someone else', 'view_as');
    const db = createServerClient();
    if (!(await unhandledEnabled(db))) return apiError(404, 'not found', 'not_found');
    const open = await closeEnabled(db);
    if (open === null) return apiError(503, 'It could not be read whether a question may be closed. Nothing was changed.');
    if (!open) return apiError(404, 'not found', 'not_found');

    const body = (await request.json().catch(() => null)) as { athleteId?: unknown; askedAt?: unknown } | null;
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim() : '';
    const askedAt = typeof body?.askedAt === 'string' ? body.askedAt : '';
    if (!athleteId || !Number.isFinite(Date.parse(askedAt))) return apiError(400, 'athleteId and askedAt are required', 'bad_request');
    let coverFrom: number | null = null;
    if (!isAcademyManager(caller)) {
      const own = caller.athleteId ? await traineeIdsOfCoach(db, caller.athleteId, { orThrow: true }) : [];
      const cover = own.includes(athleteId) ? null : await coverOf(db, caller.athleteId, athleteId);
      if (!own.includes(athleteId) && !cover) return refuse(403, 'Not your trainee', 'not_your_trainee');
      if (cover) coverFrom = coverStart(cover);
    }

    const { rows, degraded } = await loadUnanswered(db, { onlyIds: [athleteId] });
    if (degraded) return apiError(503, 'The conversations could not be read. Nothing was changed.');
    const row = rows.find((r) => r.athleteId === athleteId);
    // One from before the caller began to cover is not in their list, so it is not theirs to close.
    if (!row || !openFrom(coverFrom, row.askedAt)) return refuse(409, 'This question is not waiting any more', 'not_waiting');
    if (!isClosed(row, askedAt)) return refuse(409, 'The trainee wrote again since', 'newer_question');

    const { error } = await db.from('app_settings')
      .upsert({ key: closedKey(row.athleteId), value: row.askedAt, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
    return NextResponse.json({ closed: true, athleteId: row.athleteId, askedAt: row.askedAt });
  } catch (err: unknown) {
    console.error('POST /api/academy/threads/unhandled/close error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
