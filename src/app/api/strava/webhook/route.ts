import { errorCode } from '@/lib/errors/swallowed';
import { after, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { runStravaSyncRequest } from '../sync-activities/route';
import { createSeenSet, eventKey, fromOurSubscription, webhookDecision, type StravaEvent } from '@/lib/strava/webhook-dedupe';
import {
  claimStravaEvent, cooldownKey, createCooldown, purgeOldStravaEvents, subscriptionMissingInProduction,
  syncCooldownMs, verifyStravaEvent, verifyTokenMatches, type EventStore,
} from '@/lib/strava/webhook-verify';
import { applyPrivacyEvent, createAskBudget } from '@/lib/strava/privacy-event';

// Task 95: idempotency keyed by the Strava activity id (lib/strava/webhook-dedupe.ts).
const seenEvents = createSeenSet();
// Keyed by Strava owner_id, per instance. A sync running on another instance isn't seen here, so
// that instance just syncs too: a duplicate costs a sync, never a duplicate run (the import
// upserts on the Strava id) and never a lost create.
const inflightOwners = new Set<string>();
const rerunOwners = new Set<string>();
const MAX_RERUNS = 3;
// Round 12 (#338): at most one webhook-triggered sync per owner per STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC
// (default 60 s) — per instance here, across instances via a claim row in strava_webhook_events.
const cooldown = createCooldown();
const askBudget = createAskBudget();
// And for the whole club: Strava allows about 100 calls per 15 minutes, which the syncs need too.
const clubAskBudget = createAskBudget(30, 15 * 60_000);
/** For tests. */
export function resetWebhookCooldown(): void { cooldown.reset(); askBudget.reset(); clubAskBudget.reset(); }

export const dynamic = 'force-dynamic';
// The ack is instant; the after() sync behind it is a whole athlete's Strava sync and
// was being cut off at 60 s (QA 24.11 Q24-4). Same ceiling as the sync route itself.
export const maxDuration = 300;

/**
 * GET /api/strava/webhook — Strava's one-time subscription verification
 * handshake. When registering a subscription, Strava GETs this URL with
 * hub.mode=subscribe, hub.verify_token=<ours>, and hub.challenge=<random>;
 * a matching verify_token must echo the challenge back for the subscription
 * to be created. See admin/strava/webhook-subscribe for the registration
 * call itself.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  // Constant-time compare; an empty or missing token never matches (round 12, from #284).
  if (mode === 'subscribe' && verifyTokenMatches(token, process.env.STRAVA_WEBHOOK_VERIFY_TOKEN)) {
    return NextResponse.json({ 'hub.challenge': challenge });
  }
  return NextResponse.json({ error: 'Verification failed' }, { status: 403 });
}

const ack = () => NextResponse.json({}, { status: 200 });

/**
 * POST /api/strava/webhook — real-time activity events from Strava (create/update/delete, or an
 * athlete deauthorizing). Runs the SAME sync (and its post-workout feedback nudge) the cron and
 * the app-open sync run, so a new run lands within seconds instead of hours.
 *
 * Every POST is answered `200 {}` before any DB read (Q29-5). The POST is unauthenticated —
 * Strava doesn't sign webhooks — and Strava athlete ids are public (profile URLs), so an answer
 * (or a latency) that depended on "is this owner_id one of ours" / "is this activity stored" was a
 * membership oracle. Lookups and decisions happen after the ack and are logged server-side only.
 *
 * Dedupe and the in-flight brake are keyed by the Strava `owner_id`, synchronously, so they need
 * no DB read: a retry is dropped, an `update` during a running sync is dropped (that sync never
 * rewrites a known row from an update), and a `create` during a running sync queues one more
 * pass after it instead of waiting for the next cron (~4 h at night).
 *
 * An `update` that changes who sees the run is never dropped by either (lib/strava/privacy-event.ts).
 */
export async function POST(request: Request) {
  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== 'object') return ack();
  // Production without a configured subscription id: refuse everything (still the same 200 {}).
  if (subscriptionMissingInProduction()) {
    console.warn('strava webhook: STRAVA_WEBHOOK_SUBSCRIPTION_ID unset in production, event refused');
    return ack();
  }
  if (!fromOurSubscription(payload)) {
    console.warn('strava webhook: foreign subscription_id, ignored');
    return ack();
  }
  // Strict shape (Strava's exact fields and types) + replay window; no DB read.
  const verified = verifyStravaEvent(payload);
  if (!verified.ok) {
    console.warn('strava webhook: refused,', verified.reason);
    return ack();
  }
  const event: StravaEvent = verified.event;
  if (webhookDecision(event, { firstTime: true, alreadyStored: false, inflight: false }) === 'ignore') return ack();

  const owner = String(event.owner_id);
  const key = eventKey(event);
  const firstTime = key ? seenEvents.firstTime(key) : true;
  if (firstTime && event.object_type === 'activity' && event.aspect_type === 'update' && event.private !== undefined) {
    after(() => privacyChanged(event, owner, key));
    return ack();
  }
  const decision = webhookDecision(event, { firstTime, alreadyStored: false, inflight: inflightOwners.has(owner) });
  if (decision === 'queue_rerun') rerunOwners.add(owner);
  if (decision !== 'sync') {
    console.info('strava webhook:', decision);
    return ack();
  }
  const coolMs = syncCooldownMs();
  if (!cooldown.take(owner, coolMs)) {
    console.info('strava webhook: skip_cooldown');
    return ack();
  }

  inflightOwners.add(owner);
  // After the ack, not before it: Strava wants the 200 within 2 s, and nothing about the answer
  // may depend on who the owner is. after() keeps the work alive within maxDuration.
  after(async () => {
    try {
      // Cross-instance: another instance (or a cold-started retry) may already have taken this
      // event, or this owner's cooldown slot. 'unknown' (table missing / insert failed) = go on.
      const store = createServerClient() as unknown as EventStore;
      if (key && (await claimStravaEvent(store, `event:${key}`)) === 'duplicate') { console.info('strava webhook: skip_retry (claimed)'); return; }
      if (coolMs > 0 && (await claimStravaEvent(store, cooldownKey(owner, coolMs))) === 'duplicate') { console.info('strava webhook: skip_cooldown (claimed)'); return; }
      void purgeOldStravaEvents(store);
      await syncOwner(event, owner);
    } catch (err) {
      console.error('Strava webhook sync failed:', errorCode(err));
    } finally {
      rerunOwners.delete(owner);
      inflightOwners.delete(owner);
    }
  });
  return ack();
}

