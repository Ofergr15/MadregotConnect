// @vitest-environment happy-dom
// R126-01: the trainee's answers were not read, and the coach got an empty form. It saves itself, whole, so the first tap
// erased the goal, race, days, best time and injuries. Now only a good answer opens the form. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { emptyCharacterization, type Characterization } from '@/lib/academy/characterization';

const h = vi.hoisted(() => ({ candidateId: 'c1' as string | null, headers: (async () => ({})) as () => Promise<Record<string, string>> }));
vi.mock('@/lib/api', () => ({
  AUTH_TIMEOUT_MS: 10_000, REQUEST_TIMEOUT_MS: 20_000,
  useApi: () => ({
    data: { name: 'Test Runner', coachingType: null, bandId: null, bands: [], candidateId: h.candidateId, fromTrainee: { medicalHistory: null, medicalDetails: null }, missing: [] },
    mutate: async () => undefined,
  }),
  apiHeaders: () => h.headers(),
}));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: React.ReactNode }) =>
    open ? <div><button type="button" onClick={() => onOpenChange(false)}>close</button>{children}</div> : null,
}));
vi.mock('@/components/academy/ZoneRows', () => ({ ZoneRows: () => null }));
import { TraineeSetupBanner } from '@/components/academy/TraineeSetup';
import { forgetSaves } from '@/lib/academy/load-characterization';

const t = he.traineeSetup;
const row = (of: string, race: string): Characterization => ({ ...emptyCharacterization(of), targetRace: race, limitations: 'knee' });
const good = (characterization: Characterization | null) => new Response(JSON.stringify({ characterization }));
type Saved = Characterization;
let reads: Array<{ of: string; answer: (r: Response) => void; lose: () => void }>, saves: Array<{ body: Saved; answer: (r: Response) => void }>;

const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const race = () => document.querySelector<HTMLInputElement>(`input[placeholder="${he.characterizationForm.racePlaceholder}"]`);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;
const press = async (text: string) => { fireEvent.click(button(text)); await flush(); };
const text = () => document.body.textContent ?? '';
const screen = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><TraineeSetupBanner athleteId="a1" /></NextIntlClientProvider>;
const openSheet = async () => { fireEvent.click(document.querySelector('button')!); await flush(); };
const show = async () => { const ui = render(screen()); await openSheet(); return ui; };
const answer = async (i: number, r: Response) => { reads[i].answer(r); await flush(); };
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const type = async (value: string) => { fireEvent.change(race()!, { target: { value } }); await act(async () => { vi.advanceTimersByTime(1000); }); await flush(); };

beforeEach(() => {
  vi.useFakeTimers(); h.candidateId = 'c1'; h.headers = async () => ({}); reads = []; saves = []; forgetSaves();
  // The real one runs on a clock the test cannot move.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
  vi.stubGlobal('fetch', (url: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('no answer', 'TimeoutError')));
    if (init?.method === 'PUT') saves.push({ body: JSON.parse(init.body!) as Saved, answer: resolve });
    else reads.push({ of: new URL(url, 'http://x').searchParams.get('candidateId')!, answer: resolve, lose: () => reject(new TypeError('offline')) });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the answers were not read', () => {
  const BAD: Array<[string, () => Response | null]> = [
    ['the server failed', () => new Response('{"error":"x"}', { status: 500 })],
    ['refused', () => new Response('{"error":"x"}', { status: 403 })],
    ['no connection', () => null],
    ['a 200 that is not JSON', () => new Response('<html>')],
    ['a 200 with an empty body', () => new Response('')],
    ['a 200 of null', () => new Response('null')],
    ['a 200 without the answers', () => new Response('{}')],
    ['the table was not found', () => new Response('{"characterization":null,"tableMissing":true}')],
  ];
  it.each(BAD)('%s: it says so, there is no form, and nothing is saved', async (_n, bad) => {
    await show();
    const r = bad();
    if (r) reads[0].answer(r); else reads[0].lose();
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(t.answersNotLoaded);
    expect(text()).not.toContain(t.loading);
    expect(race()).toBeNull();
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(saves).toEqual([]);
  });
  it('"try again" reads again, and a good answer opens the form with the answers', async () => {
    await show();
    await answer(0, new Response('', { status: 500 }));
    await press(t.retry);
    expect(text()).toContain(t.loading);
    expect(text()).not.toContain(t.answersNotLoaded);
    await answer(1, good(row('c1', 'Race One')));
    expect(race()!.value).toBe('Race One');
    await type('Race Two');
    expect(saves[0].body).toMatchObject({ candidateId: 'c1', targetRace: 'Race Two', limitations: 'knee' });
  });
});

