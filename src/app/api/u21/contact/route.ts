import { createServerClient } from '@/lib/supabase/server';
import { assertU21ServerEnv } from '@/lib/u21/env-guard';
import { contactClosed, contactErr, contactErrorCode, u21ContactSwitch } from '@/lib/u21/contact-server';
import { submitU21Contact } from '@/lib/u21/contact-submit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/u21/contact: leave your details for the U21 track, and the staff phone (switch `u21_contact_only`, off = 404, not read = 503).
 * Public. Body { fullName, phone, birthDate, parentPhone? } and nothing else (400 `unknown_field`). Keeps one row and tells
 * admins that it waits, with no detail of it. To the person: no account, no mail, no link. What was typed is in no log.
 */
export async function POST(request: Request) {
  try {
    const env = assertU21ServerEnv();
    if (env.denied) return env.denied;
    const db = createServerClient();
    return contactClosed(await u21ContactSwitch(db)) ?? await submitU21Contact(request, db);
  } catch (error) {
    console.error('[u21/contact] failed:', contactErrorCode(error));
    return contactErr(500, 'not_saved');
  }
}
