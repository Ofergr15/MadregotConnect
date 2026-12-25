import type { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete, pushReach } from '@/lib/push';
import { entryGapsCopy, snapshotRowCopy } from '@/lib/notifications/copy';
import { computeSetupState } from '@/lib/onboarding/setup-tasks';
import { snapshotRows } from '@/lib/onboarding/setup-snapshot';
import { KIT_SIZE_COLUMNS_100, kitSizeSetupInput } from '@/lib/kit-sizes';
import { realEmail } from '@/lib/admin/entry-queue';
import { notifyEntryNudge } from '@/lib/email';

// The entry reminder (push first, email when there is no device to push to), moved out of
// POST /api/admin/entry-queue/nudge so POST /api/admin/joiners/remind sends the very same thing.
// The why of every branch is in that route's header.

const SETUP_COLUMNS =
  'garmin_auth:has_garmin, strava_auth:has_strava, data_source, avatar_url, phone, birth_date, gender, shirt_size, shoe_size, group_id, active_shoe_id';

/** One reminder. Shared so bulk and single can never drift into two behaviours. */
export async function nudgeOne(
  supabase: ReturnType<typeof createServerClient>,
  caller: { athleteId?: string | null },
  athleteId: string,
): Promise<{ found: boolean; reachable: boolean; emailed: boolean; gaps: string[] }> {
  // 100's kit sizes are asked for separately, because this is the one read here
  // with no not-yet-migrated fallback of its own: a missing column would fail the
  // whole nudge, and a nudge is the thing that TELLS a member to fill these in.
  let { data: athlete } = await supabase
    .from('athletes')
    .select(`id, name, email, last_seen_at, invite_token, ${SETUP_COLUMNS}, ${KIT_SIZE_COLUMNS_100}`)
    .eq('id', athleteId)
    .maybeSingle();
  if (!athlete) {
    ({ data: athlete } = await supabase
      .from('athletes')
      .select(`id, name, email, last_seen_at, invite_token, ${SETUP_COLUMNS}`)
      .eq('id', athleteId)
      .maybeSingle());
  }
  if (!athlete) return { found: false, reachable: false, emailed: false, gaps: [] };

  // Do they have a device to push to at all, a browser or the iPhone app (the same choice a send makes)?
  // Not read is not "no device": then nothing is sent, or somebody would get a push and a mail. Without one this is an
  // inbox-only row, and saying so is the point — otherwise the admin taps a
  // button, sees a tick and believes somebody's phone lit up.
  const reach = await pushReach([athleteId]);
  if (!reach) throw new Error('push devices could not be read');
  let reachable = reach.has(athleteId);

  // Recomputed here rather than taken from the request: the message names things
  // about a member, so what it names has to come from the row, not from whatever
  // a client posted. Same rule as memberGaps — never landed inside the app is the
  // only gap worth mentioning to somebody who cannot get in.
  const setupWith = (devices: boolean) => computeSetupState({
    hasGarminAuth: !!athlete.garmin_auth,
    hasStravaAuth: !!athlete.strava_auth,
    dataSource: (athlete.data_source as string) || null,
    avatarUrl: (athlete.avatar_url as string) || null,
    phone: (athlete.phone as string) || null,
    birthDate: (athlete.birth_date as string) || null,
    gender: (athlete.gender as string) || null,
    shirtSize: (athlete.shirt_size as string) || null,
    ...kitSizeSetupInput(athlete as unknown as Record<string, unknown>),
    shoeSize: (athlete.shoe_size as string) || null,
    pushSubscriptions: devices ? 1 : 0,
    groupName: athlete.group_id ? 'set' : null,
    hasActiveShoe: !!athlete.active_shoe_id,
  });
  let setup = setupWith(reachable);
  const gaps = athlete.last_seen_at
    ? setup.tasks
        .filter((t) => !t.done)
        // 'notifications' is unlistable BY a notification: the only way this send
        // arrives is a device existing, which is the task itself. Naming it
        // would tell somebody to turn on the thing they are currently reading.
        .filter((t) => t.key !== 'notifications')
        .map((t) => t.key as string)
    : ['login'];

  const push = await notifyAthlete({
    athleteId,
    kind: 'entry_nudge',
    actorAthleteId: caller.athleteId || undefined,
    copy: (locale) => entryGapsCopy(locale, { name: athlete.name as string, gaps }),
    // Straight to the checklist, not /dashboard: the tap should land on the thing
    // the notification is about.
    url: '/dashboard/profile',
    tag: 'entry-nudge',
    // No category. Muting "come and finish signing up" is not a setting anybody
    // asked for, and this is at most a handful of sends a month.
  });

  // The email is a FALLBACK, not a second copy: somebody whose phone lit up does
  // not also need an inbox nudge about it, and two channels for one prod is how a
  // reminder starts reading as spam. So it goes out only when there was no
  // device to push to, or every device there is certainly did not take it (the app was
  // deleted). A phone with notifications off can't be told apart: Apple takes the push. No clear answer = it may have arrived: no mail.
  //
  // Never throws (lib/email/send.ts rule 2) and the push is already away, so a
  // Resend outage can only make this `false`.
  if (reachable && push.subscriptions > 0 && push.delivered === 0 && !push.unsure) {
    reachable = false;
    setup = setupWith(false); // the mail says that notifications are still to be turned on
  }
  let emailed = false;
  const address = realEmail(athlete.email as string | null);
  if (!reachable && address) {
    const result = await notifyEntryNudge({
      email: address,
      name: athlete.name as string,
      gaps,
      athleteId,
      // Somebody who never got in gets their own link and the steps, not the generic sign-in.
      token: (athlete as { invite_token?: string | null }).invite_token ?? null,
      placed: !!athlete.group_id,
      // The same marked checklist the snapshot mail draws, from the state that was
      // computed above anyway. Note this list DOES include 'notifications', which
      // `gaps` deliberately drops: a push cannot ask you to turn on push, but this
      // is the inbox — and the only way this mail is being sent at all is that
      // there was no device, which makes it the truest row in the list.
      setup: {
        doneCount: setup.doneCount,
        total: setup.totalCount,
        rows: snapshotRows(setup).map((row) => ({ ...snapshotRowCopy('he', row), done: row.done })),
      },
    });
    emailed = result.ok;
  }

  return { found: true, reachable, emailed, gaps };
}
