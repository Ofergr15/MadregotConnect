import { CHANNEL_TYPE, getStreamServerClient } from '@/lib/stream/server';
import { errorCode } from '@/lib/errors/swallowed';
import { academyChannelId, snapshotFromMessages } from './thread';

/** Only the newest message per side decides — same window as the inbox. */
const MESSAGE_WINDOW = 20;
/** Stream caps queryChannels at 30 per call. */
const CHANNEL_PAGE = 30;
/** The home does not wait for the chat longer than this. */
const TIMEOUT_MS = 2500;

export interface LastWords { traineeAt: string | null; staffAt: string | null }

/**
 * When each trainee, and their staff, last typed in the coach thread. Lines the app wrote do not
 * count (`isAppWritten`), exactly as in the inbox. Best-effort: Stream down, slow or not
 * configured gives an empty map, and the caller goes on with what its tables say.
 */
export async function readLastWords(athleteIds: string[]): Promise<Map<string, LastWords>> {
  const none = new Map<string, LastWords>();
  if (!athleteIds.length || !process.env.STREAM_API_KEY || !process.env.STREAM_API_SECRET) return none;
  const byChannel = new Map(athleteIds.map((id) => [academyChannelId(id), id]));
  const channelIds = [...byChannel.keys()];

  const read = async () => {
    const stream = getStreamServerClient();
    const pages: string[][] = [];
    for (let i = 0; i < channelIds.length; i += CHANNEL_PAGE) pages.push(channelIds.slice(i, i + CHANNEL_PAGE));
    const out = new Map<string, LastWords>();
    await Promise.all(pages.map(async (page) => {
      const channels = await stream.queryChannels(
        { type: CHANNEL_TYPE, id: { $in: page } },
        [{ last_message_at: -1 }],
        // No user_id: a server read touches nobody's read state.
        { limit: CHANNEL_PAGE, message_limit: MESSAGE_WINDOW, state: true, watch: false, presence: false },
      );
      for (const ch of channels) {
        const id = ch.id ? byChannel.get(ch.id) : undefined;
        if (!id) continue;
        const s = snapshotFromMessages(id, id, ch.state.messages ?? [], 0);
        out.set(id, { traineeAt: s.lastTraineeMessageAt, staffAt: s.lastStaffMessageAt });
      }
    }));
    return out;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS} ms`)), TIMEOUT_MS); }),
    ]);
  } catch (err) {
    console.error('[academy hub] the chat was not read, counting without it:', errorCode(err));
    return none;
  } finally {
    clearTimeout(timer);
  }
}
