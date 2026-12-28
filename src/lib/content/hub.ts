// ═════════════════════════════════════════════════════════════════════════════
// The Content hub, v4 (mockup ~/.cache/madregot/mockups/content-hub-v2/content-v4.html,
// Ofer 10-20): one block per kind of content, each in its own colour, and every
// published post with ITS OWN results. Nothing here mixes kinds: a survey never
// sits in the photos block, a photo never in a shared queue. Pure, so the rules
// that decide what is "waiting", what is locked and what a post's numbers are
// can be tested without a screen.
// ═════════════════════════════════════════════════════════════════════════════

export type ContentType = 'share' | 'photos' | 'messages' | 'surveys' | 'cheers' | 'circle';

export interface TypeMeta {
  key: ContentType;
  label: string;
  href: string;
  /** The block's colour, its wash, and the ink on the wash. */
  color: string;
  wash: string;
  ink: string;
}

export const CONTENT_TYPES: Record<ContentType, TypeMeta> = {
  // The morning's pack cards (Ofer 10-23: "why isn't it in Content?") — mockups/content-share.html.
  share: { key: 'share', label: 'שיתוף האימון', href: '/dashboard/content/share', color: '#6d3fd6', wash: '#f0eafd', ink: '#4a2a9e' },
  photos: { key: 'photos', label: 'תמונות', href: '/dashboard/content/photos', color: '#f2690d', wash: '#fff1e6', ink: '#a3410a' },
  messages: { key: 'messages', label: 'הודעות', href: '/dashboard/content/messages', color: '#1f6feb', wash: '#e8f0fe', ink: '#174ea6' },
  surveys: { key: 'surveys', label: 'סקרים', href: '/dashboard/content/surveys', color: '#0f9d6b', wash: '#e3f6ee', ink: '#0b6b49' },
  cheers: { key: 'cheers', label: 'ברכות', href: '/dashboard/content/cheers', color: '#e0306e', wash: '#fde8ef', ink: '#a01d4c' },
  circle: { key: 'circle', label: 'עיגול מדרגות', href: '/dashboard/content/circle', color: '#1c1c1e', wash: '#ececf0', ink: '#1c1c1e' },
};

export const TYPE_ORDER: ContentType[] = ['share', 'photos', 'messages', 'surveys', 'cheers', 'circle'];

/** A club post as `recentPublished` returns it (lib/publish/server.ts). */
export interface PublishedPost {
  id: string;
  kind: 'message' | 'cheer' | 'survey' | 'photos';
  text: string;
  at: string;
  likes: number;
  comments: number;
  /** Survey answers; null for anything else. */
  answers: number | null;
  /** Phones the post's push reached, when it was recorded; null = not known. */
  delivered: number | null;
  emoji: string;
  thumb?: string | null;
  photos?: number;
}

const POST_TYPE: Record<PublishedPost['kind'], ContentType> = { message: 'messages', cheer: 'cheers', survey: 'surveys', photos: 'photos' };
export const postType = (p: Pick<PublishedPost, 'kind'>): ContentType => POST_TYPE[p.kind];

/** One kind's posts, newest first. */
export function postsOf(posts: PublishedPost[], type: ContentType): PublishedPost[] {
  return posts.filter((p) => postType(p) === type).sort((a, b) => b.at.localeCompare(a.at));
}

/** `contentHub` messages. The functions that take it speak the reader's language; without it, Hebrew. */
export type HubWords = (key: string, v?: Record<string, string | number>) => string;

/** The chips a published row carries: only the numbers this post has. */
export interface ResultChip { key: 'likes' | 'delivered' | 'answers' | 'comments' | 'photos'; text: string }
export function resultChips(p: PublishedPost, members: number, t?: HubWords): ResultChip[] {
  const out: ResultChip[] = [];
  if (p.answers != null) out.push({ key: 'answers', text: t ? t('answered', { n: p.answers }) : `${p.answers} ענו` });
  else out.push({ key: 'likes', text: String(p.likes) });
  if (p.delivered != null && p.delivered > 0) out.push({ key: 'delivered', text: members > 0 ? `${Math.min(p.delivered, members)}/${members}` : String(p.delivered) });
  if (p.comments > 0) out.push({ key: 'comments', text: String(p.comments) });
  if (p.photos) out.push({ key: 'photos', text: t ? t('photosN', { n: p.photos }) : `${p.photos} תמונות` });
  return out;
}

// ── Photos: the week's folders, one list ────────────────────────────────────

