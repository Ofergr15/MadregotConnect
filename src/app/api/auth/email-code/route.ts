import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mintMemberSession } from '@/lib/auth/member-session';
import { devFixedCodeFor } from '@/lib/auth/dev-login';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { CODE_TTL_MS, MAX_ATTEMPTS, MAX_SENDS, SEND_WINDOW_MS, hashCode, newCode, normaliseCode } from '@/lib/auth/email-code';
import { withinDay } from '@/lib/auth/day-limits';
import { boundHash, deviceKey, deviceOf, signedInHereBefore, storedCodeMatches } from '@/lib/auth/code-binding';
import { clientIp } from '@/lib/academy/intake';
import { memberInOtherLetters } from '@/lib/auth/email-row';
import { afterAnswer, neutralAnswerOn, noSoonerThan } from '@/lib/auth/neutral-answer';
import { inviteTokenSpent } from '@/lib/auth/invite-token';
import { matchCode, mayTryCode, triesBoundedWhenUncounted } from '@/lib/join-flow/codes';
import { joinFlowOnWithin } from '@/lib/join-flow/http';
import { isLikelyEmail, normaliseEmail } from '@/lib/signup';
import { notifyAccountClosed, notifyLoginCode } from '@/lib/email';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';

export const dynamic = 'force-dynamic';

// POST /api/auth/email-code
//   { action: 'send', email, device? }          -> { ok: true }   (see below; 502 send-failed only
//                                                  when the mail to a member could not be sent)
//   { action: 'verify', email, code, device? }  -> { ok, session, athleteId, … } | 401
//
// `device`: the app's own random key for this device (lib/auth/code-binding). A try is charged only to the codes this
// device asked for, and compared with those and with the address's newest code. Requests without a key are one device. A day's limit answers 429 with
// `code: 'day_limit'`; the quarter hour's answers 429 without it.
//
// Sign in with a 6-digit code (lib/auth/email-code). Only to an address that is
// on an APPROVED athlete row, which is the identity requireSession resolves a
// session to, so the session minted here lands on exactly that member.
//
// "send" answers ok whether or not the address belongs to anyone: saying "no such
// member" would let the form test addresses. The screen says "if it is registered
// with us, a code is on its way", which is true either way.
//
// `signin_neutral_answer` (off by default, club-wide, lib/auth/neutral-answer): for a typed address nothing else tells them apart
// either. "send" answers { ok: true, neutral: true } before anything is looked up, and the rest is done after it; a code that is
// wrong, used up or was never sent is one answer, 401 expired. `neutral` = the page says "if nothing comes, write to the staff".

type Db = ReturnType<typeof createServerClient>;

/** The row at exactly this address; else the only one that has it in other letters (`signin_any_case`, lib/auth/email-row). */
async function rowFor(supabase: Db, email: string) {
  const read = () => supabase.from('athletes').select('id, email, name, group_id, status, approved, role, is_academy');
  const { data, error } = await read().eq('email', email).maybeSingle();
  if (data || error) return data;
  // Not read = not found, as the read above has always been.
  const other = await memberInOtherLetters(supabase, email).catch(() => null);
  return other && other !== 'many' ? (await read().eq('id', other.id).maybeSingle()).data : null;
}

async function memberFor(supabase: Db, email: string) {
  const data = await rowFor(supabase, email);
  if (!data || data.approved !== true || data.status === 'removed' || data.status === 'disconnected') return null;
  return data;
}

/** An approved row whose access was taken away (gap 6). Never signs in. */
async function closedMemberFor(supabase: Db, email: string) {
  const data = await rowFor(supabase, email);
  if (!data || data.approved !== true) return null;
  return data.status === 'removed' || data.status === 'disconnected' ? data : null;
}

/**
 * The address behind a personal join link — the installed app's first open
 * (/welcome?t=…, onboarding v2) signs in by the link alone, so a member never
 * types an address the club already has. The token IS the invitation; anyone
 * holding it was sent it, and the code still goes only to the member's inbox. That is why
 * this stays open after the first sign-in, when the link opens nothing else
 * (lib/auth/invite-token).
 */
