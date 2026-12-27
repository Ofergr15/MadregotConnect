'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiHeaders } from '@/lib/api';
import { ScheduledTest } from './ScheduledTest';
import { AskOtherTimeSheet } from './AskOtherTimeSheet';
import type { TestInvitation } from '@/lib/academy/testInvite';
import { SaveFailed } from '@/components/ui';

/**
 * The scheduled test on the trainee's real screen.
 *
 * `ScheduledTest` has existed behind a preview route since it was built: a state machine with
 * seven states, a slot picker and two reminders, reachable by nobody. The coach could create an
 * invitation (`POST /api/academy/test-invitation`) and the trainee had no screen to answer it
 * on, which made the whole feature a write with no reader.
 *
 * ── WHERE IT SITS, AND WHY THAT IS ABOVE THE GRAPH ────────────────────────────────────────
 *
 * Top of the `טסט סף` section, above the improvement chart and the entry form. The chart is
 * history and the form is for a test already run; this is the only part of that section that
 * asks the trainee for something, and the ask has a date on it. Under the chart it would be a
 * thing to scroll to, which for a once-every-few-months appointment means a thing nobody sees.
 *
 * ── SILENT WHEN THERE IS NOTHING ──────────────────────────────────────────────────────────
 *
 * No invitation, table not migrated, request failed: render nothing. Same rule `MyTest` uses,
 * and for the same reason — this sits inside somebody's weekly screen, and an error card about
 * a feature most trainees have never been part of is worse than an absence. The one thing that
 * must never happen is an empty "your test" heading over nothing, which is why the heading
 * belongs to the parent and the parent is told whether there is anything to head.
 *
 * ── THE CLOCK IS READ ONCE PER LOAD ───────────────────────────────────────────────────────
 *
 * `now` is state, not `new Date()` inline: every state boundary in `inviteState` is a
 * comparison against it, and a component that re-reads the clock on every render can show
 * `confirmed` and `overdue` in the same paint if a re-render straddles midnight.
 *
 * ── AND SILENT ONCE A RESULT IS WAITING ───────────────────────────────────────────────────
 *
 * There are two ways this card stops: approval and submission, and only the first closes the
 * invitation. Approving a result writes `academy_test_invitations.test_id` and `done`
 * (`settle-invitation-server.ts`), so the row leaves `OPEN` and the fetch returns null — nothing
 * to render, nothing to decide here.
 *
 * The window between the two is the one that needs this component's help. A submitted result
 * cannot settle the invitation, because `done` claims a measurement exists and nobody has looked
 * at this number yet — so the appointment stays open and the card would go on asking for a result
 * that has already been sent, directly beside `MyTest`'s own `WaitingCard` saying it was sent.
 * Two cards, one screen, opposite instructions. So the route hands back `submittedAt` — computed
 * with the settle's own rule, so it is set for exactly the submissions approval will close — and
 * this card stands down and reports itself invisible, leaving the waiting card to speak alone.
 */
export function MyInvitation({
  athleteId,
  watchConnected,
  onVisible,
  onInvitation,
  resultJustSent,
  coachName = null,
}: {
  athleteId: string;
  /** The trainee's coach, named in "what happens after" (ScheduledTest). */
  coachName?: string | null;
  /** Whether a watch is linked — changes what the trainee has to do after the run. */
  watchConnected?: boolean;
  /** Tells the parent whether anything rendered, so it can drop text this screen replaces. */
  onVisible?: (visible: boolean) => void;
  /** The open invitation itself (or null), for the "next test" tile further down the home. */
  onInvitation?: (invitation: TestInvitation | null) => void;
  /**
   * A result was just saved further down this screen — the same fact `submittedAt` carries, known
   * one round trip earlier.
   *
   * Set by the parent rather than re-fetched, because there is nothing to ask: the save returned
   * 200, so a submission for this person exists now. Re-reading the route would produce the same
   * answer a moment later and the wrong one in between — and that moment, the second after
   * tapping save, is the one the trainee is certainly looking at. Only the coach's approval closes
   * the invitation, so without this the card goes on asking for a result already sent, directly
   * above the `WaitingCard` that says it was.
   */
  resultJustSent?: boolean;
}) {
  const [invitation, setInvitation] = useState<TestInvitation | null>(null);
  /** Set while a result for this invitation is sitting in the coach's approval queue. */
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [now, setNow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  /** The last answer was not saved. The coach does not know about it, so the trainee has to. */
  const [failed, setFailed] = useState(false);

  /** `keep`: after an answer that failed, a second failed read must not take the invitation off the screen. */
  const load = useCallback(async (keep = false) => {
    try {
      const res = await fetch(
        `/api/academy/test-invitation?athleteId=${encodeURIComponent(athleteId)}`,
        { headers: await apiHeaders() },
      );
      const data = await res.json().catch(() => ({}));
      if (keep && !res.ok) return;
      setInvitation(res.ok && data?.invitation ? (data.invitation as TestInvitation) : null);
      setSubmittedAt(res.ok && typeof data?.submittedAt === 'string' ? data.submittedAt : null);
      setNow(new Date().toISOString());
    } catch {
      if (keep) return;
      setInvitation(null);
      setSubmittedAt(null);
    }
  }, [athleteId]);

  useEffect(() => { void load(); }, [load]);

  const answer = useCallback(async (body: Record<string, unknown>) => {
    if (!invitation) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch('/api/academy/test-invitation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(await apiHeaders()) },
        body: JSON.stringify({ id: invitation.id, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      // Re-read from the response rather than patching local state optimistically: the route
      // refuses a slot that was never offered and one that has just gone by, and a screen that
      // says `מאושר` after a 400 is a trainee who believes they have an appointment.
      if (res.ok && data?.invitation) {
        setInvitation(data.invitation as TestInvitation);
        setNow(new Date().toISOString());
        setAsking(false);
      } else {
        setFailed(true);
        await load(true);
      }
    } catch {
      setFailed(true);
      await load(true);
    } finally {
      setBusy(false);
    }
  }, [invitation, load]);

  // Either way of knowing a result is waiting silences this card: the route's `submittedAt` on
  // load, and the parent's flag for the save that has just happened.
  //
  // And it counts as "nothing to show" for the parent too, not just for the render: the heading
  // and the closing explainer are suppressed on the strength of that flag, and a heading over a
  // card that returned null is the one thing the header block says must never happen.
  const waiting = !!submittedAt || !!resultJustSent;
  const visible = !!invitation && !!now && !waiting;
  useEffect(() => { onVisible?.(visible); }, [visible, onVisible]);
  useEffect(() => { onInvitation?.(invitation); }, [invitation, onInvitation]);

  if (!invitation || !now || waiting) return null;

  return (
    <>
      <ScheduledTest
        invitation={invitation}
        now={now}
        watchConnected={watchConnected}
        coachName={coachName}
        busy={busy}
        onConfirm={slot => { void answer({ action: 'confirm', slot }); }}
        onAskOther={() => { setFailed(false); setAsking(true); }}
      />
      {failed && !asking && <SaveFailed className="mt-2 text-center" />}
      <AskOtherTimeSheet
        open={asking}
        onOpenChange={setAsking}
        busy={busy}
        failed={failed}
        onSend={note => { void answer({ action: 'other', note }); }}
      />
    </>
  );
}
