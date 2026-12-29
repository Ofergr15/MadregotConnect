// @vitest-environment happy-dom
/**
 * Web group chat photos (task 246): what gets signed and when, the browser-side checks, the
 * upload the picker sends, and that the in-page viewer offers no save/share (signed private links
 * are never opened in a tab or handed out).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { bubbleSrc, hasChatPhoto, msUntilRefresh, photoBatches, pickProblem, viewerItems, SIGN_BATCH } from '@/lib/group-chat/web-photos';

vi.mock('@/lib/api', () => ({ apiHeaders: vi.fn(async () => ({ Authorization: 'Bearer t' })) }));
import { ChatPhotoBubble, ChatPhotoPicker, ChatPhotoViewer, useChatPhotos } from '@/components/group-chat/ChatPhotos';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const photoAtt = { type: 'group_photo', photo_id: '00000000-0000-0000-0000-000000000001', paths: {} };
const line = (id: string, attachments: unknown[] = []) => ({ id, attachments });
const signed = (photoId: string) => ({ photoId, width: 10, height: 10, urls: { thumb: `https://s/${photoId}@thumb`, medium: `https://s/${photoId}@medium`, full: `https://s/${photoId}@full` } });

async function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
  return host;
}

describe('web chat photos — pure rules', () => {
  it('signs only photo messages not yet signed, in batches of 30', () => {
    expect(hasChatPhoto([photoAtt])).toBe(true);
    expect(hasChatPhoto([{ type: 'image', image_url: 'x' }])).toBe(false);
    const lines = Array.from({ length: 65 }, (_, i) => line(`m${i}`, i % 13 === 0 ? [] : [photoAtt]));
    const batches = photoBatches(lines, new Set(['m1']));
    expect(batches.map((b) => b.length)).toEqual([SIGN_BATCH, 65 - 5 - 1 - SIGN_BATCH]);
    expect(batches.flat()).not.toContain('m1');
    expect(batches.flat()).not.toContain('m0');
  });

  it('asks again 30 s before the links expire, never in the past', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    expect(msUntilRefresh('2026-11-28T10:05:00Z', now)).toBe(270_000);
    expect(msUntilRefresh('2026-11-28T10:00:10Z', now)).toBe(0);
    expect(msUntilRefresh('junk', now)).toBe(0);
  });

  it('checks type and size before uploading, with the route limits', () => {
    expect(pickProblem({ type: 'image/heic', size: 3e6 })).toBeNull();
    expect(pickProblem({ type: 'application/pdf', size: 10 })).toBe('type');
    expect(pickProblem({ type: 'image/jpeg', size: 13 * 1024 * 1024 })).toBe('size');
  });

  it('bubble prefers the middle size; the viewer gets every photo oldest first', () => {
    expect(bubbleSrc({ photoId: 'p', width: null, height: null, urls: { thumb: 't' } })).toBe('t');
    const items = viewerItems(['a', 'b'], new Map([['b', [signed('p2')]], ['a', [signed('p1')]]]));
    expect(items.map((i) => i.id)).toEqual(['p1', 'p2']);
    expect(items[0]).toMatchObject({ kind: 'photo', full: 'https://s/p1@full' });
  });
});

describe('web chat photos — components', () => {
  it('the picker posts one multipart photo message for this group, with a client id', async () => {
    const fetchMock = vi.fn(async (_u: string, _i?: RequestInit) => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const onProblem = vi.fn();
    const host = await mount(<ChatPhotoPicker groupId="g1" onProblem={onProblem} />);
    const input = host.querySelector<HTMLInputElement>('[data-testid="chat-photo-input"]')!;
    const file = new File([new Uint8Array(10)], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/group-chat/photos');
    const form = init!.body as FormData;
    expect(form.get('groupId')).toBe('g1');
    expect((form.get('file') as File).type).toBe('image/jpeg');
    expect(String(form.get('id'))).toMatch(/^web-/);
    expect(onProblem).toHaveBeenLastCalledWith(null);
  });

  it('a non-photo never leaves the browser', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const onProblem = vi.fn();
    const host = await mount(<ChatPhotoPicker groupId="g1" onProblem={onProblem} />);
    const input = host.querySelector<HTMLInputElement>('[data-testid="chat-photo-input"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onProblem).toHaveBeenCalledWith('type');
  });

  it('the viewer opens in the page with no save link and no share', async () => {
    await mount(<ChatPhotoViewer order={['m1']} byMessage={new Map([['m1', [signed('p1')]]])} startId="p1" title="g" onClose={() => undefined} />);
    expect(document.querySelector('a[download]')).toBeNull();
    expect(document.body.textContent).not.toContain(he.photosPage.share);
    expect(document.querySelector('img[src="https://s/p1@full"]')).not.toBeNull();
  });
});

describe('a picture that did not load', () => {
  const NOT_LOADED = he.groupChat.photoNotLoaded;
  const msg = line('m1', [photoAtt]) as never;
  /** The page's wiring: links asked for once, and again by the bubble. */
  function Thread() {
    const { byMessage, unsigned, sign } = useChatPhotos('g1');
    const asked = React.useRef(false);
    React.useEffect(() => { if (!asked.current) { asked.current = true; void sign([msg]); } }, [sign]);
    return <ChatPhotoBubble line={msg} photos={byMessage.get('m1')} failed={unsigned.has('m1')} onOpen={() => {}} onRetry={() => sign([msg], true)} />;
  }
  const answer = (photoId: string) => new Response(JSON.stringify({ photos: { m1: [signed(photoId)] }, expiresAt: '2099-01-01T00:00:00Z' }), { status: 200 });
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const retry = async (host: HTMLElement) => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === NOT_LOADED)!;
    await act(async () => { button.click(); await new Promise((r) => setTimeout(r, 0)); });
  };

  it('its link did not work: said, and a tap asks for a new link', async () => {
    const links = [answer('p1'), answer('p2')];
    const fetchMock = vi.fn(async () => links.shift()!);
    vi.stubGlobal('fetch', fetchMock);
    const host = await mount(<Thread />); await settle();
    expect(host.textContent).not.toContain(NOT_LOADED);
    await act(async () => { host.querySelector('img')!.dispatchEvent(new Event('error')); });
    expect(host.textContent).toContain(NOT_LOADED);
    await retry(host);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(host.querySelector('img')!.getAttribute('src')).toContain('p2');
    expect(host.textContent).not.toContain(NOT_LOADED);
  });

  it('the links did not come: said, and a tap asks again', async () => {
    const links = [new Response('{}', { status: 500 }), answer('p1')];
    vi.stubGlobal('fetch', vi.fn(async () => links.shift()!));
    const host = await mount(<Thread />); await settle();
    expect(host.textContent).toContain(NOT_LOADED);
    await retry(host);
    expect(host.querySelector('img')).not.toBeNull();
    expect(host.textContent).not.toContain(NOT_LOADED);
  });
});
