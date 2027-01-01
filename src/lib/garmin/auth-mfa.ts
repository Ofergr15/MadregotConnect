import axios from 'axios';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import qs from 'qs';
import crypto from 'crypto';
import { BRAKE_MS, garminBrakeRemaining, reportGarminAuthFailure, errorStatus, safePath, type GarminAuthStep } from './auth-guard';
import { connectFailureCode } from '@/lib/data-sources/connect-failure';
import { keyFileCode, type TryFailure } from './connect-tries';
import { garminAxios, garminCall, type GarminSsoHttp } from '@/lib/outbound/garmin-gateway';

const CSRF_RE = /name="_csrf"\s+value="(.+?)"/;
const TICKET_RE = /ticket=([^"&\s]+)/;
const MFA_RE = /id="verification-code"|name="verificationCode"|MFA Challenge/i;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.0.0 Safari/537.36';
const OAUTH_CONSUMER_URL = 'https://thegarth.s3.amazonaws.com/oauth_consumer.json';

const SSO_ORIGIN = 'https://sso.garmin.com';
const SSO_EMBED = `${SSO_ORIGIN}/sso/embed`;
const SIGNIN_URL = `${SSO_ORIGIN}/sso/signin`;
const GC_MODERN = 'https://connect.garmin.com/modern';
const OAUTH_URL = 'https://connectapi.garmin.com/oauth-service/oauth';

interface MfaSession {
  cookies: string[];
  csrf: string;
  signinParams: string;
  /**
   * Set only on a RESUME session: Garmin accepted the code and issued this SSO ticket, but the
   * OAuth exchange was rate-limited. Resuming retries the exchange alone — no new code. Lives
   * only inside the AES-GCM blob, never logged.
   */
  ticket?: string;
  /** Expiry carried over from the original session, so a resume never extends the window. */
  exp?: number;
}

export const MFA_SESSION_TTL_MS = 15 * 60 * 1000;

// Encrypt/decrypt MFA session data so it can be sent to client and back
const MFA_SECRET = process.env.ENCRYPTION_KEY || 'default-mfa-key-change-me-32ch';

export function encryptSession(session: MfaSession, exp: number = Date.now() + MFA_SESSION_TTL_MS): string {
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(MFA_SECRET, 'salt', 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  // 15 min, not 5: the code arrives by email and Garmin keeps it valid longer than the old window,
  // so a slow inbox read as "expired" before the member could type it (Q-099).
  const data = JSON.stringify({ ...session, exp });
  const encrypted = Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decryptSession(token: string): MfaSession | null {
  try {
    const buf = Buffer.from(token, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const encrypted = buf.subarray(28);
    const key = crypto.scryptSync(MFA_SECRET, 'salt', 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = decipher.update(encrypted) + decipher.final('utf8');
    const parsed = JSON.parse(decrypted);
    if (Date.now() > parsed.exp) return null;
    return { cookies: parsed.cookies, csrf: parsed.csrf, signinParams: parsed.signinParams, ticket: parsed.ticket, exp: parsed.exp };
  } catch {
    return null;
  }
}

function extractCookies(response: any): string[] {
  const setCookies = response.headers?.['set-cookie'] || [];
  return Array.isArray(setCookies) ? setCookies : [setCookies];
}

/**
 * One Cookie header from every Set-Cookie seen so far, LAST value per name wins — what a browser
 * (and garth's requests.Session) sends. Q-099: this used to send every value ever set, so a cookie
 * Garmin renewed mid-login (its SSO session) went out twice with the stale value first, and the
 * MFA verify ran against a session Garmin no longer recognised — "no ticket", "אימות … נכשל".
 */
export function cookieHeader(allCookies: string[]): string {
  const byName = new Map<string, string>();
  for (const c of allCookies) {
    const pair = (c || '').split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq);
    byName.delete(name); // keep insertion order = order of the latest value
    byName.set(name, pair);
  }
  return [...byName.values()].join('; ');
}

/** Garmin's emailed code is 6 digits; a paste brings spaces, dashes or a newline with it. */
export function normalizeMfaCode(code: unknown): string {
  return String(code ?? '').replace(/[^0-9]/g, '');
}

/** A redirect Location may be relative to the SSO host. */
export function ssoUrl(location: string): string {
  return location.startsWith('http') ? location : `${SSO_ORIGIN}${location.startsWith('/') ? '' : '/'}${location}`;
}

/**
 * Garmin rate-limits the OAuth ticket exchange (connectapi `preauthorized` / `exchange`) with a
 * 429. On the MFA path that lands AFTER the code was accepted, so the member was told the code
 * failed ("אימות הזיהוי הדו-שלבי נכשל. נסו שוב.") and retried with a ticket that was already spent.
 * Say that it didn't work and that the password is fine. Why Garmin answers so is not known: the words don't claim it (`garminBusy` on the website).
 */
export const GARMIN_RATE_LIMITED_ERROR = 'החיבור ל-Garmin לא מצליח כרגע. זה לא קשור לסיסמה שלך. אפשר לנסות שוב בעוד כמה שעות.';
/**
 * The same limit after Garmin accepted the code: the sign-in is kept until `until`, so the exchange can be asked again with no new
 * code (Q-191). The routes say it in the member's own clock when their device sent it, else in Israel's.
 */
export function garminFinishLaterError(until: number, timeZone?: unknown): string {
  return `החיבור ל-Garmin לא מצליח כרגע. זה לא קשור לסיסמה שלך. אפשר לנסות לסיים בלי להיכנס שוב עד ${clock(until, timeZone)}. ייתכן שגם זה לא יצליח.`;
}
/** The website's pause after a refusal (./site-hold): the sign-in was not started, so no code is on its way. */
export function garminHeldError(until: number, timeZone?: unknown): string {
  return `החיבור ל-Garmin לא מצליח כרגע, ולכן לא התחלנו אותו ולא נשלח קוד. זה לא קשור לסיסמה שלך. אפשר לנסות שוב ב-${clock(until, timeZone)}.`;
}
function clock(ms: number, timeZone?: unknown): string {
  const at = (zone: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(ms);
  try { return at(typeof timeZone === 'string' && timeZone ? timeZone : 'Asia/Jerusalem'); } catch { return at('Asia/Jerusalem'); }
}
/** Our own brake: Garmin was not asked. */
export const GARMIN_BRAKE_ERROR = 'עוד רגע. אפשר לנסות שוב בעוד דקה.';
const HELD: TryFailure = { code: 'rate_limited', askedGarmin: false };
const REFUSED: TryFailure = { code: 'refused', askedGarmin: true };
const LOCKED: TryFailure = { code: 'account_locked', askedGarmin: true };

/** Why a thrown step failed. The consumer key is not on Garmin's host: without it Garmin was never asked. */
function whyFailed(err: unknown): TryFailure {
  const askedGarmin = (err as { garminStep?: GarminAuthStep } | null)?.garminStep !== 'oauth_consumer';
  return { code: askedGarmin ? connectFailureCode(errorStatus(err)) : keyFileCode(errorStatus(err)), askedGarmin };
}
/** A 429 as an answer: Garmin's own, or one that never reached Garmin. */
function limited(err: unknown): { error: string; why: TryFailure } {
  const why = whyFailed(err);
  return { error: why.askedGarmin ? GARMIN_RATE_LIMITED_ERROR : GARMIN_BRAKE_ERROR, why };
}
const RATE_LIMIT_RETRY_MS = 2000;

export function isRateLimited(err: unknown): boolean {
  return (err as { response?: { status?: number } } | null)?.response?.status === 429;
}

/**
 * One retry after a short pause on a 429 — for the SECOND step (`exchange`) only. By then the ticket is spent, so giving
 * up costs the member a whole new sign-in, and us more requests than the one repeat. The first step (`preauthorized`)
 * is never repeated: that is the call Garmin limits (item 99), and a second one 2 s later only extended the block.
 */
async function retryOn429<T>(fn: () => Promise<T>, waitMs = RATE_LIMIT_RETRY_MS): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isRateLimited(err)) throw err;
    await new Promise(r => setTimeout(r, waitMs));
    return fn();
  }
}

/**
 * The SSO client answers every status < 500 to the caller (the HTML is what's parsed), so a
 * 4xx there never throws — the interceptor reports it, and a 5xx is reported from the throw.
 * But for a 429: its page has no form to read, and the member was told to check their details.
 */
function ssoClient(step: GarminAuthStep): GarminSsoHttp {
  const client = axios.create({
    timeout: OUTBOUND_TIMEOUT_MS.garmin,
    maxRedirects: 0,
    validateStatus: (s) => s < 500 && s !== 429,
  });
  client.interceptors?.response?.use(
    (res) => {
      if (res.status >= 400) reportGarminAuthFailure(step, res.status, safePath(res.config?.url));
      return res;
    },
    (err) => {
      reportGarminAuthFailure(step, errorStatus(err), safePath(err?.config?.url));
      err.garminReported = true;
      return Promise.reject(err);
    },
  );
  // Every get/post through the outbound gateway (log + count only; lib/outbound/gateway.ts).
  return garminAxios(client, step);
}

/** Run one OAuth call; report its failure with its step, then rethrow. */
async function oauthStep<T>(step: GarminAuthStep, url: string, quiet: boolean, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    reportGarminAuthFailure(step, errorStatus(err), safePath(url), null, quiet);
    Object.assign(err as object, { garminReported: true, garminStep: step, garminPath: safePath(url) });
    throw err;
  }
}

/** `why` on an error = a try that ended, for the counter (./connect-tries). Absent: nothing was tried (an expired session, half a code). */
export async function garminLogin(email: string, password: string): Promise<
  | { success: true; tokens: { oauth1: any; oauth2: any } }
  | { mfaRequired: true; sessionId: string }
  | { error: string; why?: TryFailure }
> {
  if (garminBrakeRemaining() > 0) return { error: GARMIN_BRAKE_ERROR, why: HELD };
  try {
    const client = ssoClient('login_sso');

    let allCookies: string[] = [];

    // Step 1: Get SSO page + cookies
    const step1Params = { clientId: 'GarminConnect', locale: 'en', service: GC_MODERN };
    const step1Url = `${SSO_EMBED}?${qs.stringify(step1Params)}`;
    const step1 = await client.get(step1Url);
    allCookies.push(...extractCookies(step1));

    // Step 2: Get signin page + CSRF
    const step2Params = { id: 'gauth-widget', embedWidget: true, locale: 'en', gauthHost: SSO_EMBED };
    const step2Url = `${SIGNIN_URL}?${qs.stringify(step2Params)}`;
    const step2 = await client.get(step2Url, {
      headers: { Cookie: cookieHeader(allCookies), 'User-Agent': USER_AGENT },
    });
    allCookies.push(...extractCookies(step2));

    const csrfMatch = CSRF_RE.exec(step2.data);
    if (!csrfMatch) throw new Error('CSRF token not found');
    const csrf = csrfMatch[1];

    // Step 3: Submit credentials
    const signinParams = {
      id: 'gauth-widget',
      embedWidget: true,
      clientId: 'GarminConnect',
      locale: 'en',
      gauthHost: SSO_EMBED,
      service: SSO_EMBED,
      source: SSO_EMBED,
      redirectAfterAccountLoginUrl: SSO_EMBED,
      redirectAfterAccountCreationUrl: SSO_EMBED,
    };
    const step3Url = `${SIGNIN_URL}?${qs.stringify(signinParams)}`;

    const formData = qs.stringify({
      username: email,
      password: password,
      embed: 'true',
      _csrf: csrf,
    });

    const step3 = await client.post(step3Url, formData, {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(allCookies),
        Dnt: '1',
        Origin: SSO_ORIGIN,
        Referer: SIGNIN_URL,
        'User-Agent': USER_AGENT,
      },
    });
    allCookies.push(...extractCookies(step3));

    let html = step3.data || '';
    const location = step3.headers?.location || '';

    // Check for MFA via redirect to verifyMFA page
    const hasMfaRedirect = location.includes('verifyMFA') || location.includes('enterMfaCode');

    if (hasMfaRedirect) {
      // Follow the redirect to get MFA page with CSRF
      const step3Cookies = allCookies; // step 3's cookies are already in (pushed above)
      const mfaPageRes = await client.get(ssoUrl(location), {
        headers: { Cookie: cookieHeader(step3Cookies), 'User-Agent': USER_AGENT },
      });
      const mfaHtml = mfaPageRes.data || '';
      const mfaCsrf = CSRF_RE.exec(mfaHtml);
      const sessionData: MfaSession = {
        cookies: [...step3Cookies, ...extractCookies(mfaPageRes)],
        csrf: mfaCsrf ? mfaCsrf[1] : csrf,
        signinParams: qs.stringify(signinParams),
      };
      const sessionId = encryptSession(sessionData);

      return { mfaRequired: true, sessionId };
    }

    // Follow non-MFA redirect if needed
    if (step3.status === 302 && location) {
      allCookies.push(...extractCookies(step3));
      const followRes = await client.get(location, {
        headers: { Cookie: cookieHeader(allCookies), 'User-Agent': USER_AGENT },
      });
      allCookies.push(...extractCookies(followRes));
      html = followRes.data || '';
    }

    // Check for account locked
    if (html.includes('locked') || html.includes('too many')) {
      return { error: 'החשבון נחסם זמנית. נסו שוב בעוד כמה דקות.', why: LOCKED };
    }

    // Check for MFA in HTML body (fallback)
    const hasMfa = MFA_RE.test(html) ||
      html.includes('verifyMFA') ||
      html.includes('mfa-challenge') ||
      html.includes('verification-code') ||
      html.includes('enterMfaCode');

    if (hasMfa) {
      const mfaCsrf = CSRF_RE.exec(html);
      const sessionData: MfaSession = {
        cookies: allCookies,
        csrf: mfaCsrf ? mfaCsrf[1] : csrf,
        signinParams: qs.stringify(signinParams),
      };
      const sessionId = encryptSession(sessionData);

      return { mfaRequired: true, sessionId };
    }

    // No MFA — extract ticket directly
    const ticketMatch = TICKET_RE.exec(html);
    if (!ticketMatch) {
      if (html.includes('incorrect') || html.includes('Invalid')) {
        return { error: 'אימייל או סיסמה שגויים.', why: REFUSED };
      }
      console.error('Garmin login - no ticket found. Status:', step3.status);
      return { error: 'ההתחברות נכשלה. בדקו את הפרטים שהזנתם.', why: REFUSED };
    }

    const ticket = ticketMatch[1];
    const tokens = await exchangeTicketForTokens(ticket);
    return { success: true, tokens };
  } catch (err: any) {
    // A raw network/library exception message here is never something a
    // Hebrew-speaking athlete needs to see — log it, show a safe fallback.
    // Name + status only: a library error can carry the request (password, ticket).
    console.error('Garmin login error:', err?.name, err?.response?.status);
    if (!err?.garminReported) reportGarminAuthFailure('login_sso', errorStatus(err), safePath(err?.config?.url));
    if (isRateLimited(err)) return limited(err);
    return { error: 'ההתחברות נכשלה. נסו שוב.', why: whyFailed(err) };
  }
}

/** `resumeUntil` (ms): until when the kept sign-in can be finished with no new code. Only where Garmin itself limited the exchange. */
export async function garminVerifyMfa(sessionId: string, code: string): Promise<
  | { success: true; tokens: { oauth1: any; oauth2: any } }
  | { error: string; resumeSessionId?: string; resumeUntil?: number; why?: TryFailure }
> {
  const session = decryptSession(sessionId);
  if (!session) {
    return { error: 'פג תוקף אימות הזיהוי הדו-שלבי. יש להתחיל את ההתחברות מחדש.' };
  }
  // Braked: don't touch Garmin, and hand the same session back so the code isn't burned.
  if (garminBrakeRemaining() > 0) return { error: GARMIN_BRAKE_ERROR, resumeSessionId: sessionId, why: HELD };

  // Resume: the code was already accepted; only the exchange is left.
  if (session.ticket) return exchangeOrResume(session.ticket, session);

  try {

    const { cookies, csrf, signinParams } = session;
    const digits = normalizeMfaCode(code);
    if (digits.length < 4) return { error: 'קוד אימות שגוי. נסו שוב.' };

    const client = ssoClient('mfa_verify');

    // Submit MFA verification code
    const verifyUrl = `${SSO_ORIGIN}/sso/verifyMFA/loginEnterMfaCode?${signinParams}`;
    const formData = qs.stringify({
      'mfa-code': digits,
      _csrf: csrf,
      embed: 'true',
      fromPage: 'setupEnterMfaCode',
    });

    let res = await client.post(verifyUrl, formData, {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(cookies),
        Origin: SSO_ORIGIN,
        Referer: `${SSO_ORIGIN}/sso/verifyMFA/loginEnterMfaCode`,
        'User-Agent': USER_AGENT,
      },
    });

    let allCookies = [...cookies, ...extractCookies(res)];
    let html = res.data || '';

    // Follow redirects (up to 5) looking for the ticket
    let attempts = 0;
    while (res.status === 302 && attempts < 5) {
      const location = res.headers?.location || '';

      // Check if ticket is in the redirect URL itself
      const ticketInUrl = TICKET_RE.exec(location);
      if (ticketInUrl) return exchangeOrResume(ticketInUrl[1], session);

      const fullUrl = ssoUrl(location);
      res = await client.get(fullUrl, {
        headers: { Cookie: cookieHeader(allCookies), 'User-Agent': USER_AGENT },
      }) as any;
      allCookies.push(...extractCookies(res));
      html = res.data || '';
      attempts++;
    }

    const ticketMatch = TICKET_RE.exec(html);
    if (!ticketMatch) {
      // Status only: the page body is Garmin's SSO form (CSRF, session state).
      console.error('MFA verify - no ticket. Status:', res.status);
      reportGarminAuthFailure('mfa_verify', res.status, 'no-ticket');
      if (html.includes('incorrect') || html.includes('Invalid') || html.includes('invalid')) {
        return { error: 'קוד אימות שגוי. נסו שוב.', why: REFUSED };
      }
      return { error: 'אימות הזיהוי הדו-שלבי נכשל. יש להתחיל את ההתחברות מחדש.', why: REFUSED };
    }

    return exchangeOrResume(ticketMatch[1], session);
  } catch (err: any) {
    if (!err?.garminReported) reportGarminAuthFailure('mfa_verify', errorStatus(err), safePath(err?.config?.url));
    console.error('Garmin MFA verify error:', err?.name, err?.response?.status, err?.config?.url ? new URL(err.config.url).pathname : '');
    if (isRateLimited(err)) return limited(err);
    return { error: 'אימות הזיהוי הדו-שלבי נכשל. נסו שוב.', why: whyFailed(err) };
  }
}

