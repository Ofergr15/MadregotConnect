// @vitest-environment happy-dom
/**
 * T-16 (owner 14.12, N-6) — a live iPhone-frame preview beside the staff editors, behind
 * `editor_phone_preview` (default off). Pins: the frame shows the draft as the feed's own card
 * and follows the editor as staff type; the screen inside the frame is Hebrew RTL; the flag off
 * renders no frame (the editors exactly as before); the draft → post mapping for a scheduled
 * message / poll.
 */
import { cleanup, fireEvent, render as rtlRender, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { emptyDraft, previewPost } from '@/lib/scheduled-composer/view';
import { FEATURES } from '@/lib/features/flags';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown }>, phone: false }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({ mutate: async () => undefined, ...((k && h.byKey[k]) || {}) }),
  apiHeaders: async () => ({ 'Content-Type': 'application/json' }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ 'Content-Type': 'application/json' }) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => k === 'editor_phone_preview' && h.phone }));
vi.mock('@/components/content/use-hub', () => ({ useContentLevels: () => ({ levels: null }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/dashboard/content/publish', useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
// The feed's own card, stubbed to what it is handed: the test pins that the preview feeds the
// real FeedCard the editor's draft, not that FeedCard itself draws (its own tests do that).
vi.mock('@/components/FeedCard', () => ({
  FeedCard: ({ item }: { item: { body: string | null; payload?: { surveyDraft?: { options: string[] } } } }) => (
    <article data-testid="feed-card">
      <p>{item.body}</p>
      {item.payload?.surveyDraft?.options.map((o) => <span key={o}>{o}</span>)}
    </article>
  ),
}));

const { default: ScheduledPage } = await import('@/app/(app)/dashboard/staff/scheduled/page');
const { default: PublishPage } = await import('@/app/(app)/dashboard/content/publish/page');

afterEach(() => { cleanup(); h.byKey = {}; h.phone = false; });
const render = (el: React.ReactElement) =>
  rtlRender(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

describe('previewPost (scheduled composer draft → the post a member sees)', () => {
  const d = emptyDraft('2026-12-15');
  it('a message: the title, then the text, as the post body; the push carries both', () => {
    const p = previewPost({ ...d, titleHe: 'אימון מחר', bodyHe: 'נפגשים ב-06:00', push: true });
    expect(p.body).toBe('אימון מחר\nנפגשים ב-06:00');
    expect(p.payload).toEqual({ message: true });
    expect(p.push).toEqual({ title: 'אימון מחר', body: 'נפגשים ב-06:00' });
  });
  it('a poll: the question with its answers, blanks numbered; no push when push is off', () => {
    const p = previewPost({ ...d, kind: 'poll', titleHe: 'מגיעים?', pollOptionsHe: ['כן', ' '], push: false });
    expect(p.payload).toEqual({ surveyDraft: { options: ['כן', 'אפשרות 2'], closesAt: null, multi: false } });
    expect(p.push).toBeNull();
  });
  it('nothing written yet: a placeholder, never an empty card', () => {
    expect(previewPost({ ...d, titleHe: '  ' }).body).toBe('הכותרת');
  });
});

describe('the flag', () => {
  it('is registered and off by default', () => {
    expect(FEATURES.editor_phone_preview.defaultEnabled).toBe(false);
  });
});

describe('scheduled messages editor', () => {
  const open = () => {
    h.byKey['/api/admin/scheduled-composer'] = { data: { items: [] } };
    const r = render(<ScheduledPage />);
    fireEvent.click(r.getByRole('button', { name: 'חדש' }));
    return r;
  };

  it('flag on: the phone shows the draft and follows the editor as staff type', () => {
    h.phone = true;
    const r = open();
    const frame = r.getByTestId('phone-frame');
    fireEvent.change(r.getByLabelText('כותרת'), { target: { value: 'ריצת בוקר' } });
    expect(within(frame).getByTestId('feed-card').textContent).toContain('ריצת בוקר');
    fireEvent.change(r.getByLabelText('כותרת'), { target: { value: 'ריצת ערב' } });
    expect(within(frame).getByTestId('feed-card').textContent).toContain('ריצת ערב');
    expect(within(frame).getByTestId('feed-card').textContent).not.toContain('ריצת בוקר');
  });

  it('flag on: the screen in the frame is Hebrew, right to left', () => {
    h.phone = true;
    const screen = open().getByTestId('phone-screen');
    expect(screen.getAttribute('dir')).toBe('rtl');
    expect(screen.getAttribute('lang')).toBe('he');
  });

  it('flag off: no phone, no preview — the editor as before', () => {
    const r = open();
    expect(r.queryByTestId('phone-frame')).toBeNull();
    expect(r.queryByTestId('editor-phone-layout')).toBeNull();
    expect(r.queryByTestId('feed-card')).toBeNull();
  });
});

describe('publish › message', () => {
  it('flag on: the message typed appears in the phone, live', () => {
    h.phone = true;
    const r = render(<PublishPage />);
    const frame = r.getByTestId('phone-frame');
    const box = r.container.querySelector('textarea')!;
    fireEvent.change(box, { target: { value: 'שבת שלום לכולם' } });
    expect(within(frame).getByTestId('feed-card').textContent).toContain('שבת שלום לכולם');
    fireEvent.change(box, { target: { value: 'שבת שלום לכולם, נתראה בפארק' } });
    expect(within(frame).getByTestId('feed-card').textContent).toContain('נתראה בפארק');
    // The frame (lg up) and the unframed strip kept for narrow screens (lg:hidden): one card each.
    expect(r.getAllByTestId('feed-card')).toHaveLength(2);
    expect(r.getByTestId('editor-phone-layout').querySelector('aside')?.className).toMatch(/^hidden .*lg:block/);
  });

  it('flag off: no phone frame; the "איך זה ייראה" strip stays as before', () => {
    const r = render(<PublishPage />);
    expect(r.queryByTestId('phone-frame')).toBeNull();
    expect(r.getByLabelText('איך זה ייראה')).toBeTruthy();
    expect(r.getAllByTestId('feed-card')).toHaveLength(1);
  });
});
