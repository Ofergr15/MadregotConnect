/**
 * Personal AI coach chat — the club's side of the bill: one off switch and one monthly token cap for every member
 * together. The per-member caps in ./limits.ts bound one member's day; nothing there bounds the club's month, and the
 * model key is paid per token (the same Anthropic key may also serve the plan parser, so an empty key stops more than
 * this chat).
 *
 * Both live in `app_settings` under AI_COACH_SETTINGS_KEY, as JSON, so the owner can change them in the Supabase table
 * editor without a redeploy:
 *
 *   {"enabled": false}                  pauses the chat for everyone (503 `ai_paused`)
 *   {"monthlyTokenCap": 5000000}        lowers or raises the club's monthly cap (429 `club_monthly_limit`)
 *
 * No row → on, with MONTHLY_CLUB_TOKEN_CAP. A row that can't be read or parsed pauses the chat: someone tried to change
 * it, and a typo must never remove the cap. Usage is summed from `ai_coach_messages` for the Israel calendar month;
 * clearing the chat blanks this month's rows instead of deleting them (service.ts), so it can't reset the count.
 */
import type { createServerClient } from '@/lib/supabase/server';
import { AI_COACH_MESSAGES_TABLE } from './limits';

type Db = ReturnType<typeof createServerClient>;

export const AI_COACH_SETTINGS_KEY = 'ai_coach';

/**
 * Input + output tokens for the whole club per Israel calendar month, all members together. About $20 a month on
 * Claude Haiku 4.5 (almost all of it input at $1 per million), roughly twice the expected use of 10 members asking
 * 3 questions a day. A member who reaches it is told the coach is resting until next month.
 */
export const MONTHLY_CLUB_TOKEN_CAP = 20_000_000;

/** Rows read per page when summing the month (PostgREST caps a select at 1000 and calls it success). */
const PAGE = 1000;

export interface ClubSettings { enabled: boolean; monthlyTokenCap: number }

export const DEFAULT_CLUB_SETTINGS: ClubSettings = { enabled: true, monthlyTokenCap: MONTHLY_CLUB_TOKEN_CAP };
const PAUSED: ClubSettings = { enabled: false, monthlyTokenCap: 0 };

/** The stored value → settings. Missing → defaults. Unparsable → paused. `enabled` is off only when it says so. */
export function parseClubSettings(raw: string | null | undefined): ClubSettings {
  if (raw == null || String(raw).trim() === '') return DEFAULT_CLUB_SETTINGS;
  let v: unknown;
  try { v = JSON.parse(String(raw)); } catch { return PAUSED; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return PAUSED;
  const o = v as Record<string, unknown>;
  const off = o.enabled === false || (typeof o.enabled === 'string' && ['false', 'off', 'no'].includes(o.enabled.trim().toLowerCase()));
  let cap = MONTHLY_CLUB_TOKEN_CAP;
  if ('monthlyTokenCap' in o) {
    const n = Number(o.monthlyTokenCap);
    if (!Number.isFinite(n) || n < 0) return PAUSED;
    cap = Math.floor(n);
  }
  return { enabled: !off, monthlyTokenCap: cap };
}

export async function readClubSettings(db: Db): Promise<ClubSettings> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', AI_COACH_SETTINGS_KEY).maybeSingle();
  if (error) return PAUSED;
  return parseClubSettings((data as { value?: string } | null)?.value ?? null);
}

/** `2026-12-16` → `2026-12-01`. */
export const monthStartOf = (israelDay: string): string => `${israelDay.slice(0, 7)}-01`;

/** Seconds until the next Israel month starts (whole days are enough for a Retry-After). */
export function secondsToNextIsraelMonth(israelDay: string, secondsToMidnight: number): number {
  const [y, m, d] = israelDay.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Math.max(1, (daysInMonth - d) * 86_400 + secondsToMidnight);
}

/** Every member's input + output tokens since `fromDay` (an Israel date), paged so no row is dropped. */
export async function clubTokensSince(db: Db, fromDay: string): Promise<number> {
  let total = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from(AI_COACH_MESSAGES_TABLE)
      .select('id, input_tokens, output_tokens')
      .gte('day', fromDay)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data || []) as Array<{ input_tokens: number | null; output_tokens: number | null }>;
    for (const r of rows) total += (r.input_tokens || 0) + (r.output_tokens || 0);
    if (rows.length < PAGE) return total;
  }
}

export type ClubDecision =
  | { ok: true }
  | { ok: false; code: 'ai_paused' }
  | { ok: false; code: 'club_monthly_limit'; retryAfterSec: number };

export function clubDecision(settings: ClubSettings, usedThisMonth: number, retryAfterSec: number): ClubDecision {
  if (!settings.enabled) return { ok: false, code: 'ai_paused' };
  if (usedThisMonth >= settings.monthlyTokenCap) return { ok: false, code: 'club_monthly_limit', retryAfterSec };
  return { ok: true };
}
