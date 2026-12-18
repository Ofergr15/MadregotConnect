/**
 * Client side of the Garmin MFA tap (Q-191). Browser-safe: no secrets, no Node APIs.
 *
 * The first tap sends the code with the login session. If Garmin accepted the code but the
 * ticket exchange was rate-limited, the answer carries `resumeSessionId` (the ticket, sealed).
 * The next tap sends ONLY that id: the code is spent, and re-submitting it is what produced
 * "MFA verify - no ticket" (auth-mfa.ts).
 */

export type MfaTapBody = { resumeSessionId: string } | { mfaCode: string; sessionId: string };

/** What a verify tap posts: a resume id wins and the used code is NOT re-sent. */
export function mfaTapBody(mfaCode: string, sessionId: string, resumeSessionId: string | null): MfaTapBody {
  return resumeSessionId ? { resumeSessionId } : { mfaCode, sessionId };
}

/** The resume id to keep after an answer: the new one, or none (a success, or a dead resume). */
export function nextResumeSessionId(data: unknown): string | null {
  const id = (data as { resumeSessionId?: unknown } | null)?.resumeSessionId;
  return typeof id === 'string' && id ? id : null;
}

/**
 * A resume that failed without handing back a new resume id can't be retried with this code:
 * the member has to sign in again for a fresh one.
 */
export function resumeNeedsRestart(sentResume: boolean, ok: boolean, data: unknown): boolean {
  return sentResume && !ok && nextResumeSessionId(data) === null;
}
