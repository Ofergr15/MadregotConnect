// One-off: close the chats of everybody who was removed from the club before `removed_member_chat_closes` was turned on.
// Logic + tests: src/lib/stream/close-removed.ts, src/__tests__/closeRemovedChats.test.ts.
//
// LOOK ONLY BY DEFAULT: it reads, prints counts only, and changes nothing.
//   npx tsx ./scripts/close-removed-chats.mts                         # the look
//   npx tsx ./scripts/close-removed-chats.mts --execute --limit=1     # the same counts, the number and the project typed in, then one person
//   npx tsx ./scripts/close-removed-chats.mts --execute               # 25 people; run it again until "still to close: 0"
// `--execute` works on the production project only. It starts only while the owner's switch is on AND he turned it on himself. Turning it off stops a run within five people; Ctrl-C stops
// after the person it is at. No message is deleted, and whoever returns to the club is put back in their chats.
// Needs .env.local (Supabase URL + service role key, STREAM_API_KEY + STREAM_API_SECRET) of the project it is pointed at.
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';
import { runCloseRemovedCli } from '@/lib/stream/close-removed';
import { getStreamServerClient } from '@/lib/stream/server';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local'); process.exit(1); }
const host = new URL(url).host;
console.log(`project: ${host}`);

let stop = false;
process.on('SIGINT', () => {
  if (stop) process.exit(130);
  stop = true;
  console.log('Stopping after this person. Ctrl-C again stops at once.');
});
async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // While the question is open, Ctrl-C belongs to it: no answer, so nothing is started.
  const gone = new Promise<string>((resolve) => { rl.on('SIGINT', () => resolve('')); });
  try { return await Promise.race([rl.question(question), gone]); } finally { rl.close(); }
}

process.exit(await runCloseRemovedCli({
  db: createClient(url, key), stream: getStreamServerClient(), host, argv: process.argv.slice(2), log: (l) => console.log(l), ask, stop: () => stop,
}));
