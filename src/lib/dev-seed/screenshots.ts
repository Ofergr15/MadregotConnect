/**
 * Task 264 — the round-9 screens' states for the demo club (`npm run seed:demo`):
 *
 *   chat photos  — two photo messages per pack chat, in the shape #285 (task 182) writes: a Stream
 *                  message whose `group_photo` attachment carries only storage PATHS in the private
 *                  `group-chat-media` bucket, never a URL. The script uploads a small placeholder
 *                  WebP per size (scripts/seed-dev.mts --chat), so the in-page viewer has something
 *                  to sign and show.
 *   mutes        — `group_chat_mutes` (migration 370, #305): three runners muted their pack chat, so
 *                  the quiet unread badge and the mute toggle have an "on" state.
 *   weekly       — nothing new to write: the weekly summary screens compute from the runs, and
 *                  extras.ts already writes weekly_km_snapshots. `currentWeekCoverage` is what the
 *                  test pins — every runner has runs in the activity week the screens open on.
 *   race day     — race-live.ts covers on-course / finished / opted-out / not-started / LiveTrack
 *                  error; this adds the STALE runner (last position 6 min old, past the 3-min
 *                  "not updated" line of #202) by aging one position.
 *
 * Pure and deterministic like the other seed modules: fixed ids, no network, no clock. Nothing
 * here can cause a send — chat lines are written only with a DEV Stream app (--chat) and pushes
 * are never triggered by a seed.
 */
import { activityWeekStart } from '@/lib/utils';
import { SEED_GROUPS, seedId, type SeedClub } from './club';

type Row = Record<string, unknown>;

/** #285's bucket and sizes (lib/group-chat/photos.ts on that branch). */
export const SEED_CHAT_PHOTO_BUCKET = 'group-chat-media';
export const SEED_CHAT_PHOTO_SIZES = { thumb: 320, medium: 1080, full: 2048 } as const;
type Size = keyof typeof SEED_CHAT_PHOTO_SIZES;

export interface SeedChatPhoto {
  messageId: string;
  channelId: string;
  groupId: string;
  userId: string;
  text: string;
  photoId: string;
  /** Placeholder colour of the uploaded image (brand blue / orange / ink). */
  color: string;
  width: number;
  height: number;
  attachment: { type: 'group_photo'; photo_id: string; paths: Record<Size, string>; width: number; height: number };
}

export interface SeedScreenshots {
  group_chat_mutes: Row[];
  chatPhotos: SeedChatPhoto[];
}

export const SEED_SCREENSHOT_TABLES = ['group_chat_mutes'] as const;
export const SEED_SCREENSHOT_CONFLICT: Record<(typeof SEED_SCREENSHOT_TABLES)[number], string> = {
  group_chat_mutes: 'athlete_id,group_id',
};

const packChannelId = (groupId: string) => `academy-pack-${groupId}`;
const COLORS = ['#1525FF', '#FF5315', '#1D1E26'];
const CAPTIONS = ['הזריחה בנמל הבוקר', 'אחרי האינטרוולים', 'הדבוקה בסוף הארוכה'];

export const photoPath = (groupId: string, photoId: string, size: Size) => `${groupId}/${photoId}@${size}.webp`;

export function buildSeedScreenshots(club: SeedClub, opts: { anchor: string }): SeedScreenshots {
  const runners = club.athletes.filter((a) => a.group_id);
  const created = `${opts.anchor}T07:30:00Z`;

  // Three runners, one per pack, muted their pack's chat.
  const group_chat_mutes: Row[] = SEED_GROUPS.flatMap((g): Row[] => {
    const groupId = seedId(`group:${g.key}`);
    const member = runners.filter((a) => a.group_id === groupId)[1];
    return member ? [{ athlete_id: member.id, group_id: groupId, created_at: created }] : [];
  });

  const chatPhotos: SeedChatPhoto[] = SEED_GROUPS.flatMap((g, gi) => {
    const groupId = seedId(`group:${g.key}`);
    const members = runners.filter((a) => a.group_id === groupId);
    return [0, 1].map((n) => {
      const photoId = seedId(`chat-photo:${g.key}:${n}`);
      const author = members[(n * 2 + gi) % Math.max(1, members.length)];
      const [width, height] = n === 0 ? [1080, 810] : [810, 1080];
      const paths = Object.fromEntries(
        (Object.keys(SEED_CHAT_PHOTO_SIZES) as Size[]).map((s) => [s, photoPath(groupId, photoId, s)]),
      ) as Record<Size, string>;
      return {
        messageId: seedId(`chat-photo-msg:${g.key}:${n}`),
        channelId: packChannelId(groupId),
        groupId,
        userId: String(author?.id ?? ''),
        text: n === 0 ? CAPTIONS[gi % CAPTIONS.length] : '',
        photoId,
        color: COLORS[(gi + n) % COLORS.length],
        width, height,
        attachment: { type: 'group_photo' as const, photo_id: photoId, paths, width, height },
      };
    }).filter((p) => p.userId);
  });

  return { group_chat_mutes, chatPhotos };
}

/** Minutes past which the live board calls a runner "not updated" (#202: 3 min). */
export const STALE_AFTER_MIN = 3;
export const SEED_STALE_AGE_MIN = 6;

/**
 * The race-live scenario with one on-course runner's last position aged past the stale line.
 * Returns a copy; the runner chosen is the first one with a position after the first two.
 */
export function withStaleRunner(positions: Row[], anchorIso: string): { positions: Row[]; staleAthleteId: string | null } {
  const anchor = Date.parse(anchorIso);
  const idx = positions.length > 2 ? 2 : positions.length - 1;
  if (idx < 0 || !Number.isFinite(anchor)) return { positions: [...positions], staleAthleteId: null };
  const out = positions.map((p, i) => (i === idx ? { ...p, at: new Date(anchor - SEED_STALE_AGE_MIN * 60_000).toISOString() } : { ...p }));
  return { positions: out, staleAthleteId: String(positions[idx].athlete_id) };
}

/** Runners with at least one run in the activity week of the anchor — what the weekly screens open on. */
export function currentWeekCoverage(club: SeedClub, anchor: string): { runners: number; withRuns: number; week: string } {
  const week = activityWeekStart(`${anchor}T12:00:00+00:00`);
  const runners = club.athletes.filter((a) => a.group_id).map((a) => a.id);
  const ran = new Set(
    (club.athlete_activities as Array<{ athlete_id: unknown; start_time: string }>)
      .filter((r) => activityWeekStart(r.start_time) === week)
      .map((r) => r.athlete_id),
  );
  return { runners: runners.length, withRuns: runners.filter((id) => ran.has(id)).length, week };
}
