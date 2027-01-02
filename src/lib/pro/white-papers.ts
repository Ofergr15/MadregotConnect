/**
 * Owner item 21 — "White paper בטאב 'מקצועי'": a place for summaries and posters that people read
 * (academy team meeting, 14.12). Contract: docs/native-contracts/pro-white-papers.md.
 *
 * Storage: a white paper is a `content_items` row (407) with kind `content`, `category = 'white_paper'`
 * and one file (migration 421: file_path / file_mime / file_bytes). The file lives in the PRIVATE bucket
 * `content-files` and is read through a short-lived signed link. A summary is a PDF; a poster is an image,
 * re-encoded to WebP on upload (EXIF and GPS stripped by sharp).
 *
 * The mark: only a row an admin published through this route has the category. Every other content item (zoom,
 * event, one-pager, protocol: `category` NULL) is never read here, whatever its audience.
 *
 * Who publishes and deletes: an admin. `app_settings` `pro_white_papers_publishers` = 'staff' opens it to all staff
 * (any audience) and the academy manager (academy only). Who reads: a verified member with flag `native_white_papers`,
 * the club audience, plus the academy audience for an academy member or staff. Never a member under 21.
 * Pure rules here; the routes do the I/O.
 */

/** One key for the app and the server: the app asks for it by this name (FeatureKey.whitePapers). */
export const WHITE_PAPERS_FEATURE = 'native_white_papers' as const;
/** Summaries as PDF files: their own switch (default off). Off = posters (images) only: a PDF upload is refused
 *  and PDF items are left out of the reader's list. Resolved per caller, like the main flag. */
export const WHITE_PAPERS_PDF_FEATURE = 'pro_white_papers_pdf' as const;
/** Where the section sits in the "מקצועי" tab: app_settings value 'first' | 'last'. No row = 'last'. */
export const WHITE_PAPERS_POSITION_KEY = 'pro_white_papers_position';
export type SectionPosition = 'first' | 'last';
export function sectionPosition(v: unknown): SectionPosition {
  return typeof v === 'string' && v.trim() === 'first' ? 'first' : 'last';
}
/** Who publishes: app_settings value 'admin' | 'staff'. No row, anything else, or a failed read = 'admin'. */
export const WHITE_PAPERS_PUBLISHERS_KEY = 'pro_white_papers_publishers';
export type Publishers = 'admin' | 'staff';
export function publishersFrom(v: unknown): Publishers {
  return typeof v === 'string' && v.trim() === 'staff' ? 'staff' : 'admin';
}
export const WHITE_PAPER_CATEGORY = 'white_paper' as const;
export const CONTENT_FILES_BUCKET = 'content-files';
export const WHITE_PAPER_AUDIENCES = ['club', 'academy'] as const;
export type WhitePaperAudience = (typeof WHITE_PAPER_AUDIENCES)[number];
/** The audience of an upload that names none (owner 15.12: academy, not club). */
export const DEFAULT_WHITE_PAPER_AUDIENCE: WhitePaperAudience = 'academy';

export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const TITLE_MAX = 200;
export const BODY_MAX = 5000;
export const SIGNED_URL_TTL_SEC = 600;
export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 100;
/** A poster's longest side after the re-encode. */
export const POSTER_MAX_PX = 2000;

export const PDF_MIME = 'application/pdf';
export const POSTER_MIME = 'image/webp';
export const IMAGE_INPUT_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;

export type FileKind = 'pdf' | 'image';

/** `%PDF-` — what every PDF starts with. The declared type alone is the uploader's word. */
export function looksLikePdf(head: Uint8Array): boolean {
  const sig = [0x25, 0x50, 0x44, 0x46, 0x2d];
  return head.length >= sig.length && sig.every((b, i) => head[i] === b);
}

/**
 * Which kind of file this is, from the declared type, its size and its first bytes. An image is checked
 * again by sharp (a non-image fails the decode); a PDF must carry the PDF signature.
 */
export function classifyUpload(
  type: string,
  size: number,
  head: Uint8Array,
): { ok: true; kind: FileKind } | { ok: false; error: string } {
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: 'file is empty' };
  if (size > MAX_FILE_BYTES) return { ok: false, error: 'file is too large (max 15MB)' };
  if (type === PDF_MIME) {
    return looksLikePdf(head) ? { ok: true, kind: 'pdf' } : { ok: false, error: 'file is not a PDF' };
  }
  if ((IMAGE_INPUT_MIMES as readonly string[]).includes(type)) return { ok: true, kind: 'image' };
  return { ok: false, error: 'file must be a PDF or an image (jpeg, png, webp, heic)' };
}

/** Where a file waits between the phone's PUT and the POST that publishes it. Never a path `isPaperPath` accepts, so it is never signed for reading. */
export const INCOMING_FOLDER = 'white-papers-incoming';
export const incomingPath = (uploadId: string) => `${INCOMING_FOLDER}/${uploadId}`;
/** A sent file nobody published is removed after this. The upload address itself lives 2 hours. */
export const INCOMING_KEEP_MS = 24 * 60 * 60 * 1000;

