// One-off: take out of every pack chat whoever should not be in it (under 21, left the chat, no longer in the pack).
// Logic + tests: src/lib/group-chat/sync-all.ts, src/__tests__/packChatDoors.test.ts.
//
// NOBODY RUNS IT WITH --execute WITHOUT THE OWNER'S YES: it takes people out of a chat.
// DRY RUN BY DEFAULT: it reads, prints counts only, and changes nothing.
//   npx tsx ./scripts/sync-pack-chats.mts             # dry run
//   npx tsx ./scripts/sync-pack-chats.mts --execute   # the same counts, a typed confirmation, then the removal
// Needs .env.local (Supabase URL + service role key, STREAM_API_KEY + STREAM_API_SECRET) of the project it is pointed at.
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';
import { runPackChatSyncCli } from '@/lib/group-chat/sync-all';
import { getStreamServerClient } from '@/lib/stream/server';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local'); process.exit(1); }
console.log(`project: ${new URL(url).host}`);

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

process.exit(await runPackChatSyncCli({
  db: createClient(url, key), stream: getStreamServerClient(), argv: process.argv.slice(2), log: (l) => console.log(l), ask,
}));
