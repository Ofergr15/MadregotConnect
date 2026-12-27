// @vitest-environment happy-dom
/** P-17, question 83: "import the program file" in the old planner loaded five fixed weeks of June 2026, whatever week was open.
 *  It reads the file of the week on the screen, as a draft. Synthetic data only. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { planWeekStartOf, shiftWeekStart } from '@/lib/utils';

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, mutate: async () => {} }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2') }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');

const week = shiftWeekStart(planWeekStartOf(), 2);
const t = he.planner;
let posts: Array<{ url: string; body: Record<string, unknown> }>, file: string | null, read: () => Response, plans: () => Response, puts: Array<Record<string, unknown>>;
beforeEach(() => {
  posts = []; puts = []; file = null;
  plans = () => Response.json({ plans: [] });
  read = () => Response.json({ workouts: [{ dayOfWeek: 0, name: 'read', steps: [] }] });
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') posts.push({ url, body: JSON.parse(init.body || '{}') });
    if (init?.method === 'PUT') { puts.push(JSON.parse(init.body || '{}')); return Response.json({ plan: theirs() }); }
    if (url === '/api/program-weeks') return Response.json(file ? [{ week_start_date: week, training_pdf_url: file }] : []);
    if (url === '/api/plans/sync-from-program' || url === '/api/parse-workout') return read();
    if (url === '/api/plans' && init?.method === 'POST') return Response.json({ plan: { id: 'p', week_start_date: week, status: 'draft', created_at: '2026-12-01T00:00:00Z', parsed_workouts: posts.at(-1)!.body.parsed_workouts } });
    return url.startsWith('/api/plans?') ? plans() : new Response('{}', { status: 404 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const theirs = () => ({ id: 'theirs', week_start_date: week, status: 'draft', created_at: '2026-12-02T00:00:00Z', parsed_workouts: { workouts: [{ dayOfWeek: 1, name: 'theirs', steps: [] }] } });
const open = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);

it('loads the week that is open, and saves it as a draft that never goes over a sent week', async () => {
  const ui = open();
  fireEvent.click(await ui.findByText(t.importFromProgram));
  await waitFor(() => expect(posts.map((p) => p.url)).toEqual(['/api/plans/sync-from-program', '/api/plans']));
  expect(posts[0].body).toEqual({ week_start_date: week });
  expect(posts[1].body).toMatchObject({ week_start_date: week, status: 'draft', ifWeekExists: 'refuseSent', quiet: true });
});

it("a colleague's draft that this page did not know of: asked before anything is read", async () => {
  const ui = open();
  const button = await ui.findByText(t.importFromProgram);
  plans = () => Response.json({ plans: [theirs()] });
  fireEvent.click(button);
  await ui.findByRole('button', { name: t.sync });
  expect([posts, puts]).toEqual([[], []]);
});

it('a draft that was saved while the file was read: asked, and a yes uses what was read', async () => {
  read = () => { plans = () => Response.json({ plans: [theirs()] }); return Response.json({ workouts: [{ dayOfWeek: 0, name: 'read', steps: [] }] }); };
  const ui = open();
  fireEvent.click(await ui.findByText(t.importFromProgram));
  const yes = await ui.findByRole('button', { name: t.sync });
  expect([posts.map((p) => p.url), puts]).toEqual([['/api/plans/sync-from-program'], []]);
  fireEvent.click(yes);
  await waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0]).toMatchObject({ plan_id: 'theirs', onlyWhileDraft: true });
  expect(JSON.stringify(puts[0].parsed_workouts)).toContain('"read"');
  expect(posts).toHaveLength(1); // not read twice, and no second plan
});

it('the week can not be checked: said, nothing is read or saved', async () => {
  const ui = open();
  const button = await ui.findByText(t.importFromProgram);
  plans = () => new Response('{}', { status: 500 });
  fireEvent.click(button);
  await ui.findByText(t.errors.importWeekNotRead);
  expect(posts).toEqual([]);
});

it('no file for that week: said in Hebrew, nothing is saved', async () => {
  read = () => Response.json({ error: 'No training program uploaded', code: 'no_program' }, { status: 404 });
  const ui = open();
  fireEvent.click(await ui.findByText(t.importFromProgram));
  await waitFor(() => expect(ui.container.textContent).toContain('עוד לא הועלה קובץ תוכנית'));
  expect(ui.container.textContent).not.toContain('No training program');
  expect(posts).toHaveLength(1);
});

it('a week whose file is known has one button for it, not two', async () => {
  file = 'week.pdf';
  const ui = open();
  await ui.findByText(t.syncFromProgram);
  expect(ui.queryByText(t.importFromProgram)).toBeNull();
});

const paste = async (ui: ReturnType<typeof open>) => {
  fireEvent.click(await ui.findByText(t.createPlan));
  fireEvent.change(ui.container.querySelector('textarea')!, { target: { value: 'the week' } });
  return ui.getByText(t.parsePlan);
};

it("a pasted week over a colleague's draft: asked before it is read, and only a yes saves it", async () => {
  const ui = open();
  const button = await paste(ui);
  plans = () => Response.json({ plans: [theirs()] });
  fireEvent.click(button);
  const yes = await ui.findByRole('button', { name: t.replaceDraftYes });
  expect(posts).toEqual([]);
  fireEvent.click(yes);
  await waitFor(() => expect(posts.map((p) => p.url)).toEqual(['/api/parse-workout', '/api/plans']));
});

it('a draft that was saved while the pasted week was read: asked, and a yes does not read it twice', async () => {
  read = () => { plans = () => Response.json({ plans: [theirs()] }); return Response.json({ workouts: [{ dayOfWeek: 0, name: 'read', steps: [] }] }); };
  const ui = open();
  fireEvent.click(await paste(ui));
  const yes = await ui.findByRole('button', { name: t.replaceDraftYes });
  expect(posts.map((p) => p.url)).toEqual(['/api/parse-workout']);
  fireEvent.click(yes);
  await waitFor(() => expect(posts.map((p) => p.url)).toEqual(['/api/parse-workout', '/api/plans']));
});

it('a check that failed after moving to another week says nothing there', async () => {
  const ui = open();
  const button = await ui.findByText(t.importFromProgram);
  let fail = () => {};
  const waits = new Promise<Response>((r) => { fail = () => r(new Response('{}', { status: 500 })); });
  let first = true;
  plans = () => { if (first) { first = false; return waits as unknown as Response; } return Response.json({ plans: [] }); };
  fireEvent.click(button);
  await waitFor(() => expect(first).toBe(false));
  fireEvent.click(ui.getByRole('button', { name: t.nextWeek }));
  fail();
  await ui.findByText(t.importFromProgram);
  expect(ui.queryByText(t.errors.importWeekNotRead)).toBeNull();
});
