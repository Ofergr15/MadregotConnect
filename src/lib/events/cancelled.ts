import { createHash } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { u21Among } from '@/lib/academy/u21';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { IN_CHUNK, readIn, registeredByEvent } from '@/lib/cron/tick-batch';
import { eventCancelledCopy } from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { localesForAthletes, notifyAthletes } from '@/lib/push';
import { isMissingSchema } from './lifecycle';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * R6-07: an event that was cancelled stays, with everything on it, and is marked "בוטל". `events.status` takes only draft,
 * scheduled and published, so the mark is one `app_settings` row per event. Its key is unique: of two cancels at once one
 * writes it, and only that one sends the message. What is read here does not ask the switch: an event people were told is off
 * must not come back to life because the button was hidden.
 */
type Db = ReturnType<typeof createServerClient>;

const PREFIX = 'event_cancelled:';

export interface CancelledEvent {
  at: string;
  by: string | null;
  /** To how many the message went. */
  people: number;
  /** Of them, whom it did not reach. Null: the sending did not end, so it is not known. */
  notTold: number | null;
}

function parse(value: unknown): CancelledEvent | null {
  try {
    const v = (typeof value === 'string' ? JSON.parse(value) : value) as CancelledEvent | null;
    return v && typeof v.at === 'string' ? v : null;
  } catch { return null; }
}

/** Every cancelled event, by id. Throws when it could not be read. */
export async function cancelledEvents(db: Db): Promise<Map<string, CancelledEvent>> {
  const { data, error } = await db.from('app_settings').select('key, value').like('key', `${PREFIX}%`);
  if (error) {
    if (isMissingSchema(error)) return new Map();
    throw error;
  }
  const out = new Map<string, CancelledEvent>();
  for (const r of (data ?? []) as Array<{ key: string; value: unknown }>) {
    const v = parse(r.value);
    if (v) out.set(r.key.slice(PREFIX.length), v);
  }
  return out;
}

/** The same for a list that is only looked at: not read = no marks, never a calendar that does not open. */
export async function cancelledForShow(read: () => Promise<Map<string, CancelledEvent>>): Promise<Map<string, CancelledEvent>> {
  try { return await read(); } catch (e) {
    console.error('[events] which events are cancelled was not read', errorCode(e));
    return new Map();
  }
}

export async function eventCancelled(db: Db, eventId: string): Promise<CancelledEvent | null> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', PREFIX + eventId).maybeSingle();
  if (error) {
    if (isMissingSchema(error)) return null;
    throw error;
  }
  return parse((data as { value?: unknown } | null)?.value);
}

/** What a member sees of it: that it is off, and since when. */
export function withCancelled<T extends object>(row: T, c: CancelledEvent | null | undefined): T {
  return c ? { ...row, cancelled: true, cancelled_at: c.at } : row;
}

export interface CancelPreview {
  /** How many get the message: registered and waiting, active members. */
  people: number;
  /** Registered or waiting and under 21: nothing is sent to them, so somebody has to tell them. */
  under21: number;
  /** The message as each of them reads it, by language. */
  texts: Array<{ locale: NotificationLocale; title: string; body: string; people: number }>;
  /** What a confirm sends back: the message goes only to those who were counted, in the words that were shown. */
  seen: string;
}

const inParts = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / IN_CHUNK) }, (_, i) => ids.slice(i * IN_CHUNK, (i + 1) * IN_CHUNK));

export async function cancelPreview(db: Db, event: { id: string; name: string; date: string }): Promise<CancelPreview & { ids: string[] }> {
  // All of them, however many: paged, and the people in lists that fit an address.
  const signed = [...new Set((await registeredByEvent(db, [event.id])).get(event.id) ?? [])];
  let ids: string[] = [], under21 = 0;
  if (signed.length) {
    const [active, young, tests] = await Promise.all([
      readIn<{ id: string }>('active members', signed, (some, from, to) => db.from('athletes').select('id').in('id', some).eq('status', 'active').order('id').range(from, to), { orThrow: true }),
      Promise.all(inParts(signed).map((some) => u21Among(db as never, some))).then((parts) => new Set(parts.flatMap((p) => [...p]))),
      testAccountIds(db, { orThrow: true }),
    ]);
    const members = active.map((a) => a.id).filter((id) => !tests.has(id));
    ids = members.filter((id) => !young.has(id)).sort();
    under21 = members.length - ids.length;
  }
  const locales = new Map((await Promise.all(inParts(ids).map((some) => localesForAthletes(some)))).flatMap((m) => [...m]));
  const by = (l: NotificationLocale) => ids.filter((id) => (locales.get(id) ?? 'he') === l).length;
  // Nobody to tell: no text either.
  const texts = (['he', 'en'] as const).map((locale) => ({ locale, ...eventCancelledCopy(locale, event), people: by(locale) })).filter((t) => t.people > 0);
  const seen = createHash('sha256').update(JSON.stringify([ids, under21, texts.map((t) => [t.title, t.body])])).digest('hex').slice(0, 32);
  return { ids, people: ids.length, under21, texts, seen };
}

/** False = somebody cancelled it already: the message is theirs, and nothing is sent again. */
export async function markCancelled(db: Db, eventId: string, c: CancelledEvent): Promise<boolean> {
  const { error } = await db.from('app_settings').insert({ key: PREFIX + eventId, value: JSON.stringify(c), updated_at: c.at });
  if (error && error.code !== '23505') throw error;
  return !error;
}

/** The message, once, to those who were counted. Answers the mark with how it went. */
export async function tellCancelled(db: Db, event: { id: string; name: string; date: string }, ids: string[], c: CancelledEvent): Promise<CancelledEvent> {
  const results: Awaited<ReturnType<typeof notifyAthletes>> = [];
  // One part after the other: each has its own ten at a time.
  for (const some of inParts(ids)) results.push(...await notifyAthletes(some.map((athleteId) => ({
    athleteId, kind: 'event_cancelled', category: 'events' as const, tag: `event-cancelled-${event.id}`,
    url: `/dashboard/calendar/${encodeURIComponent(event.id)}`,
    copy: (locale: NotificationLocale) => eventCancelledCopy(locale, event),
  }))));
  const done = { ...c, notTold: results.filter((r) => r.status === 'rejected' || r.value.lost).length };
  const { error } = await db.from('app_settings').update({ value: JSON.stringify(done), updated_at: new Date().toISOString() }).eq('key', PREFIX + event.id);
  if (error) console.error(`[events] ${event.id} is cancelled and its message went out, how it went was not kept`, errorCode(error));
  return done;
}