export interface MadeFolder { date: string; name: string; link: string; manual: boolean; autoFeed: boolean; photos: number; inFeed: boolean; createdAt?: string | null; found?: number | null }
export interface FolderProposal {
  date: string; name: string; workout: string | null; kind: string; tags: string[];
  createsAt: string; enabled: boolean; source: 'plan' | 'race' | 'manual';
}
export type WeekFolder =
  | { state: 'opened'; date: string; folder: MadeFolder }
  | { state: 'upcoming'; date: string; proposal: FolderProposal };

/**
 * "תיקיות השבוע" (Ofer 10-20): what was already opened is shown as opened and
 * cannot be changed; what is still to open keeps its switch and its edit. From the
 * week's Sunday on, by date — opened and upcoming in one list.
 */
export function weekFolders(made: MadeFolder[], upcoming: FolderProposal[], weekStart: string): WeekFolder[] {
  const opened: WeekFolder[] = made.filter((m) => m.date >= weekStart).map((m) => ({ state: 'opened', date: m.date, folder: m }));
  const openedDays = new Set(opened.map((o) => o.date));
  const next: WeekFolder[] = upcoming.filter((u) => !openedDays.has(u.date)).map((u) => ({ state: 'upcoming', date: u.date, proposal: u }));
  return [...opened, ...next].sort((a, b) => a.date.localeCompare(b.date));
}
export const isLocked = (w: WeekFolder) => w.state === 'opened';

// ── "מחכה לך": one row per block, never shared ─────────────────────────────

export interface PhotosStatus { date: string; name: string; found: number; published: number; previews: string[] }
export interface OpenSurvey { id: string; title: string; until?: string | null; answers: number; day?: string | null }
export interface CheerSuggestion { athleteId: string; name: string; detail: string; line: string }

export type Waiting =
  | { type: 'photos'; title: string; sub: string; previews: string[]; action: 'publish' }
  | { type: 'surveys'; title: string; sub: string; surveyId: string; action: 'open'; opened: string }
  | { type: 'cheers'; title: string; sub: string; athleteId: string; action: 'approve' };

/** Photos in the folder the club hasn't seen yet. Nothing found, or all of it out: nothing waits. */
export function photosWaiting(s: PhotosStatus | null | undefined, t?: HubWords): Waiting | null {
  if (!s) return null;
  const fresh = s.found - s.published;
  if (fresh <= 0) return null;
  return {
    type: 'photos', action: 'publish', previews: s.previews,
    title: t ? t(s.published ? 'waitPhotosNew' : 'waitPhotos', { n: s.published ? fresh : s.found, name: s.name }) : s.published ? `${fresh} תמונות חדשות · ${s.name}` : `${s.found} תמונות · ${s.name}`,
    sub: t ? t(s.published ? 'waitPhotosNewSub' : 'waitPhotosSub') : s.published ? 'להוסיף לכרטיס בפיד' : 'מחכות לאישור',
  };
}

/** The survey that closes soonest and still has people who haven't answered. */
export function surveyWaiting(open: OpenSurvey[], members: number, today: string, t?: HubWords): Waiting | null {
  const pending = open.filter((s) => members <= 0 || s.answers < members);
  if (!pending.length) return null;
  // A missing or malformed closing day is "no closing date", never a label (QA 11-17: "undefined").
  const until = (x: OpenSurvey) => (validDay(x.until) ? x.until : '');
  const s = [...pending].sort((a, b) => (until(a) || '9999').localeCompare(until(b) || '9999'))[0];
  const u = until(s);
  const missing = members > 0 ? members - s.answers : null;
  const closes = t ? closesWords(u, today, t) : !u ? 'פתוח' : u === today ? 'נסגר היום' : u === nextDay(today) ? 'נסגר מחר' : `נסגר ${shortDay(u)}`;
  return { type: 'surveys', action: 'open', surveyId: s.id, title: s.title, opened: validDay(s.day) ? s.day : '', sub: missing != null ? `${closes} · ${t ? t('notAnswered', { n: missing }) : `${missing} עוד לא ענו`}` : closes };
}

/** The newest suggestion nobody has posted a cheer for yet. */
export function cheerWaiting(suggestions: CheerSuggestion[], t?: HubWords): Waiting | null {
  const s = suggestions[0];
  if (!s) return null;
  return { type: 'cheers', action: 'approve', athleteId: s.athleteId, title: `${s.name} · ${s.detail}`, sub: t ? t(suggestions.length > 1 ? 'waitCheerMore' : 'waitCheer', { n: suggestions.length - 1 }) : suggestions.length > 1 ? `ברכה מוצעת · ועוד ${suggestions.length - 1}` : 'ברכה מוצעת' };
}