async function syncOwner(event: StravaEvent, owner: string): Promise<void> {
  await processEvent(event);
  // A create that arrived while that pass ran: one more pass (bounded).
  for (let pass = 0; pass < MAX_RERUNS && rerunOwners.delete(owner); pass++) {
    await processEvent({ ...event, aspect_type: 'update' });
  }
}

/** Hide (or give back) one stored run now. A run we don't have yet is imported with its current mark. */
async function privacyChanged(event: StravaEvent, owner: string, key: string | null): Promise<void> {
  try {
    const db = createServerClient();
    if (key && (await claimStravaEvent(db as unknown as EventStore, `event:${key}`)) === 'duplicate') return;
    const result = await applyPrivacyEvent(
      db, { owner_id: event.owner_id!, object_id: event.object_id!, private: event.private! }, () => askBudget.take(owner) && clubAskBudget.take('club'),
    );
    if (result !== 'not_stored') return;
    // The running sync may have listed the run before the change, and store it open: look again after it.
    if (inflightOwners.has(owner)) { rerunOwners.add(owner); return; }
    if (!cooldown.take(owner, syncCooldownMs())) return;
    inflightOwners.add(owner);
    try { await syncOwner(event, owner); } finally { rerunOwners.delete(owner); inflightOwners.delete(owner); }
  } catch (err) {
    console.error('Strava privacy event failed, the next sync repeats it:', errorCode(err));
  }
}

/** Resolve the owner; skip a create already stored; else run that athlete's sync. */
async function processEvent(event: StravaEvent): Promise<void> {
  const supabase = createServerClient();
  const { data: athlete, error } = await supabase
    .from('athletes')
    .select('id')
    .eq('strava_athlete_id', event.owner_id)
    .maybeSingle();
  if (error) throw new Error(`athlete lookup failed: ${error.message}`);
  if (!athlete) return;
  if (event.aspect_type === 'create' && event.object_id) {
    try {
      const { data: row } = await supabase
        .from('athlete_activities')
        .select('id')
        .eq('athlete_id', athlete.id)
        .eq('strava_activity_id', event.object_id)
        .limit(1)
        .maybeSingle();
      if (row) { console.info('strava webhook: skip_stored'); return; }
    } catch {
      // can't tell → sync; the import upserts on the Strava id
    }
  }
  // Mirrors the direct-import pattern cron/sync/route.ts uses for the Garmin sync: call the sync
  // body, not the HTTP handler (whose self-or-staff gate a synthetic request can't satisfy).
  await runStravaSyncRequest(new Request('http://internal/strava-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ athleteId: athlete.id }),
  }));
}
