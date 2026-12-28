import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { IN_CHUNK } from '@/lib/cron/tick-batch';
import { sendEmail } from '@/lib/email';
import { recipientsForKind } from '@/lib/notifications/routing';
import { notifyStaff, staffRecipientIds } from '@/lib/notifications/staff';
import type { PushCopy } from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import type { NotificationCategory } from '@/lib/push';

/**
 * A MANAGEMENT ALERT THAT HAS TO BE SEEN, AND IS CHECKED (Ofer, 10-23: "make sure the
 * alert was received; if not, raise an alert that the notification system has a problem").
 *
 * "Sent" proves nothing: Apple accepts a push to a device that is long gone (see
 * /api/push/receipt). What proves it is a phone saying it SHOWED it — the receipt that
 * stamps push_subscriptions.last_success_at. So the alert is sent, and remembered; a later
 * run (the next cron, CHECK_AFTER_MS on) asks whether any recipient's device has reported
 * since. If none has, the push side is broken — and the one way left to say so is email,
 * to the same people.
 */

const KEY = 'alert_checks';
/** Long enough for a phone to have shown it and said so. */
export const CHECK_AFTER_MS = 5 * 60_000;

export interface PendingCheck { tag: string; title: string; sentAt: string; ids: string[] }

async function readPending(): Promise<PendingCheck[]> {
  const { data } = await createServerClient().from('app_settings').select('value').eq('key', KEY).maybeSingle();
  try { return data?.value ? (JSON.parse(data.value as string) as PendingCheck[]) : []; } catch { return []; }
}
async function writePending(list: PendingCheck[]): Promise<void> {
  await createServerClient().from('app_settings').upsert({ key: KEY, value: JSON.stringify(list), updated_at: new Date().toISOString() }, { onConflict: 'key' });
}

/** The recipients' own addresses (the Madregot admin account's included). */
async function emailsOf(ids: string[]): Promise<string[]> {
  const { data } = await createServerClient().from('athletes').select('email').in('id', ids);
  return [...new Set(((data || []) as Array<{ email: string | null }>).map((r) => r.email).filter((e): e is string => !!e))];
}

/**
 * Send it to the kind's people (the admins and Ofer by default), and queue the check.
 * `email`: the same alert by mail too, for the ones that must not be missed (Ofer, 10-23:
 * the videos' 50% and 80% — "like the push, an email as well").
 */
export async function sendConfirmedAlert(opts: {
  kind: string; url: string; tag: string; category: NotificationCategory;
  copy: (locale: NotificationLocale) => PushCopy;
  email?: boolean;
}): Promise<{ recipients: number; sent: number; emailed: boolean }> {
  const ids = [...new Set((await recipientsForKind(opts.kind)) ?? (await staffRecipientIds()))];
  const sentAt = new Date().toISOString();
  const { email, ...push } = opts;
  const res = await notifyStaff(push);
  let emailed = false;
  if (email && ids.length) {
    const to = await emailsOf(ids).catch(() => [] as string[]);
    const { title, body } = opts.copy('he');
    if (to.length) {
      const r = await sendEmail({
        template: opts.kind,
        to,
        subject: title,
        html: `<div dir="rtl" style="font-family:-apple-system,Arial,sans-serif;font-size:15px;line-height:1.5"><p><b>${escapeHtml(title)}</b></p><p>${escapeHtml(body)}</p><p><a href="https://www.madregot.app${opts.url}">לפתוח במדרגות</a></p></div>`,
      });
      emailed = r.ok;
    }
  }
  if (ids.length) {
    const list = await readPending().catch(() => [] as PendingCheck[]);
    await writePending([...list.filter((p) => p.tag !== opts.tag), { tag: opts.tag, title: opts.copy('he').title, sentAt, ids }]).catch(() => {});
  }
  return { ...res, emailed };
}

