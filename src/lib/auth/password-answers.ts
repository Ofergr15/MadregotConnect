import { NextResponse } from 'next/server';
import { PasswordKnown } from '@/lib/auth/member-password';
import { PasswordBusy } from '@/lib/auth/password-hash';

/** The answers of the routes about a password a member chooses. `code` is what the app and the website read. */
export const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
export const refuse = (code: string, status: number) => answer({ error: code, code }, status);

/** The code only: a database error can quote the row. */
export function passwordFailed(name: string, err: unknown): Response {
  if (err instanceof PasswordBusy) return refuse('busy', 503);
  if (err instanceof PasswordKnown) return refuse('known_password', 400);
  console.error(`[${name}] failed`, (err as { code?: string } | null)?.code ?? 'failed');
  return refuse('unavailable', 503);
}