/** A resume id that is expired, tampered with, or carries no ticket: a new code is needed. */
export const MFA_RESUME_EXPIRED_ERROR = 'פג תוקף ההתחברות. יש להתחיל את ההתחברות מחדש ולקבל קוד אימות חדש.';

/**
 * The tap after a rate-limited exchange (Q-191): the client sends `resumeSessionId` and no code.
 * Only the sealed ticket is exchanged — this never posts a code to Garmin's SSO, so a spent code
 * can't come back as "MFA verify - no ticket".
 */
export async function garminResumeMfa(resumeSessionId: string): ReturnType<typeof exchangeOrResume> {
  const session = decryptSession(resumeSessionId);
  if (!session?.ticket) return { error: MFA_RESUME_EXPIRED_ERROR };
  if (garminBrakeRemaining() > 0) return { error: GARMIN_BRAKE_ERROR, resumeSessionId, why: HELD };
  return exchangeOrResume(session.ticket, session);
}

/**
 * The ticket exchange, after Garmin accepted the code. On a persistent 429 the ticket is sealed
 * into a resume session (same expiry as the original) so the member's next tap retries only this
 * step. Whether Garmin still honours the ticket then is Garmin's call: a 429 at its gateway
 * should not have consumed it, but SSO tickets are short-lived — if it's gone, the exchange
 * answers 4xx and the member is told to start over.
 */
