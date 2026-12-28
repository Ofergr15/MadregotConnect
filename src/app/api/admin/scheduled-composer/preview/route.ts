import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { composerGate } from '@/lib/scheduled-composer/gate';
import { nextOccurrences, readComposer, repeatLabelHe } from '@/lib/scheduled-composer/model';
import { pushReach } from '@/lib/push';
import { surveyAudienceIds } from '@/lib/surveys';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** How many upcoming times the preview lists. */
export const PREVIEW_RUNS = 3;

/**
 * POST /api/admin/scheduled-composer/preview — the composer's "dry-run send" (task 253):
 * a draft (saved or not) in, and what it WOULD do out — its next times, how many members
 * the audience resolves to today (the same resolver the dry-run cron and surveys use) and
 * how many of them have a push device (a browser or the iPhone app, once per person). Writes nothing and sends nothing: `sent` is always 0.
 * Same gate as saving one (composerGate write: admin / super user since Q-187, never while
 * viewing as). Counts only — no names, no emails.
 */
export async function POST(request: Request) {
  const { denied } = await composerGate(request, true);
  if (denied) return denied;
  const parsed = readComposer(await request.json().catch(() => null));
  if ('errors' in parsed) return NextResponse.json({ error: parsed.errors[0], errors: parsed.errors, code: 'bad_request' }, { status: 400 });
  const item = parsed.item;
  try {
    const db = createServerClient();
    const ids = await surveyAudienceIds(db, item.audienceType, item.audienceId, { orThrow: true }); // not read is not "0 people"
    let pushDevices = 0;
    if (item.push && ids.length) {
      const reach = await pushReach(ids);
      if (!reach) throw new Error('push devices could not be read');   // not known is not "no devices"
      pushDevices = reach.size;
    }
    const nextRuns = nextOccurrences({ ...item, enabled: true }, Date.now(), PREVIEW_RUNS);
    return NextResponse.json({
      dryRun: true, sent: 0, nextRuns, repeatLabelHe: repeatLabelHe(item.repeatDays),
      audience: ids.length, pushDevices, push: item.push, importance: item.importance,
    });
  } catch (err) {
    console.error('[api/admin/scheduled-composer/preview]', errorCode(err));
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}
