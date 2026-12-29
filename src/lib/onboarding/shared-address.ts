import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

/**
 * Many people behind one network address: a hall on one Wi-Fi, or phones of one mobile carrier.
 *
 * The usual limits of one address are 40 join forms a minute and 300 answers a minute of the waiting screen, which is about 60 open
 * screens. Above 60 the refused questions count too, so while everybody waits nobody's screen moves. With the club switch
 * `shared_address_room` (off by default) one address gets the numbers here. What one person may send is not changed, and neither
 * is any limit on codes. In memory, per server copy, as those limits are.
 */
export const SHARED_ROOM = { joins: 400, waiting: 3000 } as const;

const KEEP_MS = 30_000;
let last: { on: boolean; at: number } | null = null;

/** Asked only when the usual limit was reached, and at most twice a minute. Not read = off. Never throws. */
export async function sharedRoomOn(now = Date.now()): Promise<boolean> {
  if (last && now - last.at < KEEP_MS) return last.on;
  const { rows } = await readClubEnablementRows(['shared_address_room']).catch(() => ({ rows: null }));
  last = { on: !!rows && resolveClubScope('shared_address_room', rows), at: now };
  return last.on;
}

export function __resetSharedRoom() {
  last = null;
}
