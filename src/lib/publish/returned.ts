import type { ContentType } from '@/lib/content/hub';
import type { DraftPath, ReturnedDraft } from '@/lib/access/drafts';
import { audienceTrack, type TrackChoice } from '@/lib/academy/track-audience';
import { CHEER_REASONS, plainText, type AudienceChoice, type CheerReason } from '@/lib/publish/model';
import { PIN_LABEL, type PinChoice } from '@/lib/publish/pin';
import { israelDateTime, REMINDER_KEYS, type ReminderKey } from '@/lib/survey-reminders';

// ═════════════════════════════════════════════════════════════════════════════
// What was sent for approval and came back to its writer (GET /api/admin/content/drafts/mine): its words for the list, and
// the kept request as the publish page's own values, to correct and send again.
// ═════════════════════════════════════════════════════════════════════════════

/** One row of the answer. */
export type Returned = Pick<ReturnedDraft, 'id' | 'path' | 'body' | 'title' | 'at' | 'returnedAt' | 'reason'> & { kind: string };
export const RETURNED_URL = '/api/admin/content/drafts/mine';

const PART: Record<DraftPath, ContentType> = {
  '/api/admin/publish/message': 'messages', '/api/admin/cheers': 'cheers', '/api/admin/surveys': 'surveys', '/api/admin/club-stories': 'circle',
};
export const returnedPart = (d: Returned): ContentType => PART[d.path] ?? 'messages';

export interface PinStart { choice: PinChoice; /** the date field's own value */ date: string }
export type ReturnedStart =
  | { kind: 'message'; text: string; imageUrl: string | null; audience: AudienceChoice; push: boolean; /** the hour field's own value */ at: string | null; pin: PinStart | null }
  | { kind: 'circle'; text: string; days: 1 | 2 | 7; push: boolean }
  | { kind: 'cheer'; athleteId: string; /** null = the text does not say it */ name: string | null; reason: CheerReason; text: string; push: boolean; days: 1 | 3 | 7 }
  | {
    kind: 'survey'; question: string; options: string[]; /** null = never; 'past' = a time that is over, to be picked again */ closesAt: string | null | 'past';
    audience: AudienceChoice; /** it was to one track of the academy: `audience` is nobody, and the page picks the track once its numbers loaded */ track: Exclude<TrackChoice, 'all'> | null; push: boolean; multi: boolean; namesShown: boolean; reminders: { picked: ReminderKey[]; custom: string[] }; pin: PinStart | null;
  };

type Body = Record<string, unknown>;
const obj = (v: unknown): Body => (v && typeof v === 'object' ? (v as Body) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const two = (n: number) => String(n).padStart(2, '0');
/** A `datetime-local` field's value, in this browser's own time, as the page reads it back. */
export const localField = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};
const oneOf = <T,>(v: unknown, all: readonly T[], other: T): T => (all.includes(v as T) ? (v as T) : other);

/** A pack, and none chosen: it can't be sent until somebody picks. For an audience this page doesn't know, or none kept: never the whole club. */
const nobody = (): AudienceChoice => ({ mode: 'groups', groupIds: [], athleteIds: [] });
function surveyAudience(b: Body): AudienceChoice {
  switch (b.audience_type) {
    case 'all': case 'academy': return { ...nobody(), mode: b.audience_type };
    case 'group': return { ...nobody(), groupIds: str(b.audience_id) ? [str(b.audience_id)] : [] };
    default: return nobody();
  }
}
const messageAudience = (a: Body): AudienceChoice => (a.mode === 'all' || a.mode === 'groups' || a.mode === 'people'
  ? { mode: a.mode, groupIds: list(a.groupIds), athleteIds: list(a.athleteIds) } : nobody());

function pinOf(b: Body): PinStart | null {
  if (typeof b.pin !== 'string' || !(b.pin in PIN_LABEL)) return null;
  const until = Date.parse(str(b.pinDate));
  return { choice: b.pin as PinChoice, date: Number.isNaN(until) ? '' : localField(until) };
}

/** The circle's story keeps its first line apart; one line alone was sent under the club's name (splitMessage). */
const circleText = (b: Body) => [str(b.title) === 'מדרגות' && str(b.text) ? '' : str(b.title), str(b.text)].filter(Boolean).join('\n');

export function returnedStart(d: Returned, now: number = Date.now()): ReturnedStart {
  const b = obj(d.body);
  switch (d.path) {
    case '/api/admin/club-stories': return { kind: 'circle', text: circleText(b), days: oneOf(b.days, [1, 2, 7] as const, 1), push: b.push === true };
    case '/api/admin/cheers': {
      const text = str(b.text), athleteId = str(b.athleteId);
      const end = text.indexOf(`](${athleteId})`), open = end < 0 ? -1 : text.lastIndexOf('@[', end);
      return {
        kind: 'cheer', athleteId, name: (open < 0 ? '' : text.slice(open + 2, end)) || null, reason: oneOf(b.reason, CHEER_REASONS, 'other'), text,
        push: b.push !== false, days: oneOf(b.days, [1, 3, 7] as const, 1),
      };
    }
    case '/api/admin/surveys': {
      const options = list(b.options_he);
      while (options.length < 2) options.push('');
      const track = audienceTrack(str(b.audience_type));
      const closes = Date.parse(str(b.closesAt)), r = obj(b.reminders);
      return {
        kind: 'survey', question: str(b.question_he), options, closesAt: Number.isNaN(closes) ? null : closes > now + 5 * 60_000 ? new Date(closes).toISOString() : 'past',
        audience: surveyAudience(b), track: track && (track === 'online' ? 'online' : 'teams'),
        push: b.push !== false, multi: b.multi === true, namesShown: b.anonymous !== true,
        reminders: {
          picked: b.reminders ? REMINDER_KEYS.filter((k) => list(r.picked).includes(k)) : [...REMINDER_KEYS],
          custom: list(r.custom).filter((x) => Date.parse(x) > now).map((x) => { const t = israelDateTime(x); return `${t.date}T${t.time}`; }),
        },
        pin: pinOf(b),
      };
    }
    default: {
      const a = obj(b.audience), at = Date.parse(str(b.scheduleAt));
      return {
        kind: 'message', text: str(b.text), imageUrl: str(b.imageUrl) || null, push: b.push !== false,
        audience: messageAudience(a),
        // An hour that passed stays "later", an hour from now: it never becomes "now" by itself.
        at: Number.isNaN(at) ? null : localField(Math.max(at, now + 60 * 60_000)), pin: pinOf(b),
      };
    }
  }
}

/** All its words, as people would read them. */
export function returnedText(d: Returned): string {
  const s = returnedStart(d);
  return s.kind === 'survey' ? [s.question, ...s.options.filter(Boolean).map((o) => `• ${o}`)].join('\n') : plainText(s.text);
}
