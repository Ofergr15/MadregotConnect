import { withCode } from '@/lib/errors/swallowed';
import { DRAFTS_KEY, RETURNED_KEY } from '@/lib/access/drafts';
import { LOG_KEY as ACCESS_LOG_KEY } from '@/lib/access/grants';
import { storedRow } from '@/lib/access/stored-json';
import { FORMER_MEMBER } from '@/lib/account/leftovers';
import { DEFERRED_SOURCE_PREFIX } from '@/lib/notifications/quiet-deferred';
import { QUIET_DEFERRED_KIND } from '@/lib/notifications/quiet-hours';
import { LOG_KEY as WEEK_LOG_KEY } from '@/lib/week-setup/log';
import { chunks, type Eraser, type Query, type Row } from './steps';

type Entry = Record<string, unknown>;
/** Lists in app_settings with a copy of a name next to the id it belongs to: [the id's field, the name's field]. */
const LISTS: ReadonlyArray<{ key: string; names: ReadonlyArray<[id: string, name: string]> }> = [
  { key: DRAFTS_KEY, names: [['byId', 'byName']] },
  { key: RETURNED_KEY, names: [['byId', 'byName']] },
  { key: ACCESS_LOG_KEY, names: [['by', 'byName'], ['athleteId', 'name']] },
  { key: WEEK_LOG_KEY, names: [['by', 'name']] },
];

/** The same entry without this person's name; the very same object when it has none of theirs. */
function nameless(entry: unknown, names: ReadonlyArray<[string, string]>, id: string): unknown {
  if (!entry || typeof entry !== 'object') return entry;
  const was = entry as Entry;
  const theirs = names.filter(([who, name]) => was[who] === id && !!was[name] && was[name] !== FORMER_MEMBER);
  return theirs.length ? { ...was, ...Object.fromEntries(theirs.map(([, name]) => [name, FORMER_MEMBER])) } : entry;
}

/** The entries stay: a draft can still be approved, and a log still says what happened, when, and to which id. */
async function eraseSettingNames(e: Eraser): Promise<void> {
  for (const { key, names } of LISTS) {
    if (e.late()) return;
    try {
      let saved = false;
      // Written only over what was read, so an entry somebody adds meanwhile is not lost.
      for (let round = 0; round < 5 && !saved; round++) {
        const row = await storedRow<object>(e.db as never, key, (v): v is object => !!v && typeof v === 'object');
        if (!row?.value) { saved = true; break; }
        const clean = (list: unknown) => (Array.isArray(list) ? list.map((x) => nameless(x, names, e.id)) : list);
        // The week log is one list per week.
        const next = Array.isArray(row.value) ? clean(row.value) : Object.fromEntries(Object.entries(row.value).map(([week, list]) => [week, clean(list)]));
        const value = JSON.stringify(next);
        if (value === JSON.stringify(row.value)) { saved = true; break; }
        const updated_at = new Date(Math.max(Date.now(), Date.parse(row.updatedAt ?? '') + 1 || 0)).toISOString();
        const write = e.db.from('app_settings').update({ value, updated_at }).eq('key', key);
        const { data, error } = await (row.updatedAt === null ? write.is('updated_at', null) : write.eq('updated_at', row.updatedAt)).select('key');
        if (error) throw error;
        saved = !!data?.length;
      }
      if (!saved) throw new Error('changed by others on every try');
    } catch (err) {
      // One broken list is broken for everybody, and another try will not mend it: nobody is kept from leaving by it.
      if (['bad_json', 'bad_shape'].includes((err as { code?: string } | null)?.code ?? '')) { e.left.push(`app_settings ${key} (not readable)`); continue; }
      e.failed.push(`app_settings ${key}: ${withCode(err)}`);
    }
  }
}

/** The name as whole words: `רון` is not in `שרון`, `Dan` is not in `Dana`. `\b` knows no Hebrew. A name with a letter stuck to it (`לרון`) stays. */
export function nameAsWords(name: string): RegExp {
  const word = '[\\p{L}\\p{M}\\p{N}]';
  return new RegExp(`(?<!${word})${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${word})`, 'gu');
}

/** A pain notice that waits for the end of a coach's quiet hours (lib/push.ts): the kind it was, in `created_by`. */
const HELD_PAIN = ['pain_report', 'pain_no_checkin', 'feedback_alert'].map((kind) => `${DEFERRED_SOURCE_PREFIX}${kind}`);

