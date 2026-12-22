import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { claimDraft, defaultOpts, draftFor, publishVersion } from '@/lib/plan-builder/server';
import { DRAFT_CHANGED, DraftChanged } from '@/lib/plan-builder/draft-version';
import { defaultPublishAt } from '@/lib/plan-builder/schedule';
import { DEFAULT_PUBLISH_MODE } from '@/lib/plan-builder/constants';
import { badWeek, fail, gate } from '@/lib/plan-builder/route-helpers';

export const maxDuration = 300; // a "now" publish pushes the whole club to Garmin
export const dynamic = 'force-dynamic';

/**
 * POST { mode?: 'now'|'scheduled', publishAt?: ISO, notify?, push?, overwriteWatch?, message?, draftVersion? }
 * → { scheduled: true, publishAt } | { published: true, planId, scope, notified, pushed }
 * `draftVersion`: the `draft.draftVersion` the coach was looking at (GET / PUT weeks/:week, copy-last).
 * Sent and no longer the draft → 409 { error, code: 'draft_changed' }, nothing published or scheduled.
 * Absent → whatever draft stands is published, as before.
 * Flags never block (FLAGS_BLOCK_PUBLISH = false).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ week: string }> }) {
  const { denied, me, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const b = await req.json().catch(() => ({}));
    const db = createServerClient();
    const draft = await draftFor(db, week, who);
    const draftVersion: string | null = b.draftVersion == null ? null : String(b.draftVersion);
    if (!draft && draftVersion !== null) throw new DraftChanged();
    if (!draft) return NextResponse.json({ error: 'no draft to publish' }, { status: 409 });
    const opts = defaultOpts(b);
    const mode = b.mode ?? DEFAULT_PUBLISH_MODE;
    if (mode === 'scheduled') {
      const publishAt = b.publishAt || defaultPublishAt(week);
      if (Date.parse(publishAt) > Date.now()) {
        const scheduled = { state: 'scheduled' as const, publish_at: publishAt, publish_opts: opts };
        if (draftVersion !== null) await claimDraft(db, draft, draftVersion, scheduled);
        else await db.from('weekly_plan_versions').update(scheduled).eq('id', draft.id);
        return NextResponse.json({ scheduled: true, publishAt });
      }
    }
    return NextResponse.json({ published: true, ...(await publishVersion(db, draft, opts, me, draftVersion)) });
  } catch (e) {
    if (e instanceof DraftChanged) return NextResponse.json(DRAFT_CHANGED, { status: 409 });
    return fail(e, 'publish failed');
  }
}
