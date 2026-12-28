import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isCalendarDate } from '@/lib/calendar-date';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { isPastDay, PREVIEW_KINDS, sendPreview, type PreviewKind } from '@/lib/coach/send-preview';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/coach/send-preview?kind=person|pack|level|everyone&id=…&date=YYYY-MM-DD
 * Who a workout would reach, before it is sent. The counts, the people who get it and those who do not,
 * with why (lib/coach/send-preview SendPreview). Sends and writes nothing.
 *
 * `id`: an athlete, a pack (groups) or an academy level (academy_bands); none for everyone. The gate is
 * the send's own: a pack, everyone and a member outside the academy need `mayEditDaySession`; a trainee
 * and a level, their coach or the academy manager. A failed read is 500, never a zero.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const kind = params.get('kind') as PreviewKind;
  const id = params.get('id');
  const date = params.get('date') || '';
  if (!PREVIEW_KINDS.includes(kind)) return apiError(400, 'kind must be person, pack, level or everyone');
  if (kind !== 'everyone' && !UUID.test(id || '')) return apiError(400, 'id is required');
  if (!isCalendarDate(date)) return apiError(400, 'date must be YYYY-MM-DD');
  if (isPastDay(date)) return apiError(400, 'date must be today or later');
  try {
    const answer = await sendPreview(createServerClient(), caller, { kind, id: kind === 'everyone' ? null : id, date });
    if (!('refused' in answer)) return NextResponse.json(answer);
    switch (answer.refused) {
      case 'not_found': return apiError(404, 'No such target');
      case 'not_set_up': return apiError(503, 'not_set_up');
      case 'not_your_trainee': return apiError(403, 'Not your trainee', 'forbidden', { reason: 'not_your_trainee' });
      default: return apiError(403, 'Forbidden');
    }
  } catch (err) {
    console.error('[coach/send-preview] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Could not check who this reaches'), { status: 500 });
  }
}
