// ── Ghost endpoints a working sibling exposes ────────────────────────────────────
//
// Every push goes to all of an athlete's endpoints at once, so when one of them
// confirms a display (/api/push/receipt writes `last_success_at`) and another has
// confirmed nothing in the SIBLING_SILENT_DAYS before that, the silent one is not
// reaching anything — Apple keeps answering 201 for it forever.
//
// This used to be checked only when a device registered (/api/push/subscribe), and
// only against that device's own last display. A device that registers before it
// has displayed anything — the usual case, a fresh install — never triggers it, so
// the ghost it replaced stayed until the 30-day sweep: feedback #98 (detector
// push_orphan), and the same athlete again on Oct 7 → Oct 11. The send path now
// applies the same rule, anchored on the athlete's freshest confirmed display.

export const SIBLING_SILENT_DAYS = 3;

export interface SubHealth {
  id: string;
  athlete_id: string;
  created_at: string;
  last_success_at: string | null;
}

/** Ids of endpoints a sibling proves dead. Nothing for an athlete none of whose devices ever confirmed. */
export function siblingGhosts(rows: SubHealth[]): string[] {
  const byAthlete = new Map<string, SubHealth[]>();
  for (const r of rows) byAthlete.set(r.athlete_id, [...(byAthlete.get(r.athlete_id) ?? []), r]);
  const out: string[] = [];
  for (const subs of byAthlete.values()) {
    const seen = Math.max(...subs.map((s) => (s.last_success_at ? Date.parse(s.last_success_at) : NaN)).filter(Number.isFinite));
    if (!Number.isFinite(seen)) continue;
    const quiet = seen - SIBLING_SILENT_DAYS * 86_400_000;
    for (const s of subs) {
      const created = Date.parse(s.created_at);
      const last = s.last_success_at ? Date.parse(s.last_success_at) : NaN;
      // Old enough to have been sent what the live sibling showed, and showed none of it.
      if (created < quiet && !(last >= quiet)) out.push(s.id);
    }
  }
  return out;
}

// ── One notification per phone ──────────────────────────────────────────────────
//
// iOS gives every home-screen install its own push subscription — the app added twice,
// or the club app beside the admin app (a second host) signed in to the same account —
// and each install shows its own copy of every push. Ofer, 2026-10-16: "I get several
// notifications for every action"; his account had two LIVE endpoints, both iPhone iOS
// 18.7, both confirming the same push at 13:16, and pushes reaching 2–4 endpoints.
//
// Same athlete + same user agent + more than one live endpoint = one phone. Only the
// one that confirmed most recently is sent to. If even that one has shown nothing for
// ONE_PER_PHONE_FRESH_DAYS, all of them are sent to again, so a dead pick can never
// silence the phone — whichever install is alive confirms and becomes the pick.

export const ONE_PER_PHONE_FRESH_DAYS = 3;

export interface SubDevice extends SubHealth {
  user_agent: string | null;
}

