import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { copyLastWeek } from '@/lib/plan-builder/server';
import { mayDeleteDraft, withDraftVersion } from '@/lib/plan-builder/draft-version';
import { badWeek, fail, gate } from '@/lib/plan-builder/route-helpers';

export const dynamic = 'force-dynamic';

/**
 * POST → { draft } copied from last week's published plan (paces per COPY_LAST_WEEK_PACE_SHIFT_SEC). 404 if none.
 * With `athleteId` also `copiedFrom`: 'own' = the trainee's own last week, 'club' = they had none, so it is the club's.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ week: string }> }) {
  const { denied, me, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const copied = await copyLastWeek(createServerClient(), week, me, who);
    if (!copied) return NextResponse.json({ error: 'no published plan last week' }, { status: 404 });
    const { copiedFrom, ...draft } = copied;
    return NextResponse.json({ draft: withDraftVersion(draft), ...mayDeleteDraft(who, draft), ...(copiedFrom ? { copiedFrom } : {}) });
  } catch (e) { return fail(e, 'copy last week failed'); }
}
