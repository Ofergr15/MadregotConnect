import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { hasRole } from '@/lib/auth/roles';
import { israelNow, israelToday } from '@/lib/utils';
import { loadWeekStory, loadWeekSummary, weekPictureLine } from '@/lib/week-story/server';
import { lastClosedWindow, summaryWindow } from '@/lib/week-story/summary';
import { storyWindow } from '@/lib/week-story/model';
import { storyGate } from '@/lib/stories/gate';
import { addDays } from '@/lib/notifications/approval';
import { isTheme, withMemberChoice, type Theme, type WorkoutPick } from '@/lib/week-story/layout';
import { isCalendarDate } from '@/lib/calendar-date';
import { weekChoiceOf, type WeekChoice } from '@/lib/week-choice';
import { readJsonObject } from '@/lib/api/parse-body';
import { readShareHidden } from '@/lib/share/mask-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/week-story[?athleteId=&at=YYYY-MM-DD]
 *
 * The caller's "השבוע שלך" while it is open (Saturday 12:00 → Sunday 20:00, Israel), or
 * `{ story: null }` — outside the window, or a week without a run. The admin may read
 * anybody's, and any Saturday's (`at`), to check it before it goes out.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const admin = caller.isSuperUser || hasRole(caller, 'admin');
  const q = new URL(request.url).searchParams;
  const athleteId = (admin && q.get('athleteId')) || caller.athleteId;
  if (!athleteId) return NextResponse.json({ story: null });
  if (q.get('mode') === 'share') return shareHidden(athleteId, q.get('from'), q.get('to'), q.get('run'));
  if (q.get('mode') === 'summary') return summary(athleteId, admin, q.get('at'), caller.athleteId === athleteId ? caller.athleteId : null, weekChoiceOf(request));
  let at = admin ? q.get('at') : null;
  // Testers see it any time (Ofer 10-24: "we said we'd open it to him so he can look"): outside
  // the Saturday 12:00 – Sunday 20:00 window, the week up to the latest Saturday, as it will read.
  if (!at && athleteId === caller.athleteId && !storyWindow(israelToday(), israelNow().hour)) {
    const gate = await storyGate('weekly', caller.athleteId, { isAdmin: admin }).catch(() => null);
    if (gate?.tester) {
      const t = israelToday(); const wd = new Date(`${t}T12:00:00Z`).getUTCDay();
      at = addDays(t, -((wd + 1) % 7));
    }
  }
  const today = at && isCalendarDate(at) ? at : israelToday();
  // A preview reads the week as of that Saturday's end.
  const hour = at ? 23 : israelNow().hour;
  try {
    const db = createServerClient();
    const story = await loadWeekStory(db, athleteId, today, hour, at ? new Date(`${today}T20:59:00Z`) : new Date());
    if (!story) return NextResponse.json({ story });
    if (story.more && viewingOwnOf(caller, athleteId)) {
      const { now, last } = story.more;
      story.more = { now: { ...now, sleep: null, rhr: null }, last: last && { ...last, sleep: null, rhr: null } };
    }
    // Last week's days too: the cards print this week against it. And the day after: the records are read into it.
    const shareHidden = await readShareHidden(db, athleteId, { from: addDays(story.window.weekStart, -7), to: addDays(story.window.weekEnd, 1) });
    return NextResponse.json({ story: { ...story, shareHidden } });
  } catch (err) {
    console.error('week-story read failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read the week' }, { status: 500 });
  }
}

/**
 * GET /api/week-story?mode=share&from=YYYY-MM-DD&to=YYYY-MM-DD[&athleteId=][&run=]  → { hidden: string[] }
 *
 * What the caller's own shared picture of those days leaves out (lib/share/mask.ts). The admin may
 * ask about anybody, as for the story itself, which carries the same list. With the switch `route_area_cut` on, also
 * `routeCut: true` and `route`, the line of the long run `run` as a picture may draw it now; no `route` = none.
 */
async function shareHidden(athleteId: string, from: string | null, to: string | null, run: string | null) {
  if (!from || !to || !isCalendarDate(from) || !isCalendarDate(to)) return NextResponse.json({ error: 'from and to must be YYYY-MM-DD' }, { status: 400 });
  const db = createServerClient();
  const [hidden, line] = await Promise.all([
    // The day after too, as the story's own list.
    readShareHidden(db, athleteId, { from, to: addDays(to, 1) }),
    // Not read: no line, never the whole one.
    weekPictureLine(db, athleteId, run).catch(() => ({ routeCut: true })),
  ]);
  return NextResponse.json({ hidden, ...line });
}

