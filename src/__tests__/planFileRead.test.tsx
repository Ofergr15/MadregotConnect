// @vitest-environment happy-dom
/** A week's plan read from a file, in the old planner and in the week table: every way it fails has a sentence, and the page stays.
 *  Made-up files only. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const sent = vi.hoisted(() => [] as Array<{ text: string; ctx: { tags: Record<string, string>; extra?: Record<string, unknown> } }>);
vi.mock('@sentry/nextjs', () => ({ captureMessage: (text: string, ctx: never) => { sent.push({ text, ctx }); }, captureException: vi.fn() }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, mutate: async () => {} }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2') }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');
const { WeekSource } = await import('@/components/web-admin/WeekSource');
const { PLAN_FILE_MAX_BYTES, planFileProblem, planFileType, readPlan } = await import('@/lib/plans/plan-file');

const words = he.planner.file;
const pdf = (size = 200, name = 'made-up-plan.pdf', type = 'application/pdf') => new File([`%PDF-1.7\n${'0'.repeat(size)}`], name, { type });
const html = (status: number) => new Response('<html><body>Request Entity Too Large</body></html>', { status, headers: { 'Content-Type': 'text/html' } });
const good = { workouts: [{ dayOfWeek: 0, name: 'read', steps: [] }] };

let read: () => Response | Promise<Response>;
let posts: string[];
beforeEach(() => {
  sent.length = 0; posts = [];
  read = () => Response.json(good);
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') posts.push(url);
    if (url === '/api/parse-workout' || url === '/api/plans/sync-from-program') return read();
    if (url.startsWith('/api/plans?')) return Response.json({ plans: [] });
    return new Response('{}', { status: 404 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const FAILS: Array<[string, () => Response | Promise<Response>, keyof typeof words]> = [
  ['a 413 page of the platform', () => html(413), 'tooLarge'],
  ['a 504 page of the platform', () => html(504), 'slow'],
  ['a 502 page of the platform', () => html(502), 'failed'],
  ['a page with status 200', () => html(200), 'broken'],
  ['an empty 200', () => new Response('', { status: 200 }), 'broken'],
  ['a bare string', () => Response.json('ok'), 'broken'],
  ['null', () => Response.json(null), 'broken'],
  ['a day that is null', () => Response.json({ workouts: [null] }), 'broken'],
  ['a step that is a string', () => Response.json({ workouts: [{ dayOfWeek: 1, name: 'a', steps: ['10 km'] }] }), 'broken'],
  ['no workouts', () => Response.json({ workouts: [] }), 'empty'],
  ['a locked PDF', () => Response.json({ error: 'x', code: 'unsupported_file', why: 'locked' }, { status: 415 }), 'locked'],
  ['the connection lost', () => Promise.reject(new TypeError('Load failed')), 'offline'],
];

describe('the old planner', () => {
  const open = async () => {
    const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    fireEvent.click(await ui.findByText(he.planner.createPlan));
    return ui;
  };
  const choose = (ui: Awaited<ReturnType<typeof open>>, file: File) => fireEvent.change(ui.container.querySelector('#file-upload-input')!, { target: { files: [file] } });

  it.each(FAILS)('%s: a sentence, and the file and the text stay', async (_name, answer, why) => {
    read = answer;
    const ui = await open();
    fireEvent.change(ui.container.querySelector('textarea')!, { target: { value: 'typed by hand' } });
    choose(ui, pdf());
    fireEvent.click(ui.getByText(he.planner.parsePlan));
    expect(await ui.findByText(words[why])).toBeTruthy();
    expect(ui.container.querySelector('textarea')!.value).toBe('typed by hand');
    expect(ui.getByText('made-up-plan.pdf')).toBeTruthy();
    expect(posts).toEqual(['/api/parse-workout']);
    expect(sent.map((s) => s.ctx.tags.why)).toEqual([why]);
    expect(JSON.stringify(sent)).not.toMatch(/made-up|typed by hand|Load failed/);
  });

  it('a PDF over the limit: said when it is chosen, nothing is sent', async () => {
    const ui = await open();
    choose(ui, pdf(PLAN_FILE_MAX_BYTES));
    expect(await ui.findByText(words.tooLarge)).toBeTruthy();
    expect([posts, ui.queryByText('made-up-plan.pdf')]).toEqual([[], null]);
    expect(sent[0].ctx).toMatchObject({ tags: { screen: 'planner', why: 'tooLarge', status: 'none' }, extra: { fileType: 'application/pdf' } });
    choose(ui, pdf());
    await ui.findByText('made-up-plan.pdf');
    expect(ui.queryByText(words.tooLarge)).toBeNull();
  });

  it('a file the device cannot open ends in a sentence, not in an endless wait', async () => {
    vi.stubGlobal('FileReader', class { onerror?: () => void; readAsDataURL() { queueMicrotask(() => this.onerror?.()); } });
    const ui = await open();
    choose(ui, pdf());
    fireEvent.click(ui.getByText(he.planner.parsePlan));
    expect(await ui.findByText(words.notOpened)).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it('read well but not stored: it is the draft that failed, not the reading', async () => {
    const ui = await open();
    const before = fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { if (url === '/api/plans') throw new TypeError('Load failed'); return before(url, init); });
    choose(ui, pdf());
    fireEvent.click(ui.getByText(he.planner.parsePlan));
    expect(await ui.findByText(he.planner.errors.failedToSaveDraft)).toBeTruthy();
  });
});

describe('the week table', () => {
  const open = () => {
    const onFail = vi.fn(), onRead = vi.fn();
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
      <WeekSource week="2026-12-20" disabled={false} ask={async () => []} onReading={() => {}} onRead={onRead} onFail={onFail} />
    </NextIntlClientProvider>);
    const choose = (file: File) => fireEvent.change(screen.getByLabelText(he.webAdmin.week.source.file, { selector: 'input' }), { target: { files: [file] } });
    return { onFail, onRead, choose };
  };

  it.each(FAILS)('%s: a sentence, and the table is not touched', async (_name, answer, why) => {
    read = answer;
    const { onFail, onRead, choose } = open();
    choose(pdf());
    await waitFor(() => expect(onFail.mock.calls).toEqual([[words[why]]]));
    expect(onRead).not.toHaveBeenCalled();
    expect(sent.map((s) => [s.ctx.tags.screen, s.ctx.tags.why])).toEqual([['week-table', why]]);
  });

  it('a PDF over the limit is not sent; one with no type is known by its name', async () => {
    const { onFail, onRead, choose } = open();
    choose(pdf(PLAN_FILE_MAX_BYTES));
    expect(onFail.mock.calls).toEqual([[words.tooLarge]]);
    expect(posts).toEqual([]);
    choose(pdf(10, 'week.PDF', ''));
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
  });
});

describe('the shared rules', () => {
  it('which files may be sent', () => {
    expect([pdf(), pdf(1, 'a.heic', 'image/heic'), pdf(1, 'a.HEIC', ''), pdf(1, 'a.docx', 'application/msword'), new File([], 'a.pdf', { type: 'application/pdf' })].map(planFileProblem))
      .toEqual([null, 'heic', 'heic', 'badType', 'notOpened']);
  });
  it('a general or odd label does not refuse a good file: its name says what it is', () => {
    const files = [new File(['%PDF-1.7'], 'week.pdf', { type: 'application/octet-stream' }), new File(['x'], 'week.jpg', { type: 'image/jpg' })];
    expect(files.map((f) => [planFileType(f), planFileProblem(f)])).toEqual([['application/pdf', null], ['image/jpeg', null]]);
    expect(planFileProblem(new File(['x'], 'week.bin', { type: 'application/octet-stream' }))).toBe('badType');
  });
  it('the largest file that is sent fits the body the platform takes', () => {
    const body = JSON.stringify({ image: '', imageMediaType: 'application/pdf' }).length + Math.ceil(PLAN_FILE_MAX_BYTES / 3) * 4;
    expect(body).toBeLessThanOrEqual(4.5 * 1024 * 1024);
    expect(body).toBeGreaterThan(4.5 * 1024 * 1024 - 2048);
  });
  it('small gaps in an answer are filled, a broken set is not', () => {
    expect(readPlan({ workouts: [{ dayOfWeek: '2', name: null, steps: [{ type: 'active', repeatSteps: null }] }] }))
      .toEqual({ workouts: [{ dayOfWeek: 2, name: '', steps: [{ type: 'active' }] }] });
    for (const bad of [{ dayOfWeek: 7, steps: [] }, { dayOfWeek: null, steps: [] }, { dayOfWeek: 1, steps: 'x' }, { dayOfWeek: 1, steps: [{ repeatSteps: [null] }] }]) expect(readPlan({ workouts: [bad] })).toBeNull();
  });
});