/** What is asked before a file is sent straight to storage: its declared type and size. The bytes are checked when it is published. */
export function checkDeclared(type: unknown, size: unknown): { ok: true; mime: string; kind: FileKind } | { ok: false; status: number; code: string; error: string } {
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) return { ok: false, status: 400, code: 'bad_request', error: 'size must be the file size in bytes' };
  if (size > MAX_FILE_BYTES) return { ok: false, status: 413, code: 'too_large', error: 'file is too large (max 15MB)' };
  if (type === PDF_MIME) return { ok: true, mime: PDF_MIME, kind: 'pdf' };
  if (typeof type === 'string' && (IMAGE_INPUT_MIMES as readonly string[]).includes(type)) return { ok: true, mime: type, kind: 'image' };
  return { ok: false, status: 400, code: 'bad_request', error: 'file must be a PDF or an image (jpeg, png, webp, heic)' };
}

export interface WhitePaperMeta { title: string; body: string | null; audience: WhitePaperAudience }

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The form fields beside the file. */
export function parseMeta(fields: { title?: unknown; body?: unknown; audience?: unknown }):
  { ok: true; meta: WhitePaperMeta } | { ok: false; error: string } {
  const title = str(fields.title);
  if (!title || Array.from(title).length > TITLE_MAX) return { ok: false, error: `title is required (≤ ${TITLE_MAX} chars)` };
  const body = str(fields.body) || null;
  if (body && Array.from(body).length > BODY_MAX) return { ok: false, error: `body must be ≤ ${BODY_MAX} chars` };
  // Owner 15.12: no audience → the academy (the narrower one). Club needs an explicit `audience=club`.
  const audience = str(fields.audience) || DEFAULT_WHITE_PAPER_AUDIENCE;
  if (!(WHITE_PAPER_AUDIENCES as readonly string[]).includes(audience)) {
    return { ok: false, error: `audience must be one of ${WHITE_PAPER_AUDIENCES.join(', ')}` };
  }
  return { ok: true, meta: { title, body, audience: audience as WhitePaperAudience } };
}

/** The audiences this caller may publish to and delete from. An admin: both. With 'staff': staff both, the academy manager the academy. */
export function publishAudiences(who: { isAdmin: boolean; isStaff: boolean; isManager: boolean }, publishers: Publishers): WhitePaperAudience[] {
  if (who.isAdmin) return ['club', 'academy'];
  if (publishers !== 'staff') return [];
  if (who.isStaff) return ['club', 'academy'];
  return who.isManager ? ['academy'] : [];
}

/** The audiences a reader sees: the club always; the academy for an academy member, staff or the manager. */
export function readableAudiences(who: { isStaff: boolean; isManager: boolean; isAcademy: boolean }): WhitePaperAudience[] {
  return who.isStaff || who.isManager || who.isAcademy ? ['club', 'academy'] : ['club'];
}

export function parseLimit(v: string | null): number | null {
  if (v == null || v === '') return LIST_LIMIT_DEFAULT;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= LIST_LIMIT_MAX ? n : null;
}

/** Only a file this route wrote is ever signed or removed. */
export const isPaperPath = (p: string | null | undefined): p is string => !!p && /^white-papers\/[0-9a-f-]{36}\.(pdf|webp)$/i.test(p);

export function storagePath(kind: FileKind, id: string): string {
  return `white-papers/${id}.${kind === 'pdf' ? 'pdf' : 'webp'}`;
}

/**
 * The picture of a paper in the list. `photo` was chosen by whoever published; `page` is the first page of a PDF, drawn on
 * their phone. There is no column for it: a file with this name is there or it isn't, so no migration is needed. A poster
 * without one is its own picture.
 */
export const COVER_KINDS = ['photo', 'page'] as const;
export type CoverKind = (typeof COVER_KINDS)[number];
export const coverPath = (kind: CoverKind, id: string) => `white-papers-covers/${id}.${kind}.webp`;
/** A cover is a small picture and goes in one request (the host stops at about 4.5 MB). */
export const MAX_COVER_BYTES = 4_400_000;
export const COVER_MAX_PX = 1200;
/** The covers this paper can have, the one that wins first. Only a PDF has pages. */
export const coverKindsOf = (mime: string | null | undefined): CoverKind[] => (mime === PDF_MIME ? ['photo', 'page'] : ['photo']);
export interface Cover { kind: CoverKind; url: string }

export interface WhitePaperRow {
  id: string;
  title: string;
  body?: string | null;
  audience: string;
  file_path: string | null;
  file_mime: string | null;
  file_bytes: number | null;
  created_by?: string | null;
  created_at: string;
}

export interface WhitePaper {
  id: string;
  title: string;
  body: string | null;
  audience: WhitePaperAudience;
  kind: FileKind;
  mime: string;
  bytes: number | null;
  /** Signed, private; null when signing failed (the row still shows, the app says "לא זמין כרגע"). */
  url: string | null;
  urlExpiresAt: string | null;
  createdAt: string;
  /** Signed like `url`, for as long. Null: the app shows the poster itself, or draws the PDF's first page. */
  cover: Cover | null;
}

export function paperOut(r: WhitePaperRow, url: string | null, now = Date.now(), cover: Cover | null = null): WhitePaper {
  const mime = r.file_mime === PDF_MIME ? PDF_MIME : POSTER_MIME;
  return {
    id: String(r.id),
    title: String(r.title ?? ''),
    body: r.body ?? null,
    audience: r.audience === 'academy' ? 'academy' : 'club',
    kind: mime === PDF_MIME ? 'pdf' : 'image',
    mime,
    bytes: typeof r.file_bytes === 'number' ? r.file_bytes : null,
    url,
    urlExpiresAt: url ? new Date(now + SIGNED_URL_TTL_SEC * 1000).toISOString() : null,
    createdAt: String(r.created_at ?? ''),
    cover,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
