import { randomUUID } from 'node:crypto';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isCoreRunner } from '@/lib/core-runner';
import { errorCode } from '@/lib/errors/swallowed';
import { adminSwitchGate } from '@/lib/file-library/gate';
import { noBucket, NotSetUp, readHead, Refused } from '@/lib/file-library/store';
import { TYPES } from '@/lib/file-library/types';
import { isMissingColumn, isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';
import { AUDIENCES, CLUB_PLACEMENT, LOGO_PATH, MAX_LOGO, sameName, type Audience, type Benefits, type SponsorKind, type SponsorPatch } from './club';
import { audiencesOf, type ReaderRow } from './club-audience';
import { SPONSORS_TABLE } from './sponsors';

/**
 * The club's sponsors (item 138): the list an admin opens, closes and edits, and what a member is given of it. Tables and bucket:
 * supabase/drafts/club_sponsors.NOT-RUN.sql, on top of 412. Contract: docs/native-contracts/sponsors.md.
 */

type Db = ReturnType<typeof createServerClient>;
export const BENEFITS_TABLE = 'sponsor_benefits';
export const LOGOS = 'sponsor-logos';
/** How long a logo's link opens it. */
export const LOGO_SECONDS = 3600;
const COLS = 'id, name, kind, is_open, signed, sort_order, logo_path, updated_at, updated_by';

/** Admin or the super user, no write while viewing as somebody, then the switch. */
export const clubSponsorsGate = (request: Request) => adminSwitchGate(request, 'club_sponsors');

interface Row { id: string; name: string; kind: SponsorKind | null; is_open: boolean; signed: boolean; sort_order: number; logo_path: string | null; updated_at: string; updated_by: string | null }
export interface ClubSponsor {
  id: string; name: string; kind: SponsorKind | null; open: boolean; signed: boolean; sortOrder: number; logoUrl: string | null; benefits: Benefits;
  updatedAt: string; updatedBy: string | null;
  /** A live member benefit (club_perks) of the same business: members are shown that one, not this. */
  inPerks: boolean;
}

function sound<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw isSchemaMissing(r.error) ? new NotSetUp() : r.error;
  return r.data;
}

/** Links for the logos of a list. A logo that has none is drawn as a letter: the list is still right. */
async function logoLinks(db: Db, paths: Array<string | null>): Promise<Map<string, string>> {
  const want = paths.filter((p): p is string => !!p);
  if (!want.length) return new Map();
  const { data, error } = await db.storage.from(LOGOS).createSignedUrls(want, LOGO_SECONDS);
  if (error) console.error('[sponsors] no links for the logos:', errorCode(error));
  return new Map((data ?? []).flatMap((d) => (d.path && d.signedUrl ? [[d.path, d.signedUrl] as const] : [])));
}

/** Businesses with a live row in the member benefits. `core` = with the core group's own rows. */
async function perkNames(db: Db, core: boolean): Promise<Set<string>> {
  const read = (cols: string) => db.from('club_perks').select(cols).eq('active', true);
  let r = await read('sponsor_name, tier');
  if (isMissingColumn(r.error)) r = await read('sponsor_name'); // before 070 everybody gets every row
  if (r.error) { if (isMissingTable(r.error)) return new Set(); throw r.error; }
  return new Set(((r.data ?? []) as unknown as Array<{ sponsor_name: string; tier?: string | null }>).filter((p) => core || (p.tier ?? 'all') === 'all').map((p) => sameName(p.sponsor_name)));
}

async function toAdmin(db: Db, rows: Row[]): Promise<ClubSponsor[]> {
  if (!rows.length) return [];
  const by = [...new Set(rows.flatMap((r) => (r.updated_by ? [r.updated_by] : [])))];
  const [links, perks, texts, people] = await Promise.all([
    logoLinks(db, rows.map((r) => r.logo_path)), perkNames(db, true),
    db.from(BENEFITS_TABLE).select('sponsor_id, audience, body').in('sponsor_id', rows.map((r) => r.id)),
    by.length ? db.from('athletes').select('id, name').in('id', by) : Promise.resolve({ data: [] }),
  ]);
  const all = sound(texts) as Array<{ sponsor_id: string; audience: Audience; body: string }>;
  const names = new Map(((people.data ?? []) as Array<{ id: string; name: string | null }>).map((p) => [p.id, p.name]));
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, open: r.is_open, signed: r.signed, sortOrder: r.sort_order, logoUrl: (r.logo_path && links.get(r.logo_path)) || null,
    benefits: Object.fromEntries(AUDIENCES.map((a) => [a, all.find((t) => t.sponsor_id === r.id && t.audience === a)?.body ?? ''])) as Benefits,
    updatedAt: r.updated_at, updatedBy: (r.updated_by && names.get(r.updated_by)) || null, inPerks: perks.has(sameName(r.name)),
  }));
}
const inOrder = (a: { sort_order: number; name: string }, b: { sort_order: number; name: string }) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'he');

