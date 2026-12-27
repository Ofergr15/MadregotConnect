import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mintMemberSession } from '@/lib/auth/member-session';
import { devFixedCodeFor } from '@/lib/auth/dev-login';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { CODE_TTL_MS, DAILY_MAX_ATTEMPTS, DAILY_MAX_SENDS, DAY_MS, MAX_ATTEMPTS, MAX_SENDS, SEND_WINDOW_MS, codeMatches, hashCode, newCode, normaliseCode } from '@/lib/auth/email-code';
import { memberInOtherLetters } from '@/lib/auth/email-row';
import { afterAnswer, neutralAnswerOn, noSoonerThan } from '@/lib/auth/neutral-answer';
import { inviteTokenSpent } from '@/lib/auth/invite-token';
import { matchCode } from '@/lib/join-flow/codes';
import { joinFlowOnWithin } from '@/lib/join-flow/http';
import { isLikelyEmail, normaliseEmail } from '@/lib/signup';
import { notifyAccountClosed, notifyLoginCode } from '@/lib/email';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';

export const dynamic = 'force-dynamic';

// POST /api/auth/email-code
//   { action: 'send', email }          -> { ok: true }   (see below; 502 send-failed only
//                                         when the mail to a member could not be sent)
//   { action: 'verify', email, code }  -> { ok, session, athleteId, … } | 401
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

/**
 * This address's codes of the last day: how many were mailed and how many tries they took.
 * Only real codes count: the placeholder rows (a closed account's notice, the reviewer door's
 * failures) are stored already expired and with their tries used, and are not someone's guesses.
 * Zero on a read that fails, so a bad read never locks a member out; the per-code limits still hold.
 */
async function lastDay(supabase: Db, email: string): Promise<{ sends: number; attempts: number }> {
  try {
    const { data, error } = await supabase.from('login_codes').select('attempts, created_at, expires_at')
      .eq('email', email).gte('created_at', new Date(Date.now() - DAY_MS).toISOString());
    if (error || !Array.isArray(data)) return { sends: 0, attempts: 0 };
    const real = (data as Array<{ attempts?: number | null; created_at?: string | null; expires_at?: string | null }>)
      .filter((r) => Date.parse(r.expires_at ?? '') - Date.parse(r.created_at ?? '') > 60_000);
    return { sends: real.length, attempts: real.reduce((n, r) => n + (Number(r.attempts) || 0), 0) };
  } catch {
    return { sends: 0, attempts: 0 };
  }
}

/** Makes a code and mails it, for a member. */
async function sendCode(supabase: Db, email: string, request: Request): Promise<Response> {
  const member = await memberFor(supabase, email);
  if (!member) {
    // Gap 6: a removed member is told why — in their inbox, never on this screen,
    // which answers the same { ok } as for a stranger. The send window still
    // applies (a placeholder row with an unusable hash counts it), so the form
    // cannot be used to flood that inbox either.
    const closed = await closedMemberFor(supabase, email);
    if (closed) {
      const since = new Date(Date.now() - SEND_WINDOW_MS).toISOString();
      const { count } = await supabase.from('login_codes').select('id', { count: 'exact', head: true }).eq('email', email).gte('created_at', since);
      if ((count ?? 0) < MAX_SENDS) {
        const placeholder = hashCode(email, `closed:${newCode()}:${Date.now()}`);
        if (placeholder) await supabase.from('login_codes').insert({ email, code_hash: placeholder, expires_at: new Date().toISOString(), attempts: MAX_ATTEMPTS });
        const mail = await notifyAccountClosed({ email, name: closed.name, athleteId: closed.id });
        if (!mail.ok) console.error('[email-code] closed-account mail not sent', mail.code, mail.reason);
      }
    }
    return NextResponse.json({ ok: true });
  }
  const since = new Date(Date.now() - SEND_WINDOW_MS).toISOString();
  const { count } = await supabase.from('login_codes').select('id', { count: 'exact', head: true }).eq('email', email).gte('created_at', since);
  if ((count ?? 0) >= MAX_SENDS) return NextResponse.json({ error: 'too-many' }, { status: 429 });
  const day = await lastDay(supabase, email);
  if (day.sends >= DAILY_MAX_SENDS || day.attempts >= DAILY_MAX_ATTEMPTS) return NextResponse.json({ error: 'too-many', code: 'rate_limited' }, { status: 429 });
  // Gap 1: dev project + seeded test address only (lib/auth/dev-login). Never prod.
  const code = devFixedCodeFor(email) ?? newCode();
  const hash = hashCode(email, code);
  if (!hash) return NextResponse.json({ error: 'not-configured' }, { status: 500 });
  const { error } = await supabase.from('login_codes').insert({ email, code_hash: hash, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() });
  // Migration 132 not pasted yet: say so, rather than fail as if the address were wrong.
  if (error && (error.code === '42P01' || error.code === 'PGRST205')) return NextResponse.json({ error: 'not-ready' }, { status: 503 });
  if (error) throw error;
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

async function verifyCode(supabase: Db, email: string, typed: unknown, request: Request): Promise<Response> {
  const code = normaliseCode(typed);
  if (code.length !== 6) return NextResponse.json({ error: 'bad-code' }, { status: 400 });
  if ((await lastDay(supabase, email)).attempts >= DAILY_MAX_ATTEMPTS) {
    return NextResponse.json({ error: 'too-many', code: 'rate_limited' }, { status: 429 });
  }
  // Read next to the code, not before it, and given up on after a moment: then it is as if off.
  const joinFlow = joinFlowOnWithin(supabase as never, 300);
  const { data: row } = await supabase
    .from('login_codes')
    .select('id, code_hash, expires_at, attempts')
    .eq('email', email)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row || Date.parse(row.expires_at) < Date.now() || row.attempts >= MAX_ATTEMPTS) {
    return NextResponse.json({ error: 'expired' }, { status: 401 });
  }
  // While the new sign-up flow is on, more codes of one address can live at once: a wrong try is charged to
  // all of them, with one total over both routes (lib/join-flow/codes). Off: as it always was.
  let matchedId: string | null = null;
  if (await joinFlow) {
    const checked = await matchCode(supabase as never, email, code);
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
    // A resend does not void the earlier mail. Members tap "send" again while the first
    // mail is still on its way (or the PWA and the app each send one), then type the
    // code from the mail that arrived first — which is not always the newest row. Only
    // checking the newest told them a code we had just mailed was wrong. Every live
    // code for the address counts; the attempt slot claimed above (on the newest row)
    // still bounds the guesses, and the send window caps live codes at MAX_SENDS.
    if (codeMatches(email, code, row.code_hash)) matchedId = row.id;
    else {
      const { data: siblings } = await supabase
        .from('login_codes')
        .select('id, code_hash, expires_at, attempts')
        .eq('email', email)
        .gt('expires_at', new Date().toISOString())
        .lt('attempts', MAX_ATTEMPTS)
        .order('created_at', { ascending: false })
        .limit(MAX_SENDS + 1);
      matchedId = (siblings ?? []).find((s: { id: string; code_hash: string }) => s.id !== row.id && codeMatches(email, code, s.code_hash))?.id ?? null;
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

  try {
    if (body?.action === 'send') {
      if (!(await neutral)) return await sendCode(supabase, email, request);
      await afterAnswer(async () => {
        const res = await sendCode(supabase, email, request);
        if (!res.ok) console.error('[email-code] no code went out', res.status);
      });
      return NextResponse.json({ ok: true, neutral: true });
    }

    if (body?.action === 'verify') {
      const res = await verifyCode(supabase, email, body?.code, request);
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