/**
 * GET /api/week-story?mode=summary[&athleteId=&at=YYYY-MM-DD]  → { summary } | { summary: null }
 *
 * The weekly summary card (lib/week-story/summary.ts): the activity week (Monday–Sunday),
 * shown from Sunday 19:00 through Monday, Israel time. Self only, like the story; the admin may
 * read anybody's and any week (`at` = a day in or after it). A story tester sees the last closed
 * week at any hour, as the story does, so the card can be checked before it opens.
 * `week=plan`: Sunday–Saturday, shown from Saturday 19:00 through Sunday.
 */
async function summary(athleteId: string, admin: boolean, atRaw: string | null, self: string | null, choice: WeekChoice) {
  const at = admin && atRaw && isCalendarDate(atRaw) ? atRaw : null;
  const today = israelToday();
  const hour = israelNow().hour;
  let w = at ? lastClosedWindow(at, 23, choice.startDay) : summaryWindow(today, hour, choice.startDay);
  if (!w && self) {
    const gate = await storyGate('weekly', self, { isAdmin: admin }).catch(() => null);
    if (gate?.tester || admin) w = lastClosedWindow(today, hour, choice.startDay);
  }
  if (!w) return NextResponse.json({ summary: null, ...choice.echo });
  try {
    return NextResponse.json({ summary: await loadWeekSummary(createServerClient(), athleteId, w), ...choice.echo });
  } catch (err) {
    console.error('week-summary read failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read the week' }, { status: 500 });
  }
}

/**
 * PATCH /api/week-story  { hidePack: boolean } | { workout: 'quality'|'long', weekEnd } | { theme: preset | '#rrggbb' }
 *
 * The member's own story choices, kept in notification_prefs.weekStory and merged so the
 * notification switches beside them stay as they are: the pack slide (Ofer, 2026-10-19:
 * "שלא חייב להשתמש בזה"), which of the week's workouts the slide shows, and the background.
 */
export async function PATCH(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete' }, { status: 400 });
  const body = (await readJsonObject(request)) as { hidePack?: unknown; workout?: unknown; weekEnd?: unknown; theme?: unknown; name?: unknown };
  const change: { hidePack?: boolean; workout?: WorkoutPick; weekEnd?: string; theme?: Theme; name?: string } = {};
  if ('hidePack' in body) {
    if (typeof body.hidePack !== 'boolean') return NextResponse.json({ error: 'hidePack must be true or false' }, { status: 400 });
    change.hidePack = body.hidePack;
  }
  if ('workout' in body) {
    if ((body.workout !== 'quality' && body.workout !== 'long') || typeof body.weekEnd !== 'string' || !isCalendarDate(body.weekEnd)) {
      return NextResponse.json({ error: 'workout must be quality|long with weekEnd' }, { status: 400 });
    }
    change.workout = body.workout; change.weekEnd = body.weekEnd;
  }
  if ('theme' in body) {
    if (!isTheme(body.theme)) return NextResponse.json({ error: 'theme must be a preset or #rrggbb' }, { status: 400 });
    change.theme = body.theme;
  }
  // The name the cards greet, the member's own (empty = the automatic one again).
  if ('name' in body) {
    if (typeof body.name !== 'string' || body.name.length > 40) return NextResponse.json({ error: 'name must be a short string' }, { status: 400 });
    change.name = body.name;
  }
  if (!Object.keys(change).length) return NextResponse.json({ error: 'nothing to change' }, { status: 400 });
  const db = createServerClient();
  const { data, error } = await db.from('athletes').select('notification_prefs').eq('id', caller.athleteId).maybeSingle();
  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  const prefs = ((data?.notification_prefs as Record<string, unknown> | null) || {});
  const weekStory = withMemberChoice(prefs.weekStory, change);
  if (change.hidePack !== undefined) weekStory.hidePack = change.hidePack;
  const { error: upErr } = await db.from('athletes').update({ notification_prefs: { ...prefs, weekStory } }).eq('id', caller.athleteId);
  if (upErr) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  return NextResponse.json({ ok: true, ...change });
}
