import { apiHeaders, REQUEST_TIMEOUT_MS } from '@/lib/api';
import type { Crumb, Item } from '@/lib/file-library/store';
import { cleanName, extOf, MAX_BYTES } from '@/lib/file-library/types';

/** What the file library's page asks the server for, and how a file is sent. */

export const FILES = '/api/admin/files';
export type { Crumb, Item };
export interface Listing { items: Item[]; path?: Crumb[]; more?: boolean }
export interface FolderList { folders: Array<{ id: string; path: Crumb[] }> }

/** What the page has words for (`problem_<code>` in the messages). */
export const PROBLEMS = ['bad_name', 'bad_type', 'too_big', 'empty_file', 'bad_content', 'folder_gone', 'changed', 'pinned', 'into_itself', 'not_found', 'not_uploaded', 'not_set_up', 'view_as_read_only', 'failed', 'unsure'] as const;
export type Problem = (typeof PROBLEMS)[number];

/** `status` 0 = no answer came back. */
export class CallError extends Error {
  /** `body`: the rest of the answer, for a refusal that brings something with it. */
  constructor(readonly status: number, readonly code: string | null, readonly body: unknown = null) { super(code ?? `status ${status}`); }
}
export function problemOf(err: unknown): Problem {
  const e = err instanceof CallError ? err : new CallError(0, null);
  if (e.code && (PROBLEMS as readonly string[]).includes(e.code)) return e.code as Problem;
  return e.status === 0 ? 'unsure' : e.status === 404 ? 'not_found' : 'failed';
}

export async function call<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, headers: await apiHeaders(body !== undefined), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2), cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch { throw new CallError(0, null); }
  const answer = (await res.json().catch(() => null)) as (T & { code?: string }) | null;
  if (!res.ok || !answer) throw new CallError(res.ok ? 0 : res.status, answer?.code ?? null, answer);
  return answer;
}

/** Said before anything is sent. The server asks the same again, and looks at the content. */
export function refusedHere(file: { name: string; size: number }): Problem | null {
  const name = cleanName(file.name);
  return !name ? 'bad_name' : !extOf(name) ? 'bad_type' : file.size < 1 ? 'empty_file' : file.size > MAX_BYTES ? 'too_big' : null;
}

/** Straight to storage, with the type the server named: it is what the file is served as later. */
export function put(url: string, contentType: string, file: File, onPart: (part: number) => void): Promise<void> {
  return new Promise((done, fail) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('Content-Type', contentType);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPart(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? done() : fail(new CallError(x.status, x.status === 413 ? 'too_big' : null)));
    x.onerror = x.onabort = () => fail(new CallError(0, 'failed'));
    x.send(file);
  });
}

/** `sent`: the file is in storage already and only its check is missing, so a second try doesn't send it again. */
export async function sendFile(file: File, parentId: string | null, sent: string | null, on: { part: (p: number) => void; sent: (id: string) => void }): Promise<void> {
  let id = sent;
  if (!id) {
    const to = await call<{ id: string; url: string; contentType: string }>(`${FILES}/upload`, 'POST', { name: file.name, size: file.size, parentId });
    await put(to.url, to.contentType, file, on.part);
    id = to.id;
    on.sent(id);
  }
  await call(`${FILES}/${id}/confirm`, 'POST', {});
}
