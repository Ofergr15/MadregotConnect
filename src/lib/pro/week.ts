/**
 * Roi 12.12 item 4 — the native "מקצועי" tab's coach sections (focus / strength / nutrition) for one
 * plan week (Sunday). Stored by staff in `pro_weeks` (migration 410), one row per week; read by
 * GET /api/pro/week (members) and written by PUT /api/admin/pro/week (staff). Contract:
 * docs/native-contracts/pro-week.md. Pure rules here; the routes do the I/O.
 *
 * `done` on a strength session is never stored: it is the caller's own strength activity on the
 * planned day or the day after (lib/activities/strength-adherence.ts), so each runner sees their own.
 */
import { isCalendarDate } from '@/lib/calendar-date';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { strengthVerdicts, type StrengthDay } from '@/lib/activities/strength-adherence';

export const PRO_WEEK_FEATURE = 'native_pro_tab' as const;
export const PRO_WEEKS_TABLE = 'pro_weeks';

export interface FocusItem { date: string; title: string; note: string | null }
export interface StrengthPlanned { date: string; title: string; exercises: number | null; note: string | null }
export interface ProWeekInput {
  weekStart: string;
  focus: { why: string | null; items: FocusItem[] } | null;
  strength: { target: number; durationMin: number | null; sessions: StrengthPlanned[] } | null;
  nutrition: { title: string; body: string } | null;
}

export interface ProWeekRow {
  week_start_date: string;
  focus: unknown;
  strength: unknown;
  nutrition: unknown;
  author_id: string | null;
}

const MAX_TEXT = 2000;
const MAX_TITLE = 200;
const MAX_ITEMS = 14;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const posInt = (v: unknown, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null;

/** The days of the plan week, inclusive (Sunday..Saturday). */
export function weekBounds(weekStart: string): { weekStart: string; weekEnd: string } {
  return { weekStart, weekEnd: addDaysToDateStr(weekStart, 6) };
}

function inWeek(date: unknown, weekStart: string): date is string {
  return typeof date === 'string' && isCalendarDate(date) && date >= weekStart && date <= addDaysToDateStr(weekStart, 6);
}

/** Validate a staff PUT body. Dates must fall inside the week; absent sections are null (= hidden). */
export function parseProWeekInput(raw: unknown): Parsed<ProWeekInput> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'body must be an object' };
  const b = raw as Record<string, unknown>;
  const ws = b.weekStart;
  if (typeof ws !== 'string' || !isCalendarDate(ws) || planWeekStartOf(ws) !== ws) {
    return { ok: false, error: 'weekStart must be a Sunday YYYY-MM-DD' };
  }

  let focus: ProWeekInput['focus'] = null;
  if (b.focus != null) {
    const f = b.focus as Record<string, unknown>;
    const items = Array.isArray(f.items) ? f.items : [];
    if (items.length > MAX_ITEMS) return { ok: false, error: `focus.items: at most ${MAX_ITEMS}` };
    const out: FocusItem[] = [];
    for (const i of items as Array<Record<string, unknown>>) {
      const title = text(i?.title, MAX_TITLE);
      if (!inWeek(i?.date, ws) || !title) return { ok: false, error: 'focus.items need a date inside the week and a title' };
      out.push({ date: i.date as string, title, note: text(i.note, MAX_TEXT) });
    }
    focus = { why: text(f.why, MAX_TEXT), items: out.sort((a, c) => a.date.localeCompare(c.date)) };
  }

  let strength: ProWeekInput['strength'] = null;
  if (b.strength != null) {
    const s = b.strength as Record<string, unknown>;
    const sessions = Array.isArray(s.sessions) ? s.sessions : [];
    if (sessions.length > MAX_ITEMS) return { ok: false, error: `strength.sessions: at most ${MAX_ITEMS}` };
    const out: StrengthPlanned[] = [];
    for (const x of sessions as Array<Record<string, unknown>>) {
      const title = text(x?.title, MAX_TITLE);
      if (!inWeek(x?.date, ws) || !title) return { ok: false, error: 'strength.sessions need a date inside the week and a title' };
      if (x.exercises != null && posInt(x.exercises, 100) == null) return { ok: false, error: 'strength.sessions[].exercises must be an integer 0–100' };
      out.push({ date: x.date as string, title, exercises: posInt(x.exercises, 100), note: text(x.note, MAX_TEXT) });
    }
    const target = s.target == null ? out.length : posInt(s.target, 14);
    if (target == null) return { ok: false, error: 'strength.target must be an integer 0–14' };
    if (s.durationMin != null && posInt(s.durationMin, 600) == null) return { ok: false, error: 'strength.durationMin must be an integer 0–600' };
    strength = { target, durationMin: posInt(s.durationMin, 600), sessions: out.sort((a, c) => a.date.localeCompare(c.date)) };
  }

  let nutrition: ProWeekInput['nutrition'] = null;
  if (b.nutrition != null) {
    const n = b.nutrition as Record<string, unknown>;
    const title = text(n.title, MAX_TITLE), body = text(n.body, MAX_TEXT);
    if (!title || !body) return { ok: false, error: 'nutrition needs a title and a body' };
    nutrition = { title, body };
  }

  return { ok: true, value: { weekStart: ws, focus, strength, nutrition } };
}

export function toRow(input: ProWeekInput, authorId: string | null) {
  return {
    week_start_date: input.weekStart,
    focus: input.focus,
    strength: input.strength,
    nutrition: input.nutrition,
    author_id: authorId,
    updated_at: new Date().toISOString(),
  };
}

/**
 * The GET answer. No row → just the week (the app shows each section's calm "nothing this week").
 * Stored jsonb is re-validated through the same parser, so a hand-edited row can't break the app.
 */
export function buildProWeek(
  weekStart: string,
  row: ProWeekRow | null,
  authorName: string | null,
  mySessions: StrengthDay[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...weekBounds(weekStart) };
  if (!row) return out;
  const parsed = parseProWeekInput({ weekStart, focus: row.focus, strength: row.strength, nutrition: row.nutrition });
  if (!parsed.ok) return out;
  const { focus, strength, nutrition } = parsed.value;
  if (authorName) out.author = { name: authorName };
  if (focus) out.focus = focus;
  if (strength) {
    const verdicts = strengthVerdicts(strength.sessions.map((s) => s.date), mySessions);
    // strengthVerdicts sorts by date and so do the sessions: index i answers session i.
    out.strength = {
      target: strength.target,
      durationMin: strength.durationMin,
      sessions: strength.sessions.map((s, i) => ({ ...s, done: verdicts[i]?.done === true })),
    };
  }
  if (nutrition) out.nutrition = nutrition;
  return out;
}
