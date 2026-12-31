// ═════════════════════════════════════════════════════════════════════════════
// ACADEMY COACH INVITES — a coach invites a would-be trainee by email; the mail
// carries a one-time token; the trainee joins through that token (migration 375).
//
// Pure half. Rules:
//  - the token is 32 hex chars (same shape as every other invite token) and is
//    stored ONLY as sha256 — the raw value exists in the mail link and nowhere else;
//  - an invite is good for INVITE_TTL_DAYS, once, until revoked;
//  - the join is TOKEN-SCOPED and EMAIL-BOUND: the signed-in athlete's email must be
//    the invited one, so a forwarded link joins nobody else;
//  - joining never pairs: the trainee is marked accepted with the inviting coach as
//    the suggestion, and the manager pairs (the academy hierarchy, 2026-10-06).
// ═════════════════════════════════════════════════════════════════════════════

import { createHash, randomBytes } from 'crypto';
import { APP_URL } from '@/lib/constants';
import { INVITE_TTL_DAYS, looksLikeToken } from './intake';

export { looksLikeToken };

export interface CoachInviteRow {
  id: string;
  coach_id: string;
  email: string;
  name: string | null;
  note: string | null;
  token_hash: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_athlete_id: string | null;
  revoked_at: string | null;
}

export type InviteState = 'pending' | 'accepted' | 'revoked' | 'expired';

export function mintToken(): string {
  return randomBytes(16).toString('hex');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function expiresAtFrom(now: Date): string {
  return new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000).toISOString();
}

export function coachInviteUrl(token: string, base = APP_URL): string {
  return `${base}/academy/join?invite=${token}`;
}

/** Trimmed, lower-cased, and plausibly an address — else null. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function inviteState(row: Pick<CoachInviteRow, 'accepted_at' | 'revoked_at' | 'expires_at'>, now = new Date()): InviteState {
  if (row.accepted_at) return 'accepted';
  if (row.revoked_at) return 'revoked';
  return new Date(row.expires_at).getTime() < now.getTime() ? 'expired' : 'pending';
}

/** "d***@example.com": enough for the invitee to recognise, nothing for a stranger with the link. */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) return '***';
  return `${user.slice(0, 1)}***@${domain}`;
}

/** What a coach's list shows: never the token hash. */
export function toPublicInvite(row: CoachInviteRow, now = new Date()) {
  return {
    id: row.id,
    coachId: row.coach_id,
    email: row.email,
    name: row.name,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    state: inviteState(row, now),
    acceptedAthleteId: row.accepted_athlete_id,
  };
}