/** Whether any of `ids`' devices reported showing a push since `since`. */
export async function confirmedSince(ids: string[], since: string): Promise<number> {
  const { data } = await createServerClient().from('push_subscriptions').select('athlete_id').in('athlete_id', ids).gte('last_success_at', since);
  return new Set(((data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id)).size;
}

/**
 * Every row whose `col` is in `ids`, in one `IN (…)` per IN_CHUNK ids and paged past the
 * 1000-row cap. `null` when any part of it failed, so the caller can fall back to the
 * per-alert reads and keep their exact outcome (one alert's failure stays that alert's).
 */
async function readBatch<T>(
  ids: string[],
  page: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[] | null> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += IN_CHUNK) chunks.push(unique.slice(i, i + IN_CHUNK));
  try {
    const rows = await Promise.all(chunks.map((chunk) => fetchAllRows<T>((from, to) => page(chunk, from, to))));
    return rows.flat();
  } catch (err) {
    console.warn('[alerts] batched read failed, falling back per alert', errorCode(err));
    return null;
  }
}

/**
 * The checks that are due: confirmed → dropped; not → an email to the same people that
 * the notification system has a problem. Returns what it found, for the cron's log.
 *
 * One read per table for all the due checks together (it used to be two per check): the
 * devices that reported since the earliest due send, then the addresses of the unconfirmed
 * checks' people; each check is then decided in memory exactly as its own reads did.
 */
export async function verifyPendingAlerts(now = Date.now()): Promise<Array<{ tag: string; confirmed: number; of: number }>> {
  const list = await readPending();
  const due = list.filter((p) => now - Date.parse(p.sentAt) >= CHECK_AFTER_MS);
  if (!due.length) return [];
  const db = createServerClient();

  // Devices: athlete_id → the latest report each device made, since the earliest due send.
  const earliest = due.reduce((a, p) => (Date.parse(p.sentAt) < Date.parse(a) ? p.sentAt : a), due[0].sentAt);
  const subs = await readBatch<{ athlete_id: string; last_success_at: string }>(due.flatMap((p) => p.ids), (chunk, from, to) =>
    db.from('push_subscriptions').select('id, athlete_id, last_success_at').in('athlete_id', chunk).gte('last_success_at', earliest).order('id').range(from, to));
  const confirmedOf = async (p: PendingCheck): Promise<number> => {
    if (!subs) return confirmedSince(p.ids, p.sentAt);
    const ids = new Set(p.ids);
    const since = Date.parse(p.sentAt);
    return new Set(subs.filter((r) => ids.has(r.athlete_id) && Date.parse(r.last_success_at) >= since).map((r) => r.athlete_id)).size;
  };

  const out: Array<{ tag: string; confirmed: number; of: number }> = [];
  const unseen: PendingCheck[] = [];
  for (const p of due) {
    const confirmed = await confirmedOf(p);
    out.push({ tag: p.tag, confirmed, of: p.ids.length });
    if (confirmed === 0) unseen.push(p);
  }

  // Addresses: only for the checks no phone confirmed, as before.
  const people = unseen.length
    ? await readBatch<{ id: string; email: string | null }>(unseen.flatMap((p) => p.ids), (chunk, from, to) =>
      db.from('athletes').select('id, email').in('id', chunk).order('id').range(from, to))
    : [];
  const emailById = new Map((people || []).map((r) => [r.id, r.email]));
  const addressesOf = async (p: PendingCheck): Promise<string[]> => {
    if (!people) return emailsOf(p.ids);
    return [...new Set(p.ids.map((id) => emailById.get(id)).filter((e): e is string => !!e))];
  };

  for (const p of unseen) {
    console.error('[alerts] not seen on any phone', p.tag, p.sentAt);
    const to = await addressesOf(p);
    if (to.length) {
      await sendEmail({
        template: 'push_not_seen',
        to,
        subject: '⚠️ בעיה במערכת ההתראות של מדרגות',
        html: `<div dir="rtl" style="font-family:-apple-system,Arial,sans-serif;font-size:15px;line-height:1.5">
<p><b>התראה לא הגיעה לאף טלפון.</b></p>
<p>ההתראה „${escapeHtml(p.title)}" נשלחה ב־${new Date(p.sentAt).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' })} אל ${p.ids.length} אנשי ניהול, ואף מכשיר לא אישר שהציג אותה.</p>
<p>כדאי לבדוק: האפליקציה מותקנת במסך הבית, ההתראות מופעלות בהגדרות הטלפון ובאפליקציה (הגדרות ← התראות ← בדיקת התראה).</p>
</div>`,
      });
    }
  }
  await writePending(list.filter((p) => !due.includes(p)));
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