async function exchangeOrResume(
  ticket: string,
  session: MfaSession,
): Promise<{ success: true; tokens: Awaited<ReturnType<typeof exchangeTicketForTokens>> } | { error: string; resumeSessionId?: string; resumeUntil?: number; why?: TryFailure }> {
  try {
    const tokens = await exchangeTicketForTokens(ticket);
    return { success: true, tokens };
  } catch (err: unknown) {
    const e = err as { name?: string; config?: { url?: string } } | null;
    console.error('Garmin MFA exchange error:', e?.name, errorStatus(err), safePath(e?.config?.url));
    if (isRateLimited(err)) {
      const { exp, ...rest } = session;
      const kept = { ...limited(err), resumeSessionId: encryptSession({ ...rest, ticket }, exp) };
      // Our brake holds the next minute: a sign-in that ends before it does can't be finished, and nothing is promised.
      if (!kept.why.askedGarmin || !exp || exp - Date.now() <= BRAKE_MS) return kept;
      return { ...kept, error: garminFinishLaterError(exp), resumeUntil: exp };
    }
    if (session.ticket) return { error: 'אימות הזיהוי הדו-שלבי נכשל. יש להתחיל את ההתחברות מחדש.', why: whyFailed(err) };
    return { error: 'אימות הזיהוי הדו-שלבי נכשל. נסו שוב.', why: whyFailed(err) };
  }
}

