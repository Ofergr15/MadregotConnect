import type { SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { createServerClient } from '@/lib/supabase/server';

export type Body = Record<string, unknown>;

/** Both switches in one read: the flow promises a mail for a "no", so without that mail it is off. */
export async function joinFlowOn(db: SupabaseClient): Promise<boolean> {
  const { rows } = await readClubEnablementRows(['native_join_flow', 'signup_rejection_mail'], db);
  return !!rows && resolveClubScope('native_join_flow', rows);
}

/**
 * For today's sign-in, which must not wait for a switch or fail by it: the answer, or `false` (as today) when
 * it cannot be read or takes longer than `ms`. Never throws.
 */
export function joinFlowOnWithin(db: SupabaseClient, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<boolean>((done) => { timer = setTimeout(() => done(false), ms); });
  return Promise.race([joinFlowOn(db).catch(() => false), late]).finally(() => clearTimeout(timer));
}

export const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
/** `code` is what the app reads (docs/api-errors.md); here it is the same word as `error`. */
export const refuse = (error: string, status: number) => answer({ error, code: error }, status);

/**
 * One shape for the join routes: off = 404 before anything is read; any failure = 500 `failed`.
 * Only the error's code is logged. A database error can quote the row, and the row has a birth date.
 */
export function joinRoute(name: string, handle: (db: SupabaseClient, body: Body, request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    try {
      const db = createServerClient() as unknown as SupabaseClient;
      if (!(await joinFlowOn(db))) return refuse('off', 404);
      const raw = await request.json().catch(() => null);
      return await handle(db, raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Body) : {}, request);
    } catch (err) {
      return failed(name, err);
    }
  };
}

export function failed(name: string, err: unknown): Response {
  const code = (err as { code?: unknown } | null)?.code;
  const safe = new Error(`${name}: ${typeof code === 'string' ? code : 'failed'}`);
  console.error(`[${name}] ${safe.message}`);
  reportRouteError(name, safe);
  return refuse('failed', 500);
}
