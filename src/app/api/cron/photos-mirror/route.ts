import { errorCode } from '@/lib/errors/swallowed';
import { monitorCron } from '@/lib/sentry/cron';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { mirrorBatch, warmMirrorCache } from '@/lib/photos/mirror';
import { fillVideoTimes } from '@/lib/photos/video-time';
import { listVideoFolders, rebuildLibrary, signedVideoUrl } from '@/lib/photos/drive-browse';
import { checkMuxBudget, FREE_DELIVERY_MINUTES, muxConfigured, orderForCopies, readWantedFolders, syncMuxCopies } from '@/lib/photos/mux';
import { sendConfirmedAlert, verifyPendingAlerts } from '@/lib/notifications/confirmed-alert';
import { videoBudgetCopy } from '@/lib/notifications/copy';
import { revalidateTag } from 'next/cache';
import { listFolderPhotos, listPhotoFolders } from '@/lib/photos/drive-browse';
import { recordMirrorRun } from '@/lib/photos/status';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * GET /api/cron/photos-mirror — copies the next batch of club photos from Drive into
 * our storage (lib/photos/mirror.ts). Off until app_settings `photos_mirror` = 'on':
 * the first full copy is a few GB and is meant to land in the database the app runs
 * on after the Frankfurt move, not to be copied across in the move's window.
 * Secured with CRON_SECRET like the other crons.
 */
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request);
  if (denied) return denied;
  const { data } = await createServerClient().from('app_settings').select('value').eq('key', 'photos_mirror').maybeSingle();
  if (data?.value !== 'on') return NextResponse.json({ enabled: false });
  try {
    // When each video was shot (lib/photos/video-time), first: the order of a folder waits
    // on it. A minute a run; the listing is rebuilt when something was found.
    const times = await fillVideoTimes(Date.now() + 45_000).catch((err) => { console.warn('[cron/photos-mirror] times failed', errorCode(err)); return null; });
    // The listing, rebuilt here every run and stored (lib/photos/drive-browse) — the only
    // place it is built: a request only reads it. With the shot times just found in it.
    const listing = await rebuildLibrary().catch((err) => { console.warn('[cron/photos-mirror] listing failed', errorCode(err)); return null; });
    // The viewing copies at Mux (lib/photos/mux): newest videos first, a few per run.
    let copies: Awaited<ReturnType<typeof syncMuxCopies>> | null = null;
    if (muxConfigured()) {
      try {
        const origin = process.env.NEXT_PUBLIC_APP_URL || 'https://www.madregot.app';
        // The folders people opened first, then the newest; in each, the newest video first.
        const list = orderForCopies((await listVideoFolders()) ?? [], await readWantedFolders().catch(() => [])).flatMap((f) => [...f.videos].reverse());
        copies = await syncMuxCopies(list.map((v) => ({ id: v.id, ms: v.ms, src: () => { const u = signedVideoUrl(v.id); return u ? `${origin}${u}` : null; } })), Date.now() + 70_000);
        if (copies.ready) revalidateTag('mux-assets', { expire: 0 });
      } catch (err) { console.warn('[cron/photos-mirror] mux failed', errorCode(err)); }
      // The budget guard: told once at each stage, to the admins and Ofer — and checked
      // that a phone showed it (lib/notifications/confirmed-alert; else an email says so).
      try {
        const budget = await checkMuxBudget();
        if (budget?.stop) revalidateTag('mux-assets', { expire: 0 });
        if (budget?.warn || budget?.stop || budget?.first) {
          const stage = budget.stop ? 'stop' : budget.warn ? 'warn' : 'on';
          await sendConfirmedAlert({
            kind: 'video_budget', url: '/dashboard/photos', tag: `video-budget-${stage}`, category: 'management',
            // 50% and 80% by email too (Ofer, 10-23), to the same people, Madregot's own address included.
            email: stage !== 'on',
            copy: (locale) => videoBudgetCopy(locale, { stage, used: budget.minutes, free: FREE_DELIVERY_MINUTES }),
          });
        }
        if (budget) console.log('[cron/photos-mirror] video budget', budget);
      } catch (err) { console.warn('[cron/photos-mirror] budget failed', errorCode(err)); }
    }
    // Every run: were the alerts sent a few minutes ago seen on a phone?
    {
      const checked = await verifyPendingAlerts().catch((err) => { console.warn('[cron/photos-mirror] alert check failed', errorCode(err)); return []; });
      if (checked.length) console.log('[cron/photos-mirror] alert receipts', checked);
    }
    // Leave room under maxDuration for the manifest write and the reply.
    const result = await mirrorBatch(Date.now() + 75_000);
    // Then every folder's links ahead of the first person to open it (lib/photos/mirror.ts).
    let warmed = 0;
    try {
      const folders = (await listPhotoFolders()) ?? [];
      const ids = await Promise.all(folders.map((f) => listFolderPhotos(f.id).then((r) => (r ? r.photos.map((p) => p.id) : [])).catch(() => [] as string[])));
      warmed = await warmMirrorCache([folders.flatMap((f) => f.covers), ...ids.filter((x) => x.length)], Date.now() + 60_000);
    } catch (err) { console.warn('[cron/photos-mirror] warm failed', errorCode(err)); }
    console.log('[cron/photos-mirror]', { ...result, warmed, times, copies, listing });
    // What the staff status shows (lib/photos/status, #101): when it last ran and what it did.
    await recordMirrorRun(createServerClient(), { at: new Date().toISOString(), ok: true, ...result, warmed });
    return NextResponse.json({ ...result, warmed, times, copies });
  } catch (error) {
    console.error('[cron/photos-mirror] failed', errorCode(error));
    await recordMirrorRun(createServerClient(), { at: new Date().toISOString(), ok: false, error: 'run failed' });
    return NextResponse.json(internalErrorBody('Internal error'), { status: 500 });
  }
}

export const GET = monitorCron('/api/cron/photos-mirror', run);