/**
 * The public OAuth consumer key file (Garmin's mobile app key, hosted on S3), asked once per instance and kept CONSUMER_TTL_MS.
 * It is not on Garmin's host and never what Garmin limits, but a connect asked for it every time: one more outbound hop before
 * the call that is limited, and a way to fail (`oauth_consumer`). A failed read of a held copy falls back to it.
 */
const CONSUMER_TTL_MS = 6 * 60 * 60_000;
let consumerHeld: { value: { consumer_key: string; consumer_secret: string }; at: number } | null = null;
export const resetOauthConsumerCache = (): void => { consumerHeld = null; };
async function consumerFile(quiet: boolean): Promise<{ consumer_key: string; consumer_secret: string }> {
  if (consumerHeld && Date.now() - consumerHeld.at < CONSUMER_TTL_MS) return consumerHeld.value;
  try {
    const res = await oauthStep('oauth_consumer', OAUTH_CONSUMER_URL, quiet, () => garminCall({ op: 'oauth_consumer', endpoint: OAUTH_CONSUMER_URL }, () => axios.get(OAUTH_CONSUMER_URL, { timeout: OUTBOUND_TIMEOUT_MS.garmin })));
    const v = res.data;
    if (v && typeof v.consumer_key === 'string' && typeof v.consumer_secret === 'string') consumerHeld = { value: v, at: Date.now() };
    return v;
  } catch (err) {
    if (consumerHeld) return consumerHeld.value;
    throw err;
  }
}

