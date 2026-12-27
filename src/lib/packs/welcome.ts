// ── The pack leader's welcome: the parts with no reads (Q11) ────────────────
import { joiningApproval } from '@/lib/athletes/joined';
import { PACK_HISTORY_EPOCH } from '@/lib/groups/pack-history';

export const PACK_WELCOME_FEATURE = 'pack_leader_welcome' as const;
/** To the new runner, from the leader. */
export const PACK_WELCOME_KIND = 'pack_welcome';
/** To a leader who asked for it: somebody joined. */
export const PACK_JOIN_KIND = 'pack_join';
/** The leader's own switch in `athletes.notification_prefs`; anything but `true` is off. */
export const PACK_JOIN_PREF = 'packJoins';

const DAY_MS = 86_400_000;
/** How long somebody is new in a pack. */
export const NEW_FOR_MS = 14 * DAY_MS;
/** "Somebody joined" is news for this long: a leader who turns the switch on is not told of the whole fortnight. */
export const JOIN_NEWS_MS = 2 * DAY_MS;

/** A welcome that is still "sending" after this long stopped halfway (no request runs so long): whether it arrived is looked up. */
export const SENDING_MS = 6 * 60_000;

/** Characters, of the line a leader may add. */
export const LINE_MAX = 140;

export interface JoinFacts { approved_at?: string | null; created_at?: string | null }
export interface MoveFacts { group_id: string | null; from_date: string; created_at?: string | null; changed_by?: string | null }

/**
 * When this member became new in the pack, or null when they are not: let in to the club, or moved into this pack by
 * staff, in the last 14 days. A pack they picked themselves later is no news. `moves` are the member's own.
 */
export function newSince(who: JoinFacts, moves: MoveFacts[], packId: string, nowMs: number): string | null {
  // No approval on record (added by staff): the day the account was made. An approval of a member of long standing is none.
  const joined = who.approved_at ? joiningApproval(who) : who.created_at;
  const moved = moves.filter((m) => m.group_id === packId && m.changed_by === 'coach' && m.from_date > PACK_HISTORY_EPOCH)
    .map((m) => m.created_at ?? `${m.from_date.slice(0, 10)}T00:00:00Z`);
  const fresh = [joined, ...moved].filter((at): at is string => {
    const age = nowMs - Date.parse(at ?? '');
    return age <= NEW_FOR_MS && age >= -DAY_MS; // a date that is none: no
  });
  return fresh.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
}

export const firstNameOf = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';

// Read on a plain copy of the line (`plain`): what a phone would turn into something to tap.
const LINK = new RegExp([
  String.raw`:\/\/|\bwww\.|\S@\S`,
  String.raw`[^\s.]\.(?!\p{Script=Hebrew})\p{L}{2}`, // bit.ly, пример.рф; not "נתראה.מחכים", a space forgotten
  String.raw`\.(?:ישראל|קום)(?!\p{L})|\S\.\p{L}+\/`,
  String.raw`(?<!\d)\d{1,3}(?:\.\d{1,3}){3}(?!\d)`, // 1.2.3.4
].join('|'), 'iu');
/** A phone number, however it is spaced. Dates, hours and distances are not one. */
const PHONE = /\d{7}|(?<!\d)(?:\+|00|0|972)[\s()-]*\d(?:[\s()-]*\d){7}|(?<!\d)0\d{1,2}\.\d{3}\.?\d{4}/;

/** Wide letters as plain ones, other digits as 0-9, and nothing that cannot be seen. */
const plain = (line: string) => line.normalize('NFKD').replace(/[\p{Cf}\p{Mn}\u115F\u1160\u3164]/gu, '').replace(/\u3002/g, '.')
  .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) & 15));

// Direction marks and invisible characters go: they can turn a line around or hide a link. A joiner stays inside an emoji.
const HIDDEN = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D|(?![\u200D\u{E0020}-\u{E007F}])\p{Cf}/gu;

/** The leader's own line: one line, trimmed. '' = none. Too long, or with a link, an address or a phone number: refused, not cut. */
export function readLine(v: unknown): { ok: true; line: string } | { ok: false; code: 'bad_request' | 'line_too_long' | 'line_has_link' } {
  if (v === undefined || v === null) return { ok: true, line: '' };
  if (typeof v !== 'string') return { ok: false, code: 'bad_request' };
  const line = v.replace(HIDDEN, '').replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim();
  if ([...line].length > LINE_MAX) return { ok: false, code: 'line_too_long' };
  const seen = plain(line);
  if (LINK.test(seen) || PHONE.test(seen)) return { ok: false, code: 'line_has_link' };
  return { ok: true, line };
}