export async function listClubSponsors(db: Db): Promise<ClubSponsor[]> {
  return toAdmin(db, (sound(await db.from(SPONSORS_TABLE).select(COLS).eq('placement', CLUB_PLACEMENT)) as unknown as Row[]).sort(inOrder));
}

/** A logo that was sent: looked at in storage before a sponsor points at it. */
async function logoIsThere(db: Db, path: string): Promise<void> {
  const { data, error } = await db.storage.from(LOGOS).createSignedUrl(path, 60);
  if (noBucket(error)) throw new NotSetUp();
  if (error && !/not.?found/i.test(error.message ?? '')) throw error;
  const got = data ? await readHead(data.signedUrl) : null;
  if (!got) throw new Refused(409, 'not_uploaded');
  const type = TYPES[LOGO_PATH.exec(path)![1]];
  const bad = got.size > MAX_LOGO ? 'too_big' : got.size < 1 ? 'empty_file' : got.mime !== type.mime || !type.fits(got.head) ? 'bad_content' : null;
  if (bad) throw new Refused(422, bad);
}

/** Texts first: a save that stops in the middle leaves the sponsor as closed or as open as it was. */
async function write(db: Db, id: string, row: SponsorPatch, benefits: Partial<Benefits>, me: string | null): Promise<ClubSponsor> {
  const texts = Object.entries(benefits).map(([audience, body]) => ({ sponsor_id: id, audience, body }));
  if (texts.length) sound(await db.from(BENEFITS_TABLE).upsert(texts, { onConflict: 'sponsor_id,audience' }));
  const rows = sound(await db.from(SPONSORS_TABLE).update({ ...row, updated_at: new Date().toISOString(), updated_by: me }).eq('id', id).eq('placement', CLUB_PLACEMENT).select(COLS)) as unknown as Row[];
  if (!rows.length) throw new Refused(404, 'not_found');
  return (await toAdmin(db, rows))[0];
}

/** The row is not the one that was read: nothing of this save was written. `sponsor` = as it is saved now. */
export class Changed extends Error {
  constructor(readonly sponsor: ClubSponsor) { super('changed'); }
}

/**
 * A save that says which version it read (`updated_at`, as the list gave it). The version is a condition of the row's own update, so of two
 * saves over one version the second changes no row and writes nothing. The texts are in a table of their own and there is no transaction
 * over the two: the row is taken first, then the texts go in, and then it gets another `updated_at`, so whoever read it in between
 * is told too. Opening waits for the texts, as in `write`.
 */
async function writeOver(db: Db, id: string, row: SponsorPatch, benefits: Partial<Benefits>, me: string | null, version: string): Promise<ClubSponsor> {
  const { is_open, ...rest } = row;
  const texts = Object.keys(benefits).length > 0;
  // Later than the version that was read, also when both fall on one millisecond.
  const updated_at = new Date(Math.max(Date.now(), Date.parse(version) + 1)).toISOString();
  const taken = sound(await db.from(SPONSORS_TABLE).update({ ...(texts ? rest : row), updated_at, updated_by: me })
    .eq('id', id).eq('placement', CLUB_PLACEMENT).eq('updated_at', version).select(COLS)) as unknown as Row[];
  if (!taken.length) {
    const now = sound(await db.from(SPONSORS_TABLE).select(COLS).eq('id', id).eq('placement', CLUB_PLACEMENT)) as unknown as Row[];
    if (!now.length) throw new Refused(404, 'not_found');
    throw new Changed((await toAdmin(db, now))[0]);
  }
  return texts ? write(db, id, is_open === undefined ? {} : { is_open }, benefits, me) : (await toAdmin(db, taken))[0];
}

/** A card of 412 is not edited here. */
async function inList(db: Db, id: string): Promise<void> {
  if (!sound(await db.from(SPONSORS_TABLE).select('id, is_open').eq('id', id).eq('placement', CLUB_PLACEMENT).maybeSingle())) throw new Refused(404, 'not_found');
}

/** `version`: only over the row as it was read (`Changed` when it is another one by now). Without it: over whatever is there. */
export async function editClubSponsor(db: Db, id: string, row: SponsorPatch, benefits: Partial<Benefits>, me: string | null, version?: string): Promise<ClubSponsor> {
  await inList(db, id);
  if (row.logo_path) await logoIsThere(db, row.logo_path);
  return version === undefined ? write(db, id, row, benefits, me) : writeOver(db, id, row, benefits, me, version);
}