async function emailForToken(supabase: Db, token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(token)) return null;
  const { data } = await supabase.from('athletes').select('email').eq('invite_token', token).maybeSingle();
  return data?.email ? normaliseEmail(data.email) : null;
}

/** n•••@gmail.com — enough to recognise your own address, not enough to harvest one. */
function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** The day's limit refuses: said apart from the quarter hour's, so the screen can say "tomorrow" and not "in 15 minutes". */
const DAY_LIMIT = () => NextResponse.json({ error: 'too-many', code: 'day_limit' }, { status: 429 });

interface CodeAsk { key: string | null; signedInBefore: boolean }

/** This device's codes of the last quarter of an hour, oldest first (codes without a key are one device). `all`: every
 * device's. */
async function quarterRows(supabase: Db, email: string, key: string | null, all = false): Promise<Array<{ id: string; created_at: string }>> {
  const since = new Date(Date.now() - SEND_WINDOW_MS).toISOString();
  const { data, error } = await supabase.from('login_codes').select('id, code_hash, created_at').eq('email', email).gte('created_at', since)
    .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1000);
  if (error) throw error;
  const mine = deviceOf(email, key);
  return ((data ?? []) as Array<{ id: string; code_hash: string; created_at: string }>).filter((r) => all || mine(r.code_hash));
}

/** Read before anything is written, so a request it refuses writes nothing. A failed read lets the request on, as the
 * count has always done: the check after the write still holds. */
async function quarterFull(supabase: Db, email: string, key: string | null): Promise<boolean> {
  try {
    return (await quarterRows(supabase, email, key)).length >= MAX_SENDS;
  } catch (err) {
    console.error('[email-code] the quarter hour was not read', (err as { code?: string } | null)?.code ?? 'failed');
    return false;
  }
}

/**
 * Writes a code row, then keeps it only if it is among this device's first MAX_SENDS of the quarter hour, so many
 * requests at once cannot all pass the count read before them (a row timed just before another but saved just after
 * the other's read can add one). 'over' (the row is gone) when it is not. A failed read back keeps the row, as the
 * count before the write would have.
 */
async function keptInQuarter(supabase: Db, email: string, key: string | null, row: Record<string, unknown>): Promise<{ kept: string } | 'over' | { error: { code?: string } }> {
  const { data, error } = await supabase.from('login_codes').insert({ email, ...row }).select('id').single();
  if (error) return { error };
  const id = String((data as { id: string }).id);
  let at: number;
  try {
    at = (await quarterRows(supabase, email, key)).findIndex((r) => String(r.id) === id);
  } catch (err) {
    console.error('[email-code] the quarter hour was not read back', (err as { code?: string } | null)?.code ?? 'failed');
    return { kept: id };
  }
  if (at >= 0 && at < MAX_SENDS) return { kept: id };
  await dropCode(supabase, id);
  return 'over';
}

async function dropCode(supabase: Db, id: string): Promise<void> {
  const { error } = await supabase.from('login_codes').delete().eq('id', id);
  if (error) console.error('[email-code] a code that was not sent was not deleted', error.code);
}

/**
 * When the day cannot be counted (lib/auth/day-limits), the address's quarter hour over every device holds instead, as
 * before the device key, so nothing goes unbounded. `held` records that this bound, not the day's, said no, so the
 * answer is the quarter hour's.
 */
interface Uncounted { held: boolean }
/** Mails: this row among the address's first MAX_SENDS of the quarter hour, every device's together. */
const sendsWhenUncounted = (supabase: Db, email: string, id: string, said: Uncounted) => async () => {
  const at = (await quarterRows(supabase, email, null, true)).findIndex((r) => String(r.id) === id);
  const ok = at >= 0 && at < MAX_SENDS;
  if (!ok) said.held = true;
  return ok;
};
/** Tries (lib/join-flow/codes, triesBoundedWhenUncounted). */
const triesWhenUncounted = (supabase: Db, email: string, said: Uncounted) => async () => {
  const ok = await triesBoundedWhenUncounted(supabase as never, email);
  if (!ok) said.held = true;
  return ok;
};
const QUARTER_LIMIT = () => NextResponse.json({ error: 'too-many' }, { status: 429 });

