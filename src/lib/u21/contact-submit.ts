/** One send of the U21 contact form, for both of its addresses: POST /api/u21/contact and, while `u21_contact_only` is on, POST /api/u21/register. */
import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { HONEYPOT_FIELD, clientIp, createRateLimiter, isBotSubmit } from '@/lib/academy/intake';
import { mayLeaveU21Contact } from '@/lib/join-flow/limits';
import { tellStaffOfU21Request } from './contact-notify';
import { readU21Contact } from './contact';
import { CONTACT_NO_STORE, CONTACT_TABLE, contactErr, contactErrorCode, contactTableMissing, contactUnsure } from './contact-server';

// This server's own memory, in front of the count that all servers share (mayLeaveU21Contact).
const allowFromIp = createRateLimiter(10, 60_000);
/** By the address AND the number together: nobody can use up somebody else's number, and a refusal says nothing about who already sent it. */
const allowForPhone = createRateLimiter(5, 60 * 60_000);
const received = () => NextResponse.json({ ok: true, status: 'received' }, { headers: CONTACT_NO_STORE });

const FIELDS: ReadonlySet<string> = new Set(['fullName', 'phone', 'birthDate', 'parentPhone', HONEYPOT_FIELD]);

/** The switch and the env are checked by the route. `ok: true` is said only when the row is there, or was there. */
export async function submitU21Contact(request: Request, db: ReturnType<typeof createServerClient>): Promise<Response> {
  const ip = clientIp(request.headers);
  if (!allowFromIp(ip)) return contactErr(429, 'too_many');
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return contactErr(400, 'bad_request');
  const sent = body as Record<string, unknown>;
  // Anything more than the form asks (an email, a health answer, the long form) is refused whole. Which field it was is not repeated.
  if (Object.keys(sent).some((k) => !FIELDS.has(k))) return contactErr(400, 'unknown_field');
  if (isBotSubmit(sent)) return received();

  const { row, errors } = readU21Contact(sent);
  if (!row) return NextResponse.json({ error: 'validation', code: 'validation', errors }, { status: 400, headers: CONTACT_NO_STORE });
  const pair = `${ip}|${row.phone}`;
  if (!allowForPhone(pair)) return contactErr(429, 'too_many');

  // Not counted (no answer, no key) = not sent, and said so: never let through.
  const counted = await mayLeaveU21Contact(db, row.phone, ip).catch((e: unknown) => {
    console.error('[u21/contact] the limit was not read:', contactErrorCode(e));
    return null;
  });
  if (!counted?.ok) {
    allowForPhone.giveBack(pair);
    return counted ? contactErr(429, 'too_many') : contactErr(503, 'unavailable');
  }
  const notKept = () => {
    allowForPhone.giveBack(pair);
    return counted.giveBack();
  };

  const { error } = await db.from(CONTACT_TABLE).insert({ ...row, status: 'open' }).then((r) => r, async (e: unknown) => {
    await notKept();
    throw e;
  });
  if (!error) {
    await tellStaffOfU21Request(db);
    return received();
  }
  // The same details are waiting already (the table's unique index): the same request, sent twice. Staff heard of it once.
  if (error.code === '23505') return received();
  await notKept();   // through no fault of theirs
  console.error('[u21/contact] not saved:', contactErrorCode(error));
  if (contactUnsure(error)) return contactErr(504, 'no_answer');
  return contactTableMissing(error) ? contactErr(503, 'unavailable') : contactErr(500, 'not_saved');
}
