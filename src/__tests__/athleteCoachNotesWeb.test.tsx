// @vitest-environment happy-dom
/**
 * Design 12 (19.12, E1): the athlete's own read-only coach notes on the web, behind
 * `coach_notes_athlete_web` (default off). Pins: the athlete sees their own notes, newest first,
 * with nothing to edit; a teammate's id (403) or any answer that is not the athlete's own
 * read-only view renders nothing; flag off = no entry row on the profile and no list on the page.
 * Who may read a note is the server's (coachNotesPrivacy.test.ts); this only pins the UI.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanup, render as rtlRender, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FEATURES } from '@/lib/features/flags';

const h = vi.hoisted(() => ({
  byKey: {} as Record<string, { data?: unknown; error?: unknown; isLoading?: boolean }>,
  asked: [] as string[],
  flag: false as boolean | null,
}));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => {
    if (k) h.asked.push(k);
    return { mutate: async () => undefined, isLoading: false, ...((k && h.byKey[k]) || {}) };
  },
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/features/use-feature', () => ({
  useFeature: (k: string) => k === 'coach_notes_athlete_web' && h.flag === true,
  useFeatureState: (k: string) => (k === 'coach_notes_athlete_web' ? h.flag : false),
}));
vi.mock('@/components/FeedAvatar', () => ({ FeedAvatar: ({ name }: { name: string }) => <i data-testid="avatar">{name}</i> }));
vi.mock('@/components/ui', () => ({ BackNav: ({ label }: { label: string }) => <nav>{label}</nav> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const { AthleteCoachNotes, ownNotes } = await import('@/components/profile/AthleteCoachNotes');
const { default: CoachNotesPage } = await import('@/app/(app)/dashboard/profile/coach-notes/page');

const ME = 'ath-me';
const MATE = 'ath-teammate';
const url = (id: string) => `/api/coach/athlete/${id}/notes`;
const note = (id: string, createdAt: string, body: string, extra: Record<string, unknown> = {}) => ({
  id, athleteId: ME, body, createdAt, editedAt: null, authorId: 'coach-1', authorName: 'דני כהן', canEdit: false, ...extra,
});
const NOW = new Date('2026-12-19T19:00:00');

afterEach(() => { cleanup(); h.byKey = {}; h.asked = []; h.flag = false; localStorage.clear(); });
const render = (el: React.ReactElement) =>
  rtlRender(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

describe('the athlete sees their own coach notes', () => {
  it('lists every note about them, newest first, read-only', () => {
    h.byKey[url(ME)] = {
      data: {
        readOnly: true,
        notes: [
          note('n-old', '2026-11-28T09:15:00', 'להקפיד על שחרור'),
          note('n-new', '2026-12-19T08:40:00', 'ריצה לים יפה', { authorName: 'סהר לוי', authorId: 'coach-2' }),
          note('n-mid', '2026-12-17T21:10:00', 'איך הברך?', { editedAt: '2026-12-18T07:05:00' }),
        ],
      },
    };
    render(<AthleteCoachNotes athleteId={ME} now={NOW} />);
    const rows = screen.getAllByTestId('coach-note');
    expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual(['ריצה לים יפה', 'איך הברך?', 'להקפיד על שחרור']);
    expect(rows[0].textContent).toContain('סהר לוי');
    expect(rows[0].textContent).toContain('היום 08:40');
    expect(rows[1].textContent).toContain('נערך אתמול 07:05');
    expect(screen.getByText('דצמבר')).toBeTruthy();
    expect(screen.getByText('נובמבר')).toBeTruthy();
    // Read-only: nothing to press but nothing at all on the list.
    expect(screen.getByTestId('coach-notes').querySelectorAll('button, textarea, input, [contenteditable]').length).toBe(0);
    expect(h.asked).toEqual([url(ME)]);
  });

  it('no notes yet → the empty state, not an error', () => {
    h.byKey[url(ME)] = { data: { readOnly: true, notes: [] } };
    render(<AthleteCoachNotes athleteId={ME} now={NOW} />);
    expect(screen.getByTestId('coach-notes-empty').textContent).toContain(he.athleteCoachNotes.emptyTitle);
  });

  it('a failed load (500) → the error block with a retry', () => {
    h.byKey[url(ME)] = { error: Object.assign(new Error('Request failed: 500'), { status: 500 }) };
    render(<AthleteCoachNotes athleteId={ME} now={NOW} />);
    expect(screen.getByTestId('coach-notes-error').textContent).toContain(he.athleteCoachNotes.retry);
  });
});

describe('nothing renders for anyone else', () => {
  it("a teammate's id (the server answers 403) → nothing, not even an error", () => {
    h.byKey[url(MATE)] = { error: Object.assign(new Error('Request failed: 403'), { status: 403 }) };
    const { container } = render(<AthleteCoachNotes athleteId={MATE} now={NOW} />);
    expect(container.textContent).toBe('');
  });

  it('an answer that is not the athlete reading about themselves (readOnly not true) → nothing', () => {
    h.byKey[url(MATE)] = { data: { readOnly: false, notes: [{ ...note('n1', '2026-12-19T08:00:00', 'staff only'), athleteId: MATE, canEdit: true }] } };
    const { container } = render(<AthleteCoachNotes athleteId={MATE} now={NOW} />);
    expect(container.textContent).toBe('');
    expect(ownNotes({ readOnly: true, notes: [note('x', '2026-12-01T00:00:00', 'b')] }, MATE)).toEqual([]);
  });

  it('the page only ever asks for the signed-in athlete’s own id', () => {
    h.flag = true;
    localStorage.setItem('athlete_id', ME);
    h.byKey[url(ME)] = { data: { readOnly: true, notes: [note('n1', '2026-12-19T08:00:00', 'שלי')] } };
    render(<CoachNotesPage />);
    expect(h.asked.every((k) => k === url(ME))).toBe(true);
    expect(screen.getByText('שלי')).toBeTruthy();
  });
});

describe('flag coach_notes_athlete_web', () => {
  it('defaults off', () => {
    expect(FEATURES.coach_notes_athlete_web.defaultEnabled).toBe(false);
  });

  it('off → the page draws only its back bar and asks for nothing', () => {
    h.flag = false;
    localStorage.setItem('athlete_id', ME);
    render(<CoachNotesPage />);
    expect(screen.queryByText(he.athleteCoachNotes.title)).toBeNull();
    expect(h.asked).toEqual([]);
  });

  it('off → no entry row on the profile (the row is guarded by the flag)', () => {
    const src = readFileSync(join(__dirname, '../app/(app)/dashboard/profile/page.tsx'), 'utf8');
    expect(src).toContain("const coachNotesWeb = useFeature('coach_notes_athlete_web');");
    const row = src.indexOf('href="/dashboard/profile/coach-notes"');
    expect(row).toBeGreaterThan(0);
    // The only link to the page sits inside `{coachNotesWeb && (` … `)}`.
    const guard = src.lastIndexOf('{coachNotesWeb && (', row);
    expect(guard).toBeGreaterThan(0);
    // Nothing between the guard and the link but the row's own opening tag (no closing `)}` line).
    expect(src.slice(guard, row)).toMatch(/^\{coachNotesWeb && \(\s*<InsetRow [^>]*$/);
    expect(src.split('/dashboard/profile/coach-notes').length - 1).toBe(1);
  });

  it('he and en strings are at parity', () => {
    expect(Object.keys(en.athleteCoachNotes).sort()).toEqual(Object.keys(he.athleteCoachNotes).sort());
  });
});
