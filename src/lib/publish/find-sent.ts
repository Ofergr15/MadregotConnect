import { REQUEST_TIMEOUT_MS, apiHeaders } from '@/lib/api';
import type { PublishedPost } from '@/lib/content/hub';
import { audienceTargets, plainText, postedText, splitMessage, type AudienceChoice } from './model';

/**
 * WAS IT SENT? For something that goes to the club and whose send got no answer (lib/http/save-or-find). Looked for by its
 * words among what was made since the button was pressed: the same words last week are another message. `true` = it is there,
 * undefined = it is not. Throws when that is not known, and then nothing is sent again.
 */
type Found = Promise<true | undefined>;
class NotRead extends Error { constructor(readonly status: number) { super(`not read: ${status}`); } }

async function read<T>(url: string): Promise<{ data: T; res: Response }> {
  const res = await fetch(url, { headers: await apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new NotRead(res.status);
  return { data: (await res.json()) as T, res };
}

/** By the server's own clock (its Date header), so a phone whose clock is wrong finds the same. */
export function madeSince(res: Pick<Response, 'headers'>, pressedAt: number): (at: string | null | undefined) => boolean {
  const now = Date.now();
  const from = (Date.parse(res.headers.get('date') ?? '') || now) - (now - pressedAt) - 5_000;
  return (at) => Date.parse(at ?? '') >= from;
}

interface Sent {
  title_he: string | null; body_he: string | null; audience_type: string; audience_id: string | null;
  schedule_type: string; scheduled_at: string | null; next_run_at: string | null; status: string; created_at: string;
}
async function sentRows(pressedAt: number): Promise<Sent[]> {
  const { data, res } = await read<{ notifications: Sent[] }>('/api/notifications');
  const since = madeSince(res, pressedAt);
  return data.notifications.filter((n) => since(n.created_at));
}
/** Out, or on its hour. A row that is neither is being sent right now, or was cut in the middle. */
const isOut = (n: Sent) => n.status !== 'scheduled' || !!n.next_run_at;

/** A post of the club, by the line the Content hub shows. */
async function findPost(kind: PublishedPost['kind'], text: string, pressedAt: number): Found {
  const { data, res } = await read<{ recent: PublishedPost[]; recentUnread?: boolean }>('/api/admin/content');
  if (data.recentUnread) throw new Error('posts not read');
  const since = madeSince(res, pressedAt);
  const line = plainText(text).split('\n')[0].slice(0, 70);
  return data.recent.some((p) => p.kind === kind && p.text === line && since(p.at)) || undefined;
}

export interface MessageBody { text: string; audience: AudienceChoice; push: boolean; scheduleAt: string | null }
export async function findMessage(m: MessageBody, pressedAt: number): Found {
  const text = m.text.trim().slice(0, 2000); // as the server keeps it
  if (!m.push) return findPost('message', text, pressedAt);
  // The server knows a message that waits for its hour (lib/publish/waiting-already), and answers the second try as the first.
  if (m.scheduleAt) return undefined;
  const targets = audienceTargets(m.audience);
  let rows: Sent[];
  try { rows = await sentRows(pressedAt); } catch (err) {
    // Whoever only publishes messages may not read the list of what was sent. One audience is seen by its post.
    if (err instanceof NotRead && err.status === 403 && targets.length === 1 && m.audience.mode !== 'people') return findPost('message', postedText(text), pressedAt);
    throw err;
  }
  const { title, body } = splitMessage(text);
  const mine = targets.map((t) => rows.filter((n) => n.title_he === title && n.body_he === body && n.audience_type === t.audience_type && (n.audience_id ?? null) === t.audience_id));
  if (mine.every((list) => list.some(isOut))) return true;
  // To everybody or to several, the server knows who got it (lib/publish/earlier-try) and says so. To one it does not.
  if (targets.length === 1 && m.audience.mode !== 'all' && mine[0].length) throw new Error('being sent');
  return undefined;
}

export const findCheer = (b: { text: string }, pressedAt: number): Found => findPost('cheer', b.text.trim(), pressedAt);

export async function findSurvey(b: { question_he: string; options_he: string[] }, pressedAt: number): Found {
  const { data, res } = await read<{ surveys: Array<{ question: string; createdAt: string; options: Array<{ option: string }> }> }>('/api/admin/content/surveys');
  const since = madeSince(res, pressedAt);
  const words = JSON.stringify([b.question_he.trim(), b.options_he]);
  return data.surveys.some((s) => since(s.createdAt) && JSON.stringify([s.question.trim(), s.options.map((o) => o.option)]) === words) || undefined;
}

export async function findCircle(b: { title: string; text: string }, pressedAt: number): Found {
  const { data, res } = await read<{ items: Array<{ source: string; title: string; madeAt?: string }> }>('/api/admin/celebrations');
  const since = madeSince(res, pressedAt);
  const words = b.title + (b.text ? ` · ${b.text.slice(0, 1200)}` : '');
  return data.items.some((s) => s.source === 'club' && s.title === words && since(s.madeAt)) || undefined;
}

export interface BroadcastBody { title_he: string; body_he: string; audience_type: string; audience_id: string | null; schedule_type: string; scheduled_at: string | null }
/** A broadcast from the settings. */
export async function findBroadcast(b: BroadcastBody, pressedAt: number): Found {
  const hour = (at: string | null) => (at ? Date.parse(at) : 0);
  const mine = (await sentRows(pressedAt)).filter((n) => n.title_he === b.title_he && n.body_he === b.body_he && n.audience_type === b.audience_type
    && (n.audience_id ?? null) === b.audience_id && n.schedule_type === b.schedule_type && hour(n.scheduled_at) === hour(b.scheduled_at));
  if (mine.some(isOut)) return true;
  if (mine.length) throw new Error('being sent');
  return undefined;
}