/** `id` is the page's: a save sent twice (no answer came back) is one sponsor. It is closed until its texts are in. */
export async function addClubSponsor(db: Db, id: string, row: SponsorPatch, benefits: Partial<Benefits>, me: string | null): Promise<ClubSponsor> {
  if (row.logo_path) await logoIsThere(db, row.logo_path);
  let sort = row.sort_order;
  if (sort === undefined) {
    const last = sound(await db.from(SPONSORS_TABLE).select('sort_order').eq('placement', CLUB_PLACEMENT).order('sort_order', { ascending: false }).limit(1)) as Array<{ sort_order: number }>;
    sort = (last[0]?.sort_order ?? 0) + 1;
  }
  const { error } = await db.from(SPONSORS_TABLE).insert({ id, name: row.name, placement: CLUB_PLACEMENT, sort_order: sort, created_by: me, is_open: false, signed: false });
  if ((error as { code?: string } | null)?.code === '23505') await inList(db, id); else sound({ data: null, error });
  return write(db, id, row, benefits, me);
}

/** One address to send a logo to, straight to storage. It is nobody's until a save names it. */
export async function startLogo(db: Db, name: unknown, size: unknown): Promise<{ logo: string; url: string; contentType: string }> {
  const ext = typeof name === 'string' ? /\.(png|jpe?g|webp)$/i.exec(name)?.[1].toLowerCase() : null;
  if (!ext) throw new Refused(415, 'bad_type');
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) throw new Refused(400, 'empty_file');
  if (size > MAX_LOGO) throw new Refused(413, 'too_big');
  const logo = `${randomUUID()}.${ext}`;
  const { data, error } = await db.storage.from(LOGOS).createSignedUploadUrl(logo);
  if (error || !data) throw noBucket(error) ? new NotSetUp() : error ?? new Error('no upload address');
  return { logo, url: data.signedUrl, contentType: TYPES[ext].mime };
}

export interface MemberSponsor { id: string; name: string; logoUrl: string | null; kind: SponsorKind | null; texts: string[] }

/**
 * What one member is given: open sponsors that have a text for them, and only that text. Who they are is read now, and a read that
 * fails throws: the route then gives nothing. Not set up = an empty list, as with the cards.
 */
export async function sponsorsFor(db: Db, caller: Pick<VerifiedCaller, 'athleteId' | 'isStaff' | 'isSuperUser'>): Promise<MemberSponsor[]> {
  if (!caller.athleteId) return [];
  const read = (cols: string) => db.from('athletes').select(cols).eq('id', caller.athleteId!).maybeSingle();
  const who = 'status, approved, removed_at, role, is_core_runner, is_academy, group_id, birth_date, approved_at, created_at';
  let r = await read(`${who}, is_youth`);
  if (r.error && isMissingColumn(r.error, 'is_youth')) r = await read(who); // before 414 there are no youth
  if (r.error) throw r.error;
  const me = r.data as unknown as ReaderRow | null;
  if (!me) return [];
  let group: string | null = null;
  if (me.group_id) {
    const g = await db.from('groups').select('name').eq('id', me.group_id).maybeSingle();
    if (g.error) throw g.error;
    group = (g.data as { name: string | null } | null)?.name ?? null;
  }
  const mine = audiencesOf(me, group, israelToday());
  if (!mine.length) return [];
  try {
    const open = sound(await db.from(SPONSORS_TABLE).select('id, name, kind, logo_path, sort_order').eq('placement', CLUB_PLACEMENT).eq('is_open', true)) as unknown as Row[];
    if (!open.length) return [];
    const [texts, perks] = await Promise.all([
      db.from(BENEFITS_TABLE).select('sponsor_id, audience, body').in('sponsor_id', open.map((s) => s.id)).in('audience', mine), perkNames(db, isCoreRunner(me) || caller.isStaff || caller.isSuperUser), // as GET /api/perks shows them
    ]);
    const all = sound(texts) as Array<{ sponsor_id: string; audience: Audience; body: string }>;
    const given = open.filter((s) => !perks.has(sameName(s.name))).sort(inOrder).map((s) => ({
      s, texts: [...new Set(mine.flatMap((a) => all.filter((t) => t.sponsor_id === s.id && t.audience === a && t.body.trim()).map((t) => t.body.trim())))],
    })).filter((g) => g.texts.length);
    const links = await logoLinks(db, given.map((g) => g.s.logo_path));
    return given.map(({ s, texts: t }) => ({ id: s.id, name: s.name, logoUrl: (s.logo_path && links.get(s.logo_path)) || null, kind: s.kind, texts: t }));
  } catch (err) {
    if (err instanceof NotSetUp) return [];
    throw err;
  }
}
