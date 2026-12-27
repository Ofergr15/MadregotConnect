import { after, NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { listParseJobs, runParseJob, startParseJob } from '@/lib/plan-builder/server';
import { badWeek, fail, staff } from '@/lib/plan-builder/route-helpers';
import { readableType, unreadableFile } from '@/lib/ai/media-type';

// The reply returns at once with a jobId; the Opus vision parse runs in `after()`, so a
// phone that sleeps loses nothing. The background run is still bounded by this ceiling —
// streaming the vision call (CLAUDE.md, "Known latent issue") is the follow-up that lifts it.
export const maxDuration = 300;
export const dynamic = 'force-dynamic';

/**
 * GET ?week=YYYY-MM-DD → { jobs: [{ id, status, stage, inputKind, elapsedSec, createdAt }] }, newest first. The signed-in coach's own
 * readings only: `queued` / `running`, and `done` / `failed` of the last 24 hours (a reading whose answer was lost). By id for the rest.
 */
export async function GET(req: NextRequest) {
  const { denied, me } = await staff(req);
  if (denied) return denied;
  try {
    const week = new URL(req.url).searchParams.get('week') ?? '';
    const bad = badWeek(week);
    if (bad) return bad;
    return NextResponse.json({ jobs: await listParseJobs(createServerClient(), week, me) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return fail(e, 'parse jobs list failed'); }
}

/**
 * POST { week, text?, image?(base64) } → 202 { jobId }. A sent imageMediaType is not used: the bytes say what the file is.
 * The same file while this coach's reading of it is running: that reading's jobId, and no second one.
 * 415 { code: 'unsupported_file' }: a file nobody can read; no reading was started.
 */
export async function POST(req: NextRequest) {
  const { denied, me } = await staff(req);
  if (denied) return denied;
  try {
    const { week, text, image } = await req.json();
    const bad = badWeek(String(week || ''));
    if (bad) return bad;
    if (!text && !image) return NextResponse.json({ error: 'text or image required' }, { status: 400 });
    const input = { text, imageBase64: image || undefined, imageMediaType: image ? readableType(String(image)) : undefined };
    const db = createServerClient();
    const { id, started } = await startParseJob(db, week, input, me);
    if (started) after(() => runParseJob(db, id, input, me, week));
    return NextResponse.json({ jobId: id }, { status: 202 });
  } catch (e) {
    const file = unreadableFile(e);
    if (file) return NextResponse.json({ error: file.message, code: file.code }, { status: file.status });
    return fail(e, 'parse job create failed');
  }
}
