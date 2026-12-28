import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { israelNow, israelToday } from '@/lib/utils';
import { EVENING_OPEN } from '@/lib/whats-new/evening';
import {
  goalRaceBlock, lastWeekBlock, lastWeekWindow, nextSessionBlock, weekWatchBlock,
  type RunRow, type WatchBody, type WeeklyBody,
} from '@/lib/feed/top';
import type { ReportActivity, WellnessNight } from '@/lib/reports/last-7-days';
import type { FeedHighlight } from '@/lib/feed/highlight';
import { errorCode } from '@/lib/errors/swallowed';
import { GET as weeklyGET } from '@/app/api/dashboard/weekly/route';
import { GET as myWatchGET } from '@/app/api/my-watch/route';
import { GET as highlightGET } from '@/app/api/feed/highlight/route';
import { GET as weekStoryGET } from '@/app/api/week-story/route';
import { GET as celebrationsGET } from '@/app/api/feed/celebrations/route';
import { GET as activitiesGET } from '@/app/api/activities/route';
import { GET as reminderConfigGET } from '@/app/api/reminder-config/route';
import { GET as storiesWeeklyGET } from '@/app/api/stories/weekly/route';
import { GET as wellnessGET } from '@/app/api/wellness/route';

export const dynamic = 'force-dynamic';

/**
 * GET /api/feed/top — everything the PWA feed draws above the run cards, in one call for
 * the native app (task 340). Contract: docs/contracts/feed-top.md.
 *
 *   { generatedAt, today, goalRace, nextSession, weekWatch, highlight, weekRecap, lastWeek, celebrations }
 *
 * Each block is the answer of the SAME route handler the PWA component calls
 * (/api/dashboard/weekly, /api/my-watch, /api/feed/highlight, /api/week-story,
 * /api/feed/celebrations, /api/activities?scope=self, /api/stories/weekly, /api/wellness),
 * invoked in-process with the caller's own headers — so each one runs its own gate and
 * its own privacy filtering exactly as it does for the PWA, and this route cannot widen
 * what any of them returns. The show/hide rules the components apply on the client are
 * lib/feed/top.ts. A block whose source fails is null, as the PWA card would hide.
 *
 * Gate: a verified member session (`requireSession`, like /api/feed). The athlete is
 * always the session's — there is no id parameter. A staff account with no athlete row
 * gets the club blocks (countdown, celebrations) and nulls for the personal ones.
 */
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const me = auth.user.athleteId;

  const now = new Date();
  const nowMs = now.getTime();
  const todayKey = israelToday(now);
  const { weekday, hour } = israelNow(now);
  const anchor = me ? lastWeekWindow(todayKey, weekday, hour) : null;
  // One self-only read covers both "is today's session done" and, in the window, the last
  // two weeks for the summary (the PWA asks twice: since=today, and since=15 days back).
  const since = anchor
    ? new Date(nowMs - (EVENING_OPEN ? 15 : 8) * 86_400_000).toISOString().slice(0, 10)
    : todayKey;

  const call = <T,>(handler: (r: Request) => Promise<Response>, path: string) =>
    inner<T>(handler, path, request);

  const [academyOnly, weekly, watch, highlight, story, celebrations, acts, reminder, gate, wellness] = await Promise.all([
    me ? readAcademyOnly(me) : Promise.resolve(false),
    me ? call<WeeklyBody>(weeklyGET, '/api/dashboard/weekly') : null,
    me ? call<WatchBody>(myWatchGET, '/api/my-watch') : null,
    call<{ highlight: FeedHighlight | null }>(highlightGET, '/api/feed/highlight'),
    call<{ story: unknown }>(weekStoryGET, '/api/week-story'),
    call<{ today: string; entries: unknown[]; club: unknown[] }>(celebrationsGET, '/api/feed/celebrations'),
    me
      ? call<{ activities?: Array<RunRow & ReportActivity> }>(
        activitiesGET,
        `/api/activities?${new URLSearchParams({ athleteId: me, scope: 'self', shape: 'list', since })}`,
      )
      : null,
    me ? call<{ config?: { teamDays?: number[] } }>(reminderConfigGET, '/api/reminder-config') : null,
    anchor ? call<{ allowed?: boolean; tester?: boolean; preview?: boolean }>(storiesWeeklyGET, '/api/stories/weekly') : null,
    anchor ? call<{ nights?: WellnessNight[] }>(wellnessGET, `/api/wellness?days=${EVENING_OPEN ? 16 : 9}`) : null,
  ]);

  const runs = acts?.activities ?? null;
  // The feed hides the club-plan cards from an academy-only trainee (no club week).
  const clubCards = !academyOnly;
  return NextResponse.json({
    generatedAt: now.toISOString(),
    today: todayKey,
    goalRace: goalRaceBlock(nowMs),
    nextSession: clubCards
      ? nextSessionBlock(weekly, runs ? runs.filter((r) => r.start_time.slice(0, 10) >= todayKey) : null, reminder?.config?.teamDays ?? null, todayKey, hour)
      : null,
    weekWatch: clubCards ? weekWatchBlock(watch, nowMs) : null,
    highlight: highlight?.highlight ?? null,
    weekRecap: !!story?.story,
    lastWeek: anchor && gate?.allowed === true && runs
      ? lastWeekBlock(anchor, runs, wellness?.nights ?? [], EVENING_OPEN, { tester: !!gate.tester, preview: !!gate.preview })
      : null,
    celebrations: celebrations ? { today: celebrations.today, entries: celebrations.entries, club: celebrations.club ?? [] } : null,
  });
}

/**
 * One of the PWA's own routes, run in-process with the caller's headers (bearer token,
 * view-as). Anything but a 2xx JSON body is null — that card is simply not drawn.
 */
async function inner<T>(handler: (r: Request) => Promise<Response>, path: string, outer: Request): Promise<T | null> {
  try {
    const res = await handler(new Request(new URL(path, outer.url), { headers: outer.headers }));
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (err) {
    console.error(`[feed/top] ${path} failed:`, errorCode(err));
    return null;
  }
}

/** /api/auth/me's `academyOnly`: an academy trainee with no club group. */
async function readAcademyOnly(athleteId: string): Promise<boolean> {
  try {
    const { data } = await createServerClient()
      .from('athletes').select('is_academy, group_id').eq('id', athleteId).maybeSingle();
    const row = data as { is_academy?: boolean | null; group_id?: string | null } | null;
    return !!row?.is_academy && row?.group_id == null;
  } catch {
    return false;
  }
}