describe('the form', () => {
  it('nobody filled it yet: an empty form, and opening and closing it saves nothing', async () => {
    await show();
    await answer(0, good(null));
    expect(race()!.value).toBe('');
    await act(async () => { vi.advanceTimersByTime(5000); });
    await press('close');
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(saves).toEqual([]);
  });
  it("another person: the first one's answers are gone at once, and their late answer does not come in", async () => {
    const ui = await show();
    await answer(0, good(row('c1', 'Race One')));
    h.candidateId = 'c2';
    ui.rerender(screen());
    expect(race()).toBeNull();
    await flush();
    h.candidateId = 'c3';
    ui.rerender(screen());
    await flush();
    expect(reads.map((r) => r.of)).toEqual(['c1', 'c2', 'c3']);
    await answer(2, good(row('c3', 'Race Three')));
    await answer(1, good(row('c2', 'Race Late')));
    expect(race()!.value).toBe('Race Three');
  });
  it('another person after a failed read: read, not "did not load"', async () => {
    const ui = await show();
    await answer(0, new Response('', { status: 500 }));
    h.candidateId = 'c2';
    ui.rerender(screen());
    await flush();
    expect(text()).toContain(t.loading);
    await answer(1, good(null));
    expect(race()!.value).toBe('');
  });
  it('opened again: the old form is not shown while it is read', async () => {
    await show();
    await answer(0, good(row('c1', 'Race One')));
    await press('close');
    await openSheet();
    expect(race()).toBeNull();
    await answer(1, new Response('', { status: 500 }));
    expect(race()).toBeNull();
  });
  it('closed while a save is on its way: the next read waits for it', async () => {
    await show();
    await answer(0, good(row('c1', 'Race One')));
    await type('Race Two');
    await press('close');
    await openSheet();
    expect(reads).toHaveLength(1);
    saves[0].answer(good(row('c1', 'Race Two')));
    await flush();
    expect(reads).toHaveLength(2);
    expect(race()).toBeNull();
    await answer(1, good(row('c1', 'Race Two')));
    expect(race()!.value).toBe('Race Two');
  });
  it("a save of the first person that is answered late does not come into the second one's form", async () => {
    const ui = await show();
    await answer(0, good(row('c1', 'Race One')));
    await type('Race Two');
    h.candidateId = 'c2';
    ui.rerender(screen());
    await flush();
    saves[0].answer(good(row('c1', 'Race Two')));
    await flush();
    expect(race()).toBeNull();
    await answer(1, good(null));
    expect(race()!.value).toBe('');
  });
});

describe('no answer at all', () => {
  it('a read: "did not load" in the end, and "try again" works', async () => {
    await show();
    await wait(19_000);
    expect(text()).toContain(t.loading);
    await wait(2_000);
    expect(text()).toContain(t.answersNotLoaded);
    await press(t.retry);
    await answer(1, good(row('c1', 'Race One')));
    expect(race()!.value).toBe('Race One');
  });
  it('the sign-in is stuck: the same', async () => {
    h.headers = () => new Promise(() => {});
    await show();
    await wait(11_000);
    expect(reads).toEqual([]);
    expect(text()).toContain(t.answersNotLoaded);
  });
  it('a save: "not saved", what was typed stays, and it can be saved again', async () => {
    await show();
    await answer(0, good(row('c1', 'Race One')));
    await type('Race Two');
    await wait(21_000);
    expect(text()).toContain(he.characterizationForm.saveFailed);
    expect(race()!.value).toBe('Race Two');
    await type('Race Three');
    expect(saves).toHaveLength(2);
    saves[1].answer(good(row('c1', 'Race Three')));
    await flush();
    expect(text()).not.toContain(he.characterizationForm.saveFailed);
    expect(race()!.value).toBe('Race Three');
  });
  it('a stuck save, the sheet closed and opened again: read when the save gave up', async () => {
    await show();
    await answer(0, good(row('c1', 'Race One')));
    await type('Race Two');
    await press('close');
    await openSheet();
    await wait(21_000);
    expect(reads).toHaveLength(2);
    await answer(1, good(row('c1', 'Race One')));
    expect(race()!.value).toBe('Race One');
  });
  it("another trainee's read does not wait for it", async () => {
    const ui = await show();
    await answer(0, good(row('c1', 'Race One')));
    await type('Race Two');
    h.candidateId = 'c2';
    ui.rerender(screen());
    await flush();
    await answer(1, good(row('c2', 'Race Other')));
    expect(race()!.value).toBe('Race Other');
    expect(saves).toHaveLength(1);
  });
});

it('two edits on a slow line, closed and opened again: the form comes with the second one', async () => {
  await show();
  await answer(0, good(row('c1', 'Race One')));
  await type('Race Two');
  await type('Race Three');
  expect(saves).toHaveLength(1); // the second waits for the first
  await press('close');
  await openSheet();
  saves[0].answer(good(row('c1', 'Race Two')));
  await flush();
  expect(saves).toHaveLength(2);
  // A read that began just before the second save brings what was stored before it.
  if (reads.length > 1) await answer(1, good(row('c1', 'Race Two')));
  expect(race()).toBeNull();
  saves[1].answer(good(row('c1', 'Race Three')));
  await flush();
  await answer(reads.length - 1, good(row('c1', 'Race Three')));
  expect(race()!.value).toBe('Race Three');
});
