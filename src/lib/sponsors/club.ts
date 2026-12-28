/**
 * The club's own list of sponsors (item 138): what may be written. Pure: the page and the server read the same
 * rules. Who a text is for: ./club-audience. A row of the list has `placement = 'club'` in the table `sponsors`; the cards of 412 (home / event) are apart.
 */

export const CLUB_PLACEMENT = 'club';
export const KINDS = ['gear', 'benefit'] as const;
export type SponsorKind = (typeof KINDS)[number];
/** In the order a member who is in more than one sees them. */
export const AUDIENCES = ['core', 'new', 'academy', 'packs'] as const;
export type Audience = (typeof AUDIENCES)[number];
export type Benefits = Record<Audience, string>;

export const MAX_NAME = 120;
export const MAX_BENEFIT = 500;
export const MAX_LOGO = 5 * 1024 * 1024;
/** A logo in the bucket: an id of ours and its type. */
export const LOGO_PATH = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$/;

/** One business under two spellings is still one. */
export const sameName = (name: string | null | undefined) => (name ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export interface SponsorPatch { name?: string; kind?: SponsorKind | null; is_open?: boolean; signed?: boolean; sort_order?: number; logo_path?: string | null }
export type Written = { ok: true; row: SponsorPatch; benefits: Partial<Benefits> } | { ok: false; fields: string[] };

/** The `updatedAt` of a sponsor, as the list gave it: a save sends it back untouched. */
const VERSION = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d(?::?\d\d)?)$/;
export const isVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v) && !Number.isNaN(Date.parse(v));

/** What is in the body is checked and written; what is not in it stays. Only a new sponsor needs a name. */
export function readWrite(body: Record<string, unknown>, isNew: boolean): Written {
  const row: SponsorPatch = {};
  const benefits: Partial<Benefits> = {};
  const bad: string[] = [];
  const flag = (key: string, col: 'is_open' | 'signed') => { const v = body[key]; if (v === undefined) return; if (typeof v === 'boolean') row[col] = v; else bad.push(key); };
  if (isNew || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    if (name && [...name].length <= MAX_NAME) row.name = name; else bad.push('name');
  }
  if (body.kind !== undefined) { if (body.kind === null || (KINDS as readonly unknown[]).includes(body.kind)) row.kind = body.kind as SponsorKind | null; else bad.push('kind'); }
  flag('open', 'is_open'); flag('signed', 'signed');
  if (body.sortOrder !== undefined) { const n = body.sortOrder; if (typeof n === 'number' && Number.isInteger(n) && Math.abs(n) <= 100_000) row.sort_order = n; else bad.push('sortOrder'); }
  if (body.logo !== undefined) { if (body.logo === null || (typeof body.logo === 'string' && LOGO_PATH.test(body.logo))) row.logo_path = body.logo; else bad.push('logo'); }
  if (body.benefits !== undefined) {
    if (!body.benefits || typeof body.benefits !== 'object' || Array.isArray(body.benefits)) bad.push('benefits');
    else for (const [who, v] of Object.entries(body.benefits)) {
      const text = v === null ? '' : typeof v === 'string' ? v.trim() : null;
      if ((AUDIENCES as readonly string[]).includes(who) && text !== null && [...text].length <= MAX_BENEFIT) benefits[who as Audience] = text;
      else bad.push(`benefits.${who}`);
    }
  }
  return bad.length ? { ok: false, fields: bad } : { ok: true, row, benefits };
}
