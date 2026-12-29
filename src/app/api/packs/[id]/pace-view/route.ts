import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadPaceView } from '@/lib/packs/pace-view';
import { forMember, no, say, withSwitch } from '@/lib/packs/pace-view-route';

export const dynamic = 'force-dynamic';

/**
 * GET /api/packs/:id/pace-view?date=YYYY-MM-DD: the pack at the top of the feed: who ran the day's workout, and by name how far from its target.
 * Only for a member of that pack today, 21 or more; staff are a member like the others here. Switch `pack_pace_view` (off: 404).
 * Who is left out, and what is never said: docs/contracts/pack-pace-view.md. A read that failed is a 503, never a shorter list.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  return withSwitch(caller, 'GET /api/packs/[id]/pace-view', { write: false, failed: 'not_read' }, async (db) => {
    const { id } = await params;
    return forMember(db, caller, id, new URL(request.url).searchParams.get('date'), async (me, date, entry) => {
      const view = await loadPaceView(db, id, date, me, entry);
      // 404 as with the switch off: the app then draws no card and keeps no copy of one.
      return view ? say(view) : no(404, 'no_plan', 'the week is not published yet');
    });
  });
}
