import { createServerClient } from '@/lib/supabase/server';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';

/** One read of the switch `send_approval_gate` (item 142), given up after 8 s: every group send asks it first. Null = not read. A file of its own, so every other test runs with it off (vitest.config.ts). */
export async function readApprovalSwitch(): Promise<boolean | null> {
  const { rows, failed } = await readEnablementRows(['send_approval_gate'], createServerClient({ shortReads: true }));
  return failed ? null : resolveClubScope('send_approval_gate', rows ?? []);
}
