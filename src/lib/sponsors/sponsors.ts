/**
 * Sponsors (Roi 12.12 item 18, flag `native_sponsors`) — the rules behind GET /api/sponsors, apart
 * from the route so they can be tested. Contract: docs/native-contracts/sponsors.md. Table
 * `sponsors`, migration 412.
 */

export const SPONSORS_FEATURE = 'native_sponsors' as const;
export const SPONSORS_TABLE = 'sponsors';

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
