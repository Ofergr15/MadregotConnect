import { createHmac, timingSafeEqual } from 'crypto';

// Race Pace: a server-signed mark of when the server last answered this runner. Every GET and POST hands out a fresh
// one, the game holds the one it had when a run started, and a save must bring it back. A run may not claim more play
// time than has passed since its mark was signed.
//
// Signed with ENCRYPTION_KEY under its own label (as src/lib/auth/action-token.ts), so no new secret is needed. An
// unusable key makes signing and checking both fail, so saves fail closed; the game itself still plays.

const VERSION = 'r1';
const LABEL = 'race-pace-run-v1';
/** A mark this old is no longer taken: a screen left open overnight saves nothing until it reads the board again. */
export const RUN_TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Clock skew and the time between the server signing and the game's clock starting. */
const SLACK_MS = 5_000;

function keyMaterial(): string | null {
  const key = process.env.ENCRYPTION_KEY;
  if (!key || key.length < 32) return null;
  return `${key}:${LABEL}`;
}

const mac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64url');
const encode = (athleteId: string) => Buffer.from(athleteId, 'utf8').toString('base64url');

/** A mark for this runner, or null when the key is unusable. */
export function signRunToken(athleteId: string | null | undefined, nowMs = Date.now()): string | null {
  const secret = keyMaterial();
  const id = (athleteId ?? '').trim();
  if (!secret || !id) return null;
  const body = `${VERSION}.${encode(id)}.${nowMs}`;
  return `${body}.${mac(secret, body)}`;
}

export type RunTokenCheck = { ok: true } | { ok: false; error: 'run_token' | 'duration' };

/** Whether a save may stand on this mark: ours, for this runner, not too old, and old enough for the time played. */
export function checkRunToken(token: unknown, athleteId: string, durationMs: number, nowMs = Date.now()): RunTokenCheck {
  const secret = keyMaterial();
  if (!secret || typeof token !== 'string' || token.length > 400) return { ok: false, error: 'run_token' };
  const parts = token.split('.');
  if (parts.length !== 4) return { ok: false, error: 'run_token' };
  const [version, who, issuedAt, provided] = parts;
  if (version !== VERSION) return { ok: false, error: 'run_token' };
  const a = Buffer.from(provided);
  const b = Buffer.from(mac(secret, `${version}.${who}.${issuedAt}`));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: 'run_token' };
  if (who !== encode(athleteId.trim())) return { ok: false, error: 'run_token' };
  const issued = Number(issuedAt);
  if (!Number.isFinite(issued) || issued <= 0 || issued - nowMs > 60_000) return { ok: false, error: 'run_token' };
  if (nowMs - issued > RUN_TOKEN_MAX_AGE_MS) return { ok: false, error: 'run_token' };
  // A pause only adds time that passed, so a long pause or a late send never trips this.
  if (durationMs > nowMs - issued + SLACK_MS) return { ok: false, error: 'duration' };
  return { ok: true };
}
