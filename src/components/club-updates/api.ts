import { REQUEST_TIMEOUT_MS, apiHeaders } from '@/lib/api';
import type { ClubUpdate } from '@/lib/club-updates/server';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';

export interface StreamResponse {
  enabled: boolean;
  canWrite?: boolean;
  admin?: boolean;
  me?: string | null;
  missing?: boolean;
  updates: ClubUpdate[];
  /** Item 142, whoever may write only: a breaking update waits for an approval. Absent = the switch is off. */
  messageApproval?: MessageApproval;
}

const request = async (url: string, method: string, body?: unknown) =>
  fetch(url, { method, headers: await apiHeaders(true), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await request(url, method, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || 'Failed');
  return data as T;
}

export const publishUpdate = (b: { body: string; imageUrl: string | null; breaking: boolean; pinned: boolean }) =>
  request('/api/club-updates', 'POST', b);
/** Is it in the stream? Mine, with these words, and not one that was there before. Throws when the stream was not read. */
export async function findUpdate(b: { body: string; breaking: boolean }, me: string | null | undefined, known: ReadonlySet<string>): Promise<ClubUpdate | undefined> {
  const res = await fetch('/api/club-updates', { headers: await apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(String(res.status));
  const { updates } = (await res.json()) as StreamResponse;
  return updates.find((u) => !known.has(u.id) && u.author.id === me && u.body === b.body && u.breaking === b.breaking);
}
export const editUpdate = (id: string, b: Partial<{ body: string; imageUrl: string | null; breaking: boolean; pinned: boolean; restore: boolean }>) =>
  send<{ update: ClubUpdate }>(`/api/club-updates/${id}`, 'PATCH', b);
export const deleteUpdate = (id: string) => send<{ ok: true; pushStopped: boolean }>(`/api/club-updates/${id}`, 'DELETE');
/** One update as the stream has it now. Throws when the stream was not read; undefined = not in it. */
export async function readUpdate(id: string): Promise<ClubUpdate | undefined> {
  const res = await fetch('/api/club-updates', { headers: await apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as StreamResponse).updates.find((u) => u.id === id);
}
export const reactTo = (id: string, emoji: string) => send<{ update: ClubUpdate }>(`/api/club-updates/${id}/react`, 'POST', { emoji });