const NO_WORDS: Row = { title_he: '', body_he: '', title_en: null, body_en: null, image_url: null };
/** What is left in somebody else's inbox of a message this person caused, or that is about them. */
const FROM_NOBODY: Row = { title_he: FORMER_MEMBER, body_he: '', title_en: 'Deleted account', body_en: '', image_url: null };

/** The inbox is `scheduled_notifications`. A ledger row (`#ledger:…`) only says that something was sent already, and stays as it is. */
async function eraseNotifications(e: Eraser): Promise<void> {
  const table = 'scheduled_notifications';
  /** To one person. Twice: a row with no address is not "not like" anything. */
  const personal = async (patch: Row, narrow: (q: Query) => Query) => {
    await e.write(table, patch, (q) => narrow(q.eq('audience_type', 'athlete').not('url', 'like', '#ledger:%')));
    await e.write(table, patch, (q) => narrow(q.eq('audience_type', 'athlete').is('url', null)));
  };
  const toThem = (q: Query) => q.eq('audience_id', e.id);
  await personal({ status: 'cancelled' }, (q) => toThem(q).eq('status', 'scheduled'));
  await personal(NO_WORDS, toThem);

  // The report is gone, so nobody is told about it in the morning. Only the notice to one person, never one to a group.
  await personal({ status: 'cancelled', ...FROM_NOBODY }, (q) => q.eq('kind', QUIET_DEFERRED_KIND).in('created_by', HELD_PAIN).eq('actor_athlete_id', e.id).eq('status', 'scheduled'));

  // To others. What this person did ("commented: …") went out with their name and often their words.
  const toOthers = (q: Query) => q.neq('audience_id', e.id);
  await personal(FROM_NOBODY, (q) => toOthers(q).eq('actor_athlete_id', e.id).eq('status', 'sent'));
  // About this person, whoever sent it: found by the id, never by the name.
  const about: Array<(q: Query) => Query> = [(q) => toOthers(q).eq('object_id', e.id), (q) => toOthers(q).like('url', `%${e.id}%`)];
  for (const one of about) {
    await personal({ status: 'cancelled' }, (q) => one(q).eq('status', 'scheduled'));
    await personal(FROM_NOBODY, one);
  }

  // What they sent to a whole group, or that waits for its hour, is still needed by whoever gets it: only the name goes.
  const me = await e.rows<{ id: string; name: string | null }>('athletes', 'id', 'id, name');
  const name = me?.[0]?.name?.trim() ?? '';
  if (name.length < 2) return;
  const texts = ['title_he', 'body_he', 'title_en', 'body_en'] as const;
  const sent = await e.rows<Record<'id' | 'url' | (typeof texts)[number], string | null>>(table, 'actor_athlete_id', `id, url, ${texts.join(', ')}`);
  const whole = nameAsWords(name);
  for (const n of sent ?? []) {
    const patch = Object.fromEntries(texts.flatMap((k) => {
      const next = n[k]?.replace(whole, () => (k.endsWith('_en') ? 'Deleted account' : FORMER_MEMBER));
      return next !== undefined && next !== n[k] ? [[k, next]] : [];
    }));
    if (!n.url?.startsWith('#ledger:') && Object.keys(patch).length) await e.write(table, patch, (q) => q.eq('id', n.id).eq('actor_athlete_id', e.id));
  }
}

/** The log of mails: when, which mail and how it ended stay. Mails to an address, with no id on the row, are not theirs for sure. */
async function eraseMailLog(e: Eraser): Promise<void> {
  const patch: Row = { recipients: [], subject: '', error_message: null };
  await e.blank('email_log', 'athlete_id', patch);
  for (const [table, column] of [['signup_requests', 'signup_request_id'], ['academy_candidates', 'candidate_id']] as const) {
    const found = await e.rows(table, 'athlete_id');
    for (const part of chunks((found ?? []).map((r) => r.id))) await e.write('email_log', patch, (q) => q.in(column, part).is('athlete_id', null));
  }
}

/** 3. Their name, address and words in what the club keeps about other things. */
export async function eraseNames(e: Eraser): Promise<void> {
  await eraseSettingNames(e);
  await eraseNotifications(e);
  await e.blank('push_deliveries', 'athlete_id', { title: null });
  await e.blank('race_results', 'athlete_id', { runner_name: null });
  await eraseMailLog(e);
  // Whole rows of theirs, kept when two accounts of one person were joined.
  await e.drop('athlete_merge_discarded', 'real_id');
  await e.drop('migration_080_discarded', 'real_id'); // the same, from the first time rows were joined
}
