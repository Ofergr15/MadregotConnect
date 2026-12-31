import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { copyLastWeek } from '@/lib/plan-builder/server';
import { DRAFT_NOT_SAVED, DraftChanged, mayDeleteDraft, withDraftVersion } from '@/lib/plan-builder/draft-version';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { copyFromTrainee } from '@/lib/plan-builder/trainee-copy';
import { badWeek, fail, gate, replaceUnsentOf } from '@/lib/plan-builder/route-helpers';

export const dynamic = 'force-dynamic';

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/**
 * POST { draftVersion?, publishedId? } → { draft } copied from last week's published plan (paces per COPY_LAST_WEEK_PACE_SHIFT_SEC). 404 if none.
 * With `athleteId` also `copiedFrom`: 'own' = the trainee's own last week, 'club' = they had none, so it is the club's.
 * `partsFree: true` = a day of this week that had workouts sent or run gave none of their numbers to another one (lib/plan-builder/copied-parts);
 * not there = nothing was, or that could not be read, and the numbers are last week's.
 * `asksBeforeReplace`, `replaceUnsent`: as in PUT weeks/:week.
 * `draftVersion`, `publishedId`: what the page read, as in PUT weeks/:week. Another one stands by now → 409 { error, code: 'draft_changed' },
 * nothing copied. Not sent, or no body = copied over whatever draft stands, as before.
 * Switch `group_weeks`: `from: { athleteId, week }` beside `athleteId` = another trainee's week instead, at this trainee's paces (lib/plan-builder/
 * trainee-copy). Only of a trainee the caller may open too, else 403. `copiedFrom: 'trainee'`, and `paced: false` when paces are missing for this
 * trainee. 404 `empty_source` = that trainee has no week of their own then. Switch off → 404 `feature_off`.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ week: string }> }) {
  const { denied, me, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const b = await req.json().catch(() => null);
    if (b?.from !== undefined) return await fromTrainee(req, week, me, who, b);
    const copied = await copyLastWeek(createServerClient(), week, me, who, text(b?.draftVersion), text(b?.publishedId), replaceUnsentOf(b));
    if (!copied) return NextResponse.json({ error: 'no published plan last week' }, { status: 404 });
    const { copiedFrom, partsFree, ...draft } = copied;
    return NextResponse.json({ draft: withDraftVersion(draft), ...mayDeleteDraft(who, draft), ...(copiedFrom ? { copiedFrom } : {}), ...(partsFree ? { partsFree } : {}) });
  } catch (e) {
    if (e instanceof DraftChanged) return NextResponse.json(DRAFT_NOT_SAVED, { status: 409 });
    return fail(e, 'copy last week failed');
  }
}

async function fromTrainee(req: NextRequest, week: string, me: string, who: string | null, b: { from?: unknown; draftVersion?: unknown; publishedId?: unknown }): Promise<Response> {
  const no = (status: number, code: string) => NextResponse.json({ error: code, code }, { status });
  const db = createServerClient();
  if (!(await isFeatureEnabled('group_weeks', me, db).catch(() => false))) return no(404, 'feature_off');
  const from = b.from as { athleteId?: unknown; week?: unknown } | null;
  if (!who || typeof from?.athleteId !== 'string' || !from.athleteId || from.athleteId === who || typeof from.week !== 'string' || badWeek(from.week)) return no(400, 'bad_request');
  const source = await requireTraineeAccess(req, from.athleteId);
  if (source.denied) return source.denied;
  const copied = await copyFromTrainee(db, week, me, who, { athleteId: from.athleteId, week: from.week }, text(b.draftVersion), text(b.publishedId));
  if (!copied) return no(404, 'empty_source');
  const { paced, partsFree, ...draft } = copied;
  return NextResponse.json({ draft: withDraftVersion(draft), ...mayDeleteDraft(who, draft), copiedFrom: 'trainee', ...(paced ? {} : { paced }), ...(partsFree ? { partsFree } : {}) });
}
