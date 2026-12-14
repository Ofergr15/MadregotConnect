/**
 * Roi 12.12 item 12 — content tools for Dan (professional) and the academy manager: one quick
 * entry for an event, a Zoom link or a content item, aimed at the club, the academy or one pack.
 * Table `content_items` (migration 407). Flag `content_items` (club scope, default off).
 *
 * Who writes: staff (admin / coach / academy coach) and the academy manager. A caller who is the
 * academy manager but not staff may only aim at the academy. Pure validation lives here; the route
 * does the reads.
 */
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { isCalendarDate } from '@/lib/calendar-date';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

export const CONTENT_ITEMS_FEATURE = 'content_items' as const;
export const CONTENT_ITEMS_TABLE = 'content_items';
export const CONTENT_KINDS = ['event', 'zoom', 'content'] as const;
export const CONTENT_AUDIENCES = ['club', 'academy', 'pack'] as const;
/** Migration 421: NULL for every item before it; 'white_paper' = a file in the "מקצועי" tab (lib/pro/white-papers.ts). */
export const CONTENT_CATEGORIES = ['white_paper'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];
export type ContentAudience = (typeof CONTENT_AUDIENCES)[number];

export async function contentItemsOn(db?: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([CONTENT_ITEMS_FEATURE], db as never);
    if (failed) return false;
    return resolveClubScope(CONTENT_ITEMS_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

export interface ContentInput {
  kind: ContentKind;
  title: string;
  body: string | null;
  date: string | null;
  startTime: string | null;
  link: string | null;
  audience: ContentAudience;
  packId: string | null;
}

export interface ContentItem extends ContentInput {
  id: string;
  eventId: string | null;
  createdBy: string | null;
  createdAt: string;
  /** Migration 421; null before it and for every item that isn't a white paper. */
  category: string | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Validate a POST body. Returns the clean input or the first error. */
export function parseContentInput(body: unknown): { ok: true; input: ContentInput } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const kind = str(b.kind);
  if (!(CONTENT_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `kind must be one of ${CONTENT_KINDS.join(', ')}` };
  const title = str(b.title);
  if (!title || title.length > 200) return { ok: false, error: 'title is required (≤ 200 chars)' };
  const bodyText = str(b.body) || null;
  if (bodyText && bodyText.length > 5000) return { ok: false, error: 'body must be ≤ 5000 chars' };
  const date = str(b.date) || null;
  if (date && !isCalendarDate(date)) return { ok: false, error: 'date must be YYYY-MM-DD' };
  if (kind !== 'content' && !date) return { ok: false, error: 'date is required for an event or a zoom' };
  const startTime = str(b.startTime) || null;
  if (startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) return { ok: false, error: 'startTime must be HH:MM' };
  const link = str(b.link) || null;
  if (link) {
    let ok = false;
    try { ok = new URL(link).protocol === 'https:'; } catch { ok = false; }
    if (!ok) return { ok: false, error: 'link must be an https URL' };
  }
  if (kind === 'zoom' && !link) return { ok: false, error: 'link is required for a zoom' };
  const audience = str(b.audience) || 'club';
  if (!(CONTENT_AUDIENCES as readonly string[]).includes(audience)) return { ok: false, error: `audience must be one of ${CONTENT_AUDIENCES.join(', ')}` };
  const packId = str(b.packId) || null;
  if (audience === 'pack' && !packId) return { ok: false, error: 'packId is required when audience is pack' };
  return {
    ok: true,
    input: { kind: kind as ContentKind, title, body: bodyText, date, startTime, link, audience: audience as ContentAudience, packId: audience === 'pack' ? packId : null },
  };
}

/** May this caller aim at this audience? Staff: every audience. Academy manager (not staff): academy only. */
export function mayPublishTo(caller: { isStaff: boolean; isManager: boolean }, audience: ContentAudience): boolean {
  if (caller.isStaff) return true;
  return caller.isManager && audience === 'academy';
}

export function toRow(input: ContentInput, createdBy: string | null): Record<string, unknown> {
  return {
    kind: input.kind, title: input.title, body: input.body, date: input.date, start_time: input.startTime,
    link: input.link, audience: input.audience, pack_id: input.packId, created_by: createdBy,
  };
}

/** The calendar row for a club-wide event / zoom (events table, migrations 055 + 211). */
export function eventRowFor(input: ContentInput): Record<string, unknown> | null {
  if (input.kind === 'content' || input.audience !== 'club' || !input.date) return null;
  return {
    kind: input.kind === 'zoom' ? 'zoom' : 'social',
    name: input.title,
    description: input.body,
    date: input.date,
    start_time: input.startTime,
    location: input.kind === 'zoom' ? 'Zoom' : '',
    website: input.link,
    status: 'published',
  };
}

export function fromRow(r: Record<string, unknown>): ContentItem {
  return {
    id: String(r.id),
    kind: r.kind as ContentKind,
    title: String(r.title ?? ''),
    body: (r.body as string | null) ?? null,
    date: (r.date as string | null) ?? null,
    startTime: r.start_time ? String(r.start_time).slice(0, 5) : null,
    link: (r.link as string | null) ?? null,
    audience: r.audience as ContentAudience,
    packId: (r.pack_id as string | null) ?? null,
    eventId: (r.event_id as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    createdAt: String(r.created_at ?? ''),
    category: (r.category as string | null) ?? null,
  };
}