/**
 * Ticket → OAuth1 → OAuth2. `loginUrl` must be the `service=` the ticket was
 * issued for: SSO tickets are bound to their service, so a ticket minted for the
 * native app's return URL is exchanged with that URL, not with `sso/embed`.
 */
export async function exchangeTicketForTokens(
  ticket: string,
  loginUrl: string = SSO_EMBED,
  /** `quiet`: no Sentry here; the thrown error carries `garminStep` / `garminPath` for the caller's own report. */
  { quiet = false }: { quiet?: boolean } = {},
): Promise<{ oauth1: any; oauth2: any }> {
  // The OAuth consumer credentials: the same file every time, so read once per instance (see `consumerFile`).
  const consumer = await consumerFile(quiet);

  // Get OAuth1 token
  const OAuth = require('oauth-1.0a');
  const oauth = new OAuth({
    consumer: { key: consumer.consumer_key, secret: consumer.consumer_secret },
    signature_method: 'HMAC-SHA1',
    hash_function(baseString: string, key: string) {
      return crypto.createHmac('sha1', key).update(baseString).digest('base64');
    },
  });

  const preAuthParams = {
    ticket,
    'login-url': loginUrl,
    'accepts-mfa-tokens': true,
  };
  const preAuthUrl = `${OAUTH_URL}/preauthorized?${qs.stringify(preAuthParams)}`;
  const requestData = { url: preAuthUrl, method: 'GET' };

  const oauth1Res = await oauthStep('oauth_preauthorized', preAuthUrl, quiet, () => garminCall({ op: 'oauth_preauthorized', endpoint: preAuthUrl }, () => axios.get(preAuthUrl, {
    timeout: OUTBOUND_TIMEOUT_MS.garmin,
    headers: { ...oauth.toHeader(oauth.authorize(requestData)), 'User-Agent': 'com.garmin.android.apps.connectmobile' },
  })));
  const oauth1 = qs.parse(oauth1Res.data);

  return exchangeOauth1ForTokens(oauth1 as unknown as OAuth1Token, consumer, quiet);
}