/** When a survey closes: open, today, tomorrow or on its day. */
export function closesWords(until: string | null | undefined, today: string, t: HubWords): string {
  const u = validDay(until) ? until : '';
  return !u ? t('surveyStateOpen') : u === today ? t('closesToday') : u === nextDay(today) ? t('closesTomorrow') : t('closesOn', { date: shortDay(u) });
}

function nextDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10);
}
/** A real calendar day, YYYY-MM-DD. Anything else (null, '', 'Invalid Date', an ISO timestamp) is not. */
export function validDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}
/** 19.10, or '' for anything that is not a real day — never "NaN" or "undefined". */
export function shortDay(day: string | null | undefined): string {
  if (!validDay(day)) return '';
  const [, m, d] = day.split('-');
  return `${Number(d)}.${Number(m)}`;
}
const DOW_SHORT = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
/** ד׳ 19.10 — the day a survey row is about, so same-titled surveys tell apart. '' when unknown. */
export function dowDay(day: string | null | undefined, days: string[] = DOW_SHORT): string {
  if (!validDay(day)) return '';
  return `${days[new Date(`${day}T12:00:00Z`).getUTCDay()]} ${shortDay(day)}`;
}
/**
 * A survey row's own date: "נפתח ד׳ 19.10 · פתוח". The cron's same-titled surveys
 * ("מי בא לרוץ מחר…") tell apart by it (QA 11-17). Labels come from messages.
 */
export function surveyDateLine(
  s: { createdAt: string | null | undefined; open: boolean },
  t: (key: 'surveyOpened' | 'surveyStateOpen' | 'surveyStateClosed', v?: { date: string }) => string,
  days?: string[],
): string {
  const opened = dowDay(israelDayOf(s.createdAt), days);
  const state = s.open ? t('surveyStateOpen') : t('surveyStateClosed');
  return opened ? `${t('surveyOpened', { date: opened })} · ${state}` : state;
}
/** An ISO timestamp → its Israel day, or null when it is missing or malformed. */
export function israelDayOf(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
}

// ── One post's results ──────────────────────────────────────────────────────

export interface Member { id: string; name: string; lastSeenAt: string | null }
export interface PostResults {
  likes: number;
  likers: Array<{ id: string; name: string }>;
  comments: number;
  delivered: number | null;
  members: number;
  votes: Array<{ option: string; count: number; leading: boolean }> | null;
  answered: number | null;
  /** Members who haven't opened the app since it was posted. */
  notSeen: Array<{ id: string; name: string; lastSeenAt: string | null }>;
}

/**
 * The numbers for ONE post. "Didn't see" is the honest version of a view count the
 * app does not keep: nobody who hasn't opened the app since the post went up can
 * have seen it. (Somebody who opened it may still have scrolled past — that is
 * why the screen says "לא פתחו מאז", not "לא ראו".)
 */
export function shapePostResults(p: {
  postedAt: string;
  likerIds: string[];
  comments: number;
  delivered: number | null;
  members: Member[];
  survey?: { options: string[]; responses: number[]; voters?: number } | null;
}): PostResults {
  const byId = new Map(p.members.map((m) => [m.id, m]));
  const likers = [...new Set(p.likerIds)].map((id) => ({ id, name: byId.get(id)?.name ?? '' })).filter((l) => l.name);
  const posted = Date.parse(p.postedAt);
  const notSeen = p.members
    .filter((m) => !m.lastSeenAt || Date.parse(m.lastSeenAt) < posted)
    .sort((a, b) => (a.lastSeenAt ?? '').localeCompare(b.lastSeenAt ?? ''))
    .map((m) => ({ id: m.id, name: m.name, lastSeenAt: m.lastSeenAt }));
  let votes: PostResults['votes'] = null;
  let answered: number | null = null;
  if (p.survey) {
    const counts = p.survey.options.map((_, i) => p.survey!.responses.filter((r) => r === i).length);
    const top = Math.max(0, ...counts);
    votes = p.survey.options.map((option, i) => ({ option, count: counts[i], leading: top > 0 && counts[i] === top }));
    // People, not rows: with more than one answer a person has a row per answer (160).
    answered = p.survey.voters ?? p.survey.responses.length;
  }
  return { likes: new Set(p.likerIds).size, likers, comments: p.comments, delivered: p.delivered, members: p.members.length, votes, answered, notSeen };
}