/** Ids not to send to: the other installs on a phone whose freshest install is known alive. */
export function duplicateInstalls(rows: SubDevice[], now: number = Date.now()): string[] {
  const groups = new Map<string, SubDevice[]>();
  for (const r of rows) {
    if (!r.user_agent) continue;
    const key = `${r.athlete_id}|${r.user_agent}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const fresh = now - ONE_PER_PHONE_FRESH_DAYS * 86_400_000;
  const skip: string[] = [];
  for (const subs of groups.values()) {
    if (subs.length < 2) continue;
    const ranked = subs
      .filter((s) => s.last_success_at)
      .sort((a, b) => Date.parse(b.last_success_at!) - Date.parse(a.last_success_at!));
    const keep = ranked[0];
    if (!keep || Date.parse(keep.last_success_at!) < fresh) continue;
    for (const s of subs) if (s.id !== keep.id) skip.push(s.id);
  }
  return skip;
}

/** The app registers again at least once a week while it is opened. Not heard of for longer = it may be gone from the phone. */
export const APP_FRESH_DAYS = 10;

/**
 * The website's own subscriptions on an iPhone, for whoever also has the iPhone app: the app gets the push, and the website on
 * the home screen of the same phone would show it a second time (the two run side by side since 1.1.2027). Skipped for this
 * send, never deleted. Apple goes on accepting pushes for a while after an app is removed, so only an app that was heard of in
 * the last APP_FRESH_DAYS counts: after that the website gets them again. Android and computers are never touched.
 */
export function websiteBesideIphoneApp(
  web: Array<Pick<SubDevice, 'id' | 'athlete_id' | 'user_agent'>>,
  apps: Array<{ athlete_id: string; last_seen_at: string | null }>,
  now: number = Date.now(),
): string[] {
  const since = now - APP_FRESH_DAYS * 86_400_000;
  const withApp = new Set(apps.filter((a) => a.last_seen_at && Date.parse(a.last_seen_at) >= since).map((a) => a.athlete_id));
  return web.filter((r) => withApp.has(r.athlete_id) && /\biPhone\b/.test(r.user_agent ?? '')).map((r) => r.id);
}

// ── Club-wide sweep of endpoints that take pushes and show none (R22 G1) ───────────
//
// Feedback 196,195,194,191,157,154,151 (detector push_orphan): both prunes above only run for an
// athlete who still has a LIVE device (a sibling confirms, or the athlete re-registers). An
// athlete whose only endpoint died (PWA removed, phone replaced, permission revoked) keeps it
// forever: every push to it is accepted with a 201 and shows nothing, and the nightly detector
// reports it again and again.
//
// The rule is evidence, not inactivity (see push/subscribe on why inactivity is the wrong key):
// registered over SWEEP_STALE_DAYS ago, no confirmed display in that window, AND at least
// SWEEP_MIN_SENT pushes accepted for it in the window with none of them shown. An endpoint
// nothing was sent to is kept. Nothing is pruned while no endpoint in the club confirmed a
// display in SIBLING_SILENT_DAYS (an outage of receipts, not dead phones), nor when
// push_deliveries cannot be read. A live phone pruned by mistake re-registers on its next app
// open (ensurePushSubscription, daily, no prompt).

export const SWEEP_STALE_DAYS = 30;
export const SWEEP_MIN_SENT = 3;

type SweepDb = { from: (table: string) => any };

export async function sweepSilentEndpoints(
  supabase: SweepDb,
  now: number = Date.now(),
): Promise<{ pruned: number; skipped?: 'no_live_receipts' | 'read_failed' }> {
  const { data: subs, error } = await supabase
    .from('push_subscriptions').select('id, athlete_id, created_at, last_success_at');
  if (error || !subs) return { pruned: 0, skipped: 'read_failed' };
  const rows = subs as SubHealth[];
  const live = now - SIBLING_SILENT_DAYS * 86_400_000;
  if (!rows.some((r) => r.last_success_at && Date.parse(r.last_success_at) >= live)) {
    return { pruned: 0, skipped: 'no_live_receipts' };
  }
  const cutoff = now - SWEEP_STALE_DAYS * 86_400_000;
  const candidates = rows
    .filter((r) => Date.parse(r.created_at) < cutoff && !(r.last_success_at && Date.parse(r.last_success_at) >= cutoff))
    .map((r) => r.id);
  if (candidates.length === 0) return { pruned: 0 };

  const { data: sent, error: sentErr } = await supabase
    .from('push_deliveries').select('subscription_id, shown_at')
    .in('subscription_id', candidates).eq('accepted', true)
    .gte('sent_at', new Date(cutoff).toISOString());
  if (sentErr || !sent) return { pruned: 0, skipped: 'read_failed' };
  const tally = new Map<string, { sent: number; shown: number }>();
  for (const d of sent as Array<{ subscription_id: string | null; shown_at: string | null }>) {
    if (!d.subscription_id) continue;
    const t = tally.get(d.subscription_id) ?? { sent: 0, shown: 0 };
    t.sent += 1;
    if (d.shown_at) t.shown += 1;
    tally.set(d.subscription_id, t);
  }
  const dead = candidates.filter((id) => {
    const t = tally.get(id);
    return !!t && t.sent >= SWEEP_MIN_SENT && t.shown === 0;
  });
  if (dead.length === 0) return { pruned: 0 };
  const { error: delErr } = await supabase.from('push_subscriptions').delete().in('id', dead);
  if (delErr) return { pruned: 0, skipped: 'read_failed' };
  return { pruned: dead.length };
}
