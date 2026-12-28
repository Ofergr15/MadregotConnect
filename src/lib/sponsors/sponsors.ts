/**
 * Sponsors (Roi 12.12 item 18, flag `native_sponsors`) — the rules behind GET /api/sponsors, apart
 * from the route so they can be tested. Contract: docs/native-contracts/sponsors.md. Table
 * `sponsors`, migration 412.
 */

export const SPONSORS_FEATURE = 'native_sponsors' as const;
export const SPONSORS_TABLE = 'sponsors';
/** The cards. The club's own list (placement 'club', lib/sponsors/club) is an admin's, so staff neither see nor touch it here. */
export const CARD_PLACEMENTS = ['home', 'event'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SponsorPlacement = { placement: 'home' } | { placement: 'event'; eventId: string };

/** `?placement=home` or `?placement=event&eventId=<uuid>`; anything else is a 400 with this message. */
export function parsePlacement(sp: URLSearchParams): { ok: true; value: SponsorPlacement } | { ok: false; error: string } {
  const p = sp.get('placement');
  if (p === 'home') return { ok: true, value: { placement: 'home' } };
  if (p === 'event') {
    const id = sp.get('eventId') || '';
    if (!UUID_RE.test(id)) return { ok: false, error: 'eventId must be a uuid' };
    return { ok: true, value: { placement: 'event', eventId: id } };
  }
  return { ok: false, error: 'placement must be home or event' };
}

export interface SponsorRow {
  id: string;
  name: string | null;
  tagline: string | null;
  logo_url: string | null;
  link: string | null;
  active_from: string | null;
  active_until: string | null;
  sort_order: number | null;
  created_at: string | null;
}

/** The card's item. Absent optional fields are `null`, never a missing key. */
export interface Sponsor { id: string; name: string; tagline: string | null; logoUrl: string | null; link: string | null }

/** Only an https URL leaves the server (the table checks it too; this is the belt to that brace). */
export function httpsOnly(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    return new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
}

const nonEmpty = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

/** Rows live on `today` (Israel date, inclusive window), in sort order, as the card's items. */
export function toSponsors(rows: SponsorRow[], today: string): Sponsor[] {
  return rows
    .filter((r) => nonEmpty(r.name) && (!r.active_from || r.active_from <= today) && (!r.active_until || r.active_until >= today))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
    .map((r) => ({
      id: r.id,
      name: nonEmpty(r.name)!,
      tagline: nonEmpty(r.tagline),
      logoUrl: httpsOnly(r.logo_url),
      link: httpsOnly(r.link),
    }));
}

// ── staff writes (set 13.12 B6): /api/sponsors/manage ─────────────────────────────────────────────

export const SPONSOR_STAFF_COLS = 'id, name, tagline, logo_url, link, placement, event_id, active_from, active_until, sort_order, created_at';

export interface SponsorStaffRow extends SponsorRow { placement: string; event_id: string | null }

/** What staff see: every field, every row (out-of-window included), with `live` = served today. */
export interface StaffSponsor extends Sponsor {
  placement: 'home' | 'event';
  eventId: string | null;
  activeFrom: string | null;
  activeUntil: string | null;
  sortOrder: number;
  live: boolean;
}

export function toStaffSponsor(r: SponsorStaffRow, today: string): StaffSponsor {
  return {
    id: r.id,
    name: String(r.name ?? ''),
    tagline: nonEmpty(r.tagline),
    logoUrl: httpsOnly(r.logo_url),
    link: httpsOnly(r.link),
    placement: r.placement === 'event' ? 'event' : 'home',
    eventId: r.event_id ?? null,
    activeFrom: r.active_from ? String(r.active_from).slice(0, 10) : null,
    activeUntil: r.active_until ? String(r.active_until).slice(0, 10) : null,
    sortOrder: r.sort_order ?? 0,
    live: toSponsors([r], today).length === 1,
  };
}

/** The table's columns a staff write may set. */
export interface SponsorWrite {
  name: string;
  tagline: string | null;
  logo_url: string | null;
  link: string | null;
  placement: 'home' | 'event';
  event_id: string | null;
  active_from: string | null;
  active_until: string | null;
  sort_order: number;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const realYmd = (v: string) => {
  if (!YMD.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
export const isSponsorId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/**
 * A staff POST body (no `base`) or PATCH body (`base` = the row as it is). Every body field is checked; on a
 * PATCH an absent key keeps the row's value and `null` clears an optional one. The merged row must hold the
 * table's CHECKs (an event row has an event, a home row none; from ≤ until), so a bad write is a 400 naming
 * the fields, not a 500 from Postgres.
 */
export function validSponsorWrite(body: unknown, base?: SponsorWrite): { ok: true; value: SponsorWrite } | { ok: false; fields: string[] } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, fields: ['body'] };
  const b = body as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
  const fields: string[] = [];
  const out: SponsorWrite = base ? { ...base } : {
    name: '', tagline: null, logo_url: null, link: null, placement: 'home', event_id: null, active_from: null, active_until: null, sort_order: 0,
  };
  const text = (k: string, col: 'tagline', max: number) => {
    if (!has(k)) return;
    const v = b[k];
    if (v === null || v === '') { out[col] = null; return; }
    if (typeof v !== 'string' || Array.from(v.trim()).length > max) { fields.push(k); return; }
    out[col] = v.trim() || null;
  };
  const url = (k: string, col: 'logo_url' | 'link') => {
    if (!has(k)) return;
    const v = b[k];
    if (v === null || v === '') { out[col] = null; return; }
    if (typeof v !== 'string' || !/^https:\/\//i.test(v.trim()) || !httpsOnly(v.trim())) { fields.push(k); return; }
    out[col] = v.trim();
  };
  const date = (k: string, col: 'active_from' | 'active_until') => {
    if (!has(k)) return;
    const v = b[k];
    if (v === null || v === '') { out[col] = null; return; }
    if (typeof v !== 'string' || !realYmd(v)) { fields.push(k); return; }
    out[col] = v;
  };

  if (has('name') || !base) {
    const v = b.name;
    const t = typeof v === 'string' ? v.trim() : '';
    if (!t || Array.from(t).length > 120) fields.push('name'); else out.name = t;
  }
  text('tagline', 'tagline', 200);
  url('logoUrl', 'logo_url');
  url('link', 'link');
  if (has('placement') || !base) {
    if (b.placement === 'home' || b.placement === 'event') out.placement = b.placement; else fields.push('placement');
  }
  if (has('eventId')) {
    if (b.eventId === null) out.event_id = null;
    else if (isSponsorId(b.eventId)) out.event_id = b.eventId;
    else fields.push('eventId');
  }
  // Moving a row to home drops its event; an event row needs one.
  if (out.placement === 'home' && !has('eventId')) out.event_id = null;
  if (!fields.includes('placement') && !fields.includes('eventId')) {
    if (out.placement === 'event' && !out.event_id) fields.push('eventId');
    if (out.placement === 'home' && out.event_id) fields.push('eventId');
  }
  date('activeFrom', 'active_from');
  date('activeUntil', 'active_until');
  if (!fields.includes('activeFrom') && !fields.includes('activeUntil') && out.active_from && out.active_until && out.active_from > out.active_until) {
    fields.push('activeUntil');
  }
  if (has('sortOrder')) {
    const n = b.sortOrder;
    if (typeof n !== 'number' || !Number.isInteger(n) || Math.abs(n) > 100_000) fields.push('sortOrder'); else out.sort_order = n;
  }
  if (fields.length) return { ok: false, fields: [...new Set(fields)] };
  return { ok: true, value: out };
}