/** What the preauthorized call answers (its query string, parsed). Only these keys are ever kept. */
export interface OAuth1Token { oauth_token: string; oauth_token_secret: string; mfa_token?: string; mfa_expiration_timestamp?: string; domain?: string }

/**
 * The second half of the sign-in: OAuth1 → OAuth2 (`exchange/user/2.0`). Used by the ticket path above, and by the app, which makes the
 * `preauthorized` call itself from the member's phone (Garmin limits our shared server address on that one) and sends the answer here.
 * Never logs the token or secret: only the path of a failed step.
 */
export async function exchangeOauth1ForTokens(
  oauth1: OAuth1Token,
  consumer?: { consumer_key: string; consumer_secret: string },
  quiet = false,
): Promise<{ oauth1: OAuth1Token; oauth2: Record<string, unknown> }> {
  const OAuth = require('oauth-1.0a');
  const file = consumer ?? await consumerFile(quiet);
  const exchangeUrl = `${OAUTH_URL}/exchange/user/2.0`;
  const exchangeOauth = new OAuth({
    consumer: { key: file.consumer_key, secret: file.consumer_secret },
    signature_method: 'HMAC-SHA1',
    hash_function(baseString: string, key: string) {
      return crypto.createHmac('sha1', key).update(baseString).digest('base64');
    },
  });

  const exchangeRequestData = { url: exchangeUrl, method: 'POST' };
  const token = { key: oauth1.oauth_token as string, secret: oauth1.oauth_token_secret as string };
  const oauth2Res = await oauthStep('oauth_exchange', exchangeUrl, quiet, () => retryOn429(() => garminCall({ op: 'oauth_exchange', endpoint: exchangeUrl }, () => axios.post(exchangeUrl, null, {
    timeout: OUTBOUND_TIMEOUT_MS.garmin,
    // Fresh nonce/timestamp per attempt: a replayed OAuth1 signature is refused.
    headers: {
      ...exchangeOauth.toHeader(exchangeOauth.authorize(exchangeRequestData, token)),
      'User-Agent': 'com.garmin.android.apps.connectmobile',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  }))));

  return { oauth1, oauth2: oauth2Res.data };
}
