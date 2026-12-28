import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { nudgeOne } from '@/lib/admin/entry-nudge';
import { remindedMembers } from '@/lib/onboarding/in-progress-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/admin/entry-queue/nudge  { athleteId }
//
// The one action the entry queue was missing: a reminder for somebody who was
// approved and never came in. Nothing is holding them out — they just never
// arrived, or arrived and stopped short of connecting a watch — and there was no
// way at all to reach them from the app. That is the quietest way to lose a member.
//
// Push FIRST, then email for anybody with no device to push to (a browser or the iPhone app).
//
// This was push-only until 2026-09-13, on the stated grounds that "half the club
// signed in through Strava and has no real address, so mail would reach the wrong
// half of exactly this group". Measured against the live roster, that premise was
// false: of 23 active members, 9 had no push subscription and **all 9 had a real
// address** — nobody had neither. So the one reminder the app has for a member who
// never arrived was undeliverable to precisely the people it was written for.
//
// `realEmail()` is what keeps the old concern handled: a Strava-only sign-in has
// `strava_<id>@strava.madregot.local`, which is not an address, and that row gets
// the push path and nothing else.
//
// Approver-gated rather than merely staff-gated. It is an unsolicited notification
// to a named person, and the same people who may let somebody in are the people who
// may prod them.
//
// Once a day (Israel day), the same rule and the same logs as POST /api/admin/joiners/remind. Somebody already
// reminded today is not reminded again, and that is not an error: the answer says how today's reminder went
// (`reachable` / `emailed`, which every app version already shows) and adds `alreadyToday: true`.
// ═════════════════════════════════════════════════════════════════════════════

// A bulk call is the same reminder N times, so it is capped: the club is 28 people
// and anything past this is a mistake, not a bigger club.
const MAX_BULK = 60;

export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    if (!caller.canApprove) {
      return NextResponse.json({ error: 'Not authorized.' }, { status: 403 });
    }

    const { athleteId, athleteIds } = (await request.json().catch(() => ({}))) as {
      athleteId?: string;
      athleteIds?: string[];
    };

    // ── bulk: "remind everybody who hasn't finished" ──────────────────────────
    // One request per person still, just not one round trip per person from a phone
    // on the touchline. Sequential on purpose — these are push sends to a shared
    // provider, and 23 at once buys nothing but rate limits.
    if (Array.isArray(athleteIds)) {
      const ids = [...new Set(athleteIds.filter(Boolean))].slice(0, MAX_BULK);
      if (!ids.length) return NextResponse.json({ error: 'athleteIds is empty' }, { status: 400 });

      const supabase = createServerClient();
      const results: Record<string, 'sent' | 'emailed' | 'unreachable' | 'failed'> = {};
      const already = await remindedMembers(supabase, ids);
      for (const id of ids) {
        const how = already.get(id);
        if (how) { results[id] = how === 'mail' ? 'emailed' : 'sent'; continue; }
        try {
          const one = await nudgeOne(supabase, caller, id);
          // Four outcomes, not three, because "sent 18" would hide which channel
          // carried it — and an email nudge lands hours later than a push does.
          results[id] = !one.found
            ? 'failed'
            : one.reachable
              ? 'sent'
              : one.emailed
                ? 'emailed'
                : 'unreachable';
        } catch (err) {
          console.error('Bulk nudge failed for', id, errorCode(err));
          results[id] = 'failed';
        }
      }
      // What this call did: somebody reminded earlier today is in `alreadyToday`, not in the counts.
      const tally = (value: string) => Object.entries(results).filter(([id, r]) => r === value && !already.has(id)).length;
      return NextResponse.json({
        ok: true,
        results,
        sent: tally('sent'),
        emailed: tally('emailed'),
        unreachable: tally('unreachable'),
        failed: tally('failed'),
        ...(already.size ? { alreadyToday: [...already.keys()] } : {}),
      });
    }

    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

    const db = createServerClient();
    const how = (await remindedMembers(db, [athleteId])).get(athleteId);
    if (how) return NextResponse.json({ ok: true, alreadyToday: true, reachable: how === 'push', emailed: how === 'mail', gaps: [] });
    const one = await nudgeOne(db, caller, athleteId);
    if (!one.found) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    return NextResponse.json({ ok: true, reachable: one.reachable, emailed: one.emailed, gaps: one.gaps });
  } catch (err) {
    console.error('Failed to nudge:', errorCode(err));
    return NextResponse.json({ error: 'Failed to send the reminder' }, { status: 500 });
  }
}