/** Makes a code and mails it, for a member. */
async function sendCode(supabase: Db, email: string, request: Request, ask: CodeAsk): Promise<Response> {
  const said: Uncounted = { held: false };
  const day = (id: string) => ({ signedInBefore: ask.signedInBefore, whenUncounted: sendsWhenUncounted(supabase, email, id, said) });
  const member = await memberFor(supabase, email);
  if (!member) {
    // Gap 6: a removed member is told why — in their inbox, never on this screen,
    // which answers the same { ok } as for a stranger. The send window still
    // applies (a placeholder row with an unusable hash counts it), and so do the
    // day's limits, so the form cannot fill that inbox past them either.
    const closed = await closedMemberFor(supabase, email);
    if (closed && !(await quarterFull(supabase, email, ask.key))) {
      // The day's mails count here too, and a refused one is skipped without a word: the answer stays { ok: true }.
      const placeholder = hashCode(email, `closed:${newCode()}:${Date.now()}`);
      const kept = placeholder
        ? await keptInQuarter(supabase, email, ask.key, { code_hash: boundHash(email, placeholder, ask.key), expires_at: new Date().toISOString(), attempts: MAX_ATTEMPTS })
        : 'over';
      if (typeof kept === 'object' && 'kept' in kept) {
        if (await withinDay(supabase as never, 'send', 'email-code', email, clientIp(request.headers), day(kept.kept))) {
          const mail = await notifyAccountClosed({ email, name: closed.name, athleteId: closed.id });
          if (!mail.ok) console.error('[email-code] closed-account mail not sent', mail.code, mail.reason);
        } else await dropCode(supabase, kept.kept);
      }
    }
    return NextResponse.json({ ok: true });
  }
  if (await quarterFull(supabase, email, ask.key)) return NextResponse.json({ error: 'too-many' }, { status: 429 });
  // Gap 1: dev project + seeded test address only (lib/auth/dev-login). Never prod.
  const code = devFixedCodeFor(email) ?? newCode();
  const hash = hashCode(email, code);
  if (!hash) return NextResponse.json({ error: 'not-configured' }, { status: 500 });
  // The quarter hour is taken first, so a request it refuses uses nothing of the day. The row is written already
  // ended, and made live only once the day lets the mail go: a row the day refuses is never a code.
  const kept = await keptInQuarter(supabase, email, ask.key, { code_hash: boundHash(email, hash, ask.key), expires_at: new Date().toISOString() });
  // Migration 132 not pasted yet: say so, rather than fail as if the address were wrong.
  if (typeof kept === 'object' && 'error' in kept && (kept.error.code === '42P01' || kept.error.code === 'PGRST205')) return NextResponse.json({ error: 'not-ready' }, { status: 503 });
  if (typeof kept === 'object' && 'error' in kept) throw kept.error;
  if (kept === 'over') return NextResponse.json({ error: 'too-many' }, { status: 429 });
  // The day's mails, per address and network, and over all networks (lib/auth/day-limits). Refused: the code goes.
  if (!(await withinDay(supabase as never, 'send', 'email-code', email, clientIp(request.headers), day(kept.kept)))) {
    await dropCode(supabase, kept.kept);
    return said.held ? QUARTER_LIMIT() : DAY_LIMIT();
  }
  const { data: made, error: liveError } = await supabase.from('login_codes').update({ expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() })
    .eq('id', kept.kept).select('id');
  if (liveError) {
    await dropCode(supabase, kept.kept);
    throw liveError;
  }
  // Gone meanwhile (a sign-in took every code of the address): nothing is mailed, and the screen asks again.
  if (!made?.length) return NextResponse.json({ error: 'send-failed', code: 'unavailable' }, { status: 502 });
  // Dev backend only (no mail service there): print the code to the local server log.
  // Needs BOTH an explicit flag and a non-production build, so it can never run live.
  if (process.env.DEV_LOGIN_CODE_LOG === '1' && process.env.NODE_ENV !== 'production') {
    console.log(`[email-code] DEV code for ${email}: ${code}`);
  }
  const mail = await notifyLoginCode({ email, code, name: member.name, athleteId: member.id });
  if (!mail.ok) console.error('[email-code] mail not sent', mail.code, mail.reason);
  await recordOnbEvent({ step: 'code_sent', athleteId: member.id, device: deviceFromUa(request.headers.get('user-agent')), meta: { mailed: mail.ok } });
  // T110: the provider refused or the call threw, so no code is on its way. Saying
  // ok left the member waiting for a mail that never comes. Only this branch can
  // answer 502: it runs after the member gate, for an address the route really
  // mailed, so a stranger (or a removed member) still gets the plain { ok: true }
  // above and the two cannot be told apart. 'skipped' (no key on a preview, a
  // synthetic Strava address, the dev-surface guard) is not a provider failure and
  // keeps the old answer.
  if (!mail.ok && mail.status !== 'skipped') {
    return NextResponse.json({ error: 'send-failed', code: 'unavailable' }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}

/** A row still being sent: written with no life (expires as it is made), made live once the day lets the mail go. A
 * closed account's notice is written spent, so it is never one. */
const beingSent = (r: { expires_at: string; created_at: string; attempts: number }) =>
  r.attempts < MAX_ATTEMPTS && Date.parse(r.expires_at) - Date.parse(r.created_at) < CODE_TTL_MS / 2;

/** More rows than an address has in the life of a code, its other devices' included (a few per quarter hour each). */
const MAX_RECENT = 200;

interface SpentCode { id: string; email: string; code_hash: string; expires_at: string; attempts: number; created_at: string }

/**
 * The sign-in was not made, so the code that was taken for it goes back exactly as it was: the same row, the
 * same end time, the same tries. Best effort, never throws; logs neither the address nor the code.
 */
async function putCodeBack(supabase: Db, code: SpentCode): Promise<void> {
  if (!(Date.parse(code.expires_at) > Date.now())) return;
  try {
    const { id, email, code_hash, expires_at, attempts, created_at } = code;
    const { error } = await supabase.from('login_codes').insert({ id, email, code_hash, expires_at, attempts, created_at });
    if (error) console.error('[email-code] the code was not put back', error.code);
  } catch {
    console.error('[email-code] the code was not put back');
  }
}

async function verifyCode(supabase: Db, email: string, typed: unknown, request: Request, ask: CodeAsk): Promise<Response> {
  const code = normaliseCode(typed);
  if (code.length !== 6) return NextResponse.json({ error: 'bad-code' }, { status: 400 });
  // Read next to the code, not before it, and given up on after a moment: then it is as if off.
  const joinFlow = joinFlowOnWithin(supabase as never, 300);
  // This device's newest code (lib/auth/code-binding): a try is made only while the device has one, and is charged
  // to it. Another device's codes are never charged here.
  const mine = deviceOf(email, ask.key);
  const { data: recent } = await supabase
    .from('login_codes')
    .select('id, code_hash, expires_at, attempts, created_at')
    .eq('email', email)
    .gte('created_at', new Date(Date.now() - CODE_TTL_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(MAX_RECENT);
  // The newest one that is not still being sent (written ended, made live only once the day lets it go). It ended or
  // spent: no try, as it has always been, so a device's tries stay MAX_ATTEMPTS a set of codes.
  const row = ((recent ?? []) as Array<{ id: string; code_hash: string; expires_at: string; attempts: number; created_at: string }>)
    .find((r) => mine(r.code_hash) && !beingSent(r));
  if (!row || Date.parse(row.expires_at) < Date.now() || row.attempts >= MAX_ATTEMPTS) {
    return NextResponse.json({ error: 'expired' }, { status: 401 });
  }
  const flowOn = await joinFlow;
  // The quarter-hour limits answer first; a try they refuse uses nothing of the day.
  if (flowOn && (await mayTryCode(supabase as never, email, ask.key)) === 'used-up') return NextResponse.json({ error: 'too-many', code: 'too-many' }, { status: 429 });
  // The day's tries, per address and network and over all networks (lib/auth/day-limits). Only a try that has taken
  // one of this device's own tries counts towards the day, and it is counted before anything is compared.
  const said: Uncounted = { held: false };
  const withinTheDay = () => withinDay(supabase as never, 'try', 'email-code', email, clientIp(request.headers),
    { signedInBefore: ask.signedInBefore, whenUncounted: triesWhenUncounted(supabase, email, said) });
  const refusedForTheDay = () => (said.held ? QUARTER_LIMIT() : DAY_LIMIT());
  // While the new sign-up flow is on, more codes of one address can live at once: a wrong try is charged to
  // all of them, with one total over both routes (lib/join-flow/codes). Off: as it always was.
  let matchedId: string | null = null;
  if (flowOn) {
    const checked = await matchCode(supabase as never, email, code, ask.key, withinTheDay);
    if (checked.answer === 'held') return refusedForTheDay();
    if (checked.answer === 'used-up') return NextResponse.json({ error: 'too-many', code: 'too-many' }, { status: 429 });
    if (checked.answer === 'right') matchedId = checked.id;
  } else {
    // Claim the attempt BEFORE comparing the code, atomically: the UPDATE matches only
    // while `attempts` still holds the value read above. Read-then-write let N parallel
    // guesses all pass the gate on the same count and try N codes against a limit of
    // MAX_ATTEMPTS. A correct code also spends a slot; the row is deleted on success.
    const { data: claimed } = await supabase
      .from('login_codes')
      .update({ attempts: row.attempts + 1 })
      .eq('id', row.id)
      .eq('attempts', row.attempts)
      .lt('attempts', MAX_ATTEMPTS)
      .select('id');
    if (!claimed || claimed.length === 0) {
      return NextResponse.json({ error: 'too-many' }, { status: 429 });
    }
    if (!(await withinTheDay())) return refusedForTheDay();
    // A resend does not void the earlier mail. Members tap "send" again while the first
    // mail is still on its way (or the PWA and the app each send one), then type the
    // code from the mail that arrived first — which is not always the newest row. Only
    // checking the newest told them a code we had just mailed was wrong. This device's
    // live codes count, and the address's newest live one (the app and the browser may
    // each have asked); the attempt slot claimed above, always on this device's newest
    // row, bounds the guesses to MAX_ATTEMPTS a set of codes.
    if (storedCodeMatches(email, code, row.code_hash)) matchedId = row.id;
    else {
      const { data: siblings } = await supabase
        .from('login_codes')
        .select('id, code_hash, expires_at, attempts')
        .eq('email', email)
        .gt('expires_at', new Date().toISOString())
        .lt('attempts', MAX_ATTEMPTS)
        .order('created_at', { ascending: false })
        .limit(MAX_RECENT);
      const live = (siblings ?? []) as Array<{ id: string; code_hash: string }>;
      const newest = live[0] && !mine(live[0].code_hash) ? [live[0]] : [];
      matchedId = [...live.filter((s) => mine(s.code_hash)).slice(0, MAX_SENDS + 1), ...newest]
        .find((s) => s.id !== row.id && storedCodeMatches(email, code, s.code_hash))?.id ?? null;
    }
  }
  if (!matchedId) {
    return NextResponse.json({ error: 'wrong-code', left: Math.max(0, MAX_ATTEMPTS - row.attempts - 1) }, { status: 401 });
  }
  const member = await memberFor(supabase, email);
  if (!member) return NextResponse.json({ error: 'expired' }, { status: 401 });
  // One use: every code for this address goes, before the sign-in is made. Only the request whose own delete took
  // the matched row goes on, so of two at once with one code, one signs in. Not deleted = no sign-in.
  const { data: taken, error: takeError } = await supabase.from('login_codes').delete().eq('email', email)
    .select('id, email, code_hash, expires_at, attempts, created_at');
  if (takeError) {
    console.error('[email-code] the code was not taken', takeError.code);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  const spent = ((taken ?? []) as SpentCode[]).find((c) => c.id === matchedId);
  if (!spent) return NextResponse.json({ error: 'expired' }, { status: 401 });
  let minted: Awaited<ReturnType<typeof mintMemberSession>>;
  try {
    minted = await mintMemberSession(supabase, { ...member, email }, { way: 'email_code', headers: request.headers });
  } catch (err) {
    await putCodeBack(supabase, spent);
    throw err;
  }
  if (!minted.ok) {
    await putCodeBack(supabase, spent);
    console.error('[email-code] session mint failed:', minted.error);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  await recordOnbEvent({ step: 'code_verified', athleteId: member.id, device: deviceFromUa(request.headers.get('user-agent')) });
  const response = NextResponse.json(minted.body);
  const device = signDeviceToken(email);
  if (device) response.cookies.set(DEVICE_COOKIE, device, DEVICE_COOKIE_OPTIONS);
  return response;
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  const body = await request.json().catch(() => ({}));
  const supabase = createServerClient();
  const token = typeof body?.token === 'string' ? body.token : '';
  const email = token
    ? (await emailForToken(supabase, token)) || ''
    : normaliseEmail(typeof body?.email === 'string' ? body.email : '');
  if (!isLikelyEmail(email)) return NextResponse.json({ error: token ? 'unknown-link' : 'invalid-email' }, { status: token ? 404 : 400 });

  // The welcome screen's greeting: who this link belongs to, never the full address.
  if (body?.action === 'who') {
    // Only a join link may ask whose it is. Answered for a bare address, this told
    // anybody "member, first name X" versus 404 — the probe `send` refuses to be.
    // Same status and body as an unknown link, so the two cannot be told apart.
    if (!token) return NextResponse.json({ error: 'unknown-link' }, { status: 404 });
    const member = await memberFor(supabase, email);
    if (!member) return NextResponse.json({ error: 'unknown-link' }, { status: 404 });
    // Signed in before: enough to know which inbox to open, and no name.
    if (await inviteTokenSpent(supabase, member.id).catch(() => true)) return NextResponse.json({ firstName: null, maskedEmail: maskEmail(email) });
    // The name they typed on the form (migration 131) reads better than the roster's
    // Latin placeholder, which for a /register applicant is made from the address.
    const { data: req } = await supabase.from('signup_requests').select('full_name').eq('athlete_id', member.id).not('full_name', 'is', null).limit(1).maybeSingle();
    const name = (req?.full_name as string | undefined) || member.name || '';
    return NextResponse.json({ firstName: name.split(/\s+/)[0] || null, maskedEmail: maskEmail(email) });
  }

  // With a join link the address is the club's own: whoever holds the link was sent it.
  // Read next to the check of a code, not before it: a slow answer is waited for once, not twice.
  const neutral = !token && (body?.action === 'send' || body?.action === 'verify') ? neutralAnswerOn(supabase as never) : Promise.resolve(false);

  const ask: CodeAsk = { key: deviceKey(body?.device), signedInBefore: signedInHereBefore(request, email) };
  try {
    if (body?.action === 'send') {
      if (!(await neutral)) return await sendCode(supabase, email, request, ask);
      await afterAnswer(async () => {
        const res = await sendCode(supabase, email, request, ask);
        if (!res.ok) console.error('[email-code] no code went out', res.status);
      });
      return NextResponse.json({ ok: true, neutral: true });
    }

    if (body?.action === 'verify') {
      const res = await verifyCode(supabase, email, body?.code, request, ask);
      if ((res.status !== 401 && res.status !== 429) || !(await neutral)) return res;
      await noSoonerThan(startedAt);
      return NextResponse.json({ error: 'expired' }, { status: 401 });
    }

    return NextResponse.json({ error: 'bad-action' }, { status: 400 });
  } catch (err) {
    console.error('[email-code] failed:', err);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
