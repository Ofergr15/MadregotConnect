import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { notifyAthlete } from '@/lib/push';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { TRAINEE_V2_FOR_ALL } from '@/lib/trainee/flag';
import { testEntryUrl } from '@/lib/academy/deep-links';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { loadCompletion } from '@/lib/academy/completion-server';
import { TEST_REQUEST_KIND, testRequestCopy, whoToAsk, isBrandNew, type PriorRequest } from '@/lib/academy/test-request';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Sent side by side: each is a push fan-out plus an inbox row. */
const CONCURRENCY = 4;

/**
 * One plan-and-send at a time in this instance. The idempotency is read-then-write (the inbox row
 * IS the record), so two taps at once — the manager and a coach, or a retried request — both read
 * "nobody asked yet" and both send. Queued behind each other, the second reads the first's rows
 * and asks nobody. Two instances can still race; the window is one request long, and the cost is
 * a second push, not a wrong number.
 */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * POST /api/academy/completion/request — "לבקש מכולם למלא בעצמם": one in-app request (and its
 * push) to every trainee in the caller's list with no usable test, asking for their last test
 * from the card on their home. Idempotent: whoever was already asked since their newest test is
 * skipped (lib/academy/test-request.ts), so a second tap sends nothing twice.
 *
 * STAFF ONLY and scoped exactly like GET /api/academy/completion — a coach asks their own
 * trainees, never the academy. The body carries nothing: who is asked is the server's answer.
 * `notReached` = for how many of those asked no phone took the push. A phone that gave no answer is not counted.
 * A write, so view-as refuses it before it gets here.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    return await oneAtATime(() => planAndSend(request, caller));
  } catch (err) {
    console.error('POST /api/academy/completion/request error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to send' }, { status: 500 });
  }
}

type StaffCaller = Awaited<ReturnType<typeof requireStaffCaller>>['caller'];

async function planAndSend(request: Request, caller: StaffCaller) {
  const supabase = createServerClient();
  const visible = await visibleTraineeIds(caller, request, { orThrow: true });
  const payload = await loadCompletion(supabase, visible, israelToday());
  if ('error' in payload) return NextResponse.json({ error: 'Failed to read the roster' }, { status: 500 });

  const ids = payload.rows.map(r => r.athleteId);
  const prior: PriorRequest[] = [];
  if (ids.length) {
    const { data, error } = await supabase
      .from('scheduled_notifications')
      .select('audience_id, last_sent_at, created_at')
      .eq('kind', TEST_REQUEST_KIND)
      .in('audience_id', ids);
    // Unreadable history must not turn the button into "ask everyone again".
    if (error) return NextResponse.json({ error: 'Failed to read earlier requests' }, { status: 500 });
    for (const r of (data || []) as Array<{ audience_id: string; last_sent_at: string | null; created_at: string | null }>) {
      prior.push({ athleteId: String(r.audience_id), sentAt: String(r.last_sent_at || r.created_at || '') });
    }
  }
  const plan = whoToAsk(payload.rows, prior, await notToAsk(supabase, payload.rows, israelToday()));

  let sender: { name: string | null; gender: string | null } = { name: null, gender: null };
  if (caller.athleteId) {
    const { data } = await supabase.from('athletes').select('name, gender').eq('id', caller.athleteId).maybeSingle();
    const who = data as { name?: string | null; gender?: string | null } | null;
    sender = { name: who?.name ?? null, gender: who?.gender ?? null };
  }
  // The card lives on the trainee's home: the v2 home once it is everybody's, else the academy tab.
  const url = testEntryUrl({ traineeV2: TRAINEE_V2_FOR_ALL });

  let delivered = 0;
  let notReached = 0;
  const pending = [...plan.ask];
  const worker = async () => {
    for (let id = pending.shift(); id; id = pending.shift()) {
      const r = await notifyAthlete({
        athleteId: id,
        kind: TEST_REQUEST_KIND,
        actorAthleteId: caller.athleteId,
        url,
        tag: `${TEST_REQUEST_KIND}:${id}`,
        category: 'coach',
        copy: (locale) => testRequestCopy(locale, { coach: sender.name, coachGender: sender.gender }),
      });
      delivered += r.delivered ?? 0;
      if (r.delivered === 0 && !r.unsure) notReached += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker));

  return NextResponse.json({ asked: plan.ask.length, already: plan.already.length, delivered, notReached });
}

/**
 * Who "לבקש מכולם" must skip (launch N35): brand-new trainees with no test (they get a
 * first-test invitation, not "חסר לנו הטסט האחרון שלך") and anyone with an open
 * invitation. A read that failed stops the send: nobody is asked for a test they should not be
 * asked for. A column or table that is not there yet skips nobody.
 */
async function notToAsk(
  supabase: ReturnType<typeof createServerClient>,
  rows: Array<{ athleteId: string; test: import('@/lib/academy/completion').TestGap }>,
  today: string,
): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = rows.map((r) => r.athleteId);
  if (!ids.length) return out;
  const [joined, invites, cards] = await Promise.all([
    supabase.from('athletes').select('id, academy_joined_on').in('id', ids),
    supabase.from('academy_test_invitations').select('athlete_id').in('athlete_id', ids).in('status', ['proposed', 'confirmed', 'other']),
    supabase.from('academy_candidates').select('athlete_id, source').in('athlete_id', ids),
  ]);
  for (const { error } of [joined, invites, cards]) if (error && !isSchemaMissing(error)) throw error;
  const joinedOn = new Map(((joined.data || []) as Array<{ id: string; academy_joined_on: string | null }>)
    .map((a) => [String(a.id), a.academy_joined_on ?? null]));
  // An existing trainee moved in this month is NOT brand-new: they have trained with us for
  // months and have a last test — that is exactly what "חסר לנו הטסט האחרון שלך" asks for.
  const existing = new Set(((cards.data || []) as Array<{ athlete_id: string; source: string | null }>)
    .filter((c) => c.source === 'existing').map((c) => String(c.athlete_id)));
  for (const r of rows) if (!existing.has(r.athleteId) && isBrandNew(r, joinedOn.get(r.athleteId), today)) out.add(r.athleteId);
  for (const i of (invites.data || []) as Array<{ athlete_id: string }>) out.add(String(i.athlete_id));
  return out;
}
