// @vitest-environment happy-dom
// The candidate card's form, closed and opened again while its save is still on its way: never with the answers from before
// that save, which the next edit would write back. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { emptyCharacterization, type Characterization } from '@/lib/academy/characterization';

vi.mock('@/lib/api', () => ({ AUTH_TIMEOUT_MS: 10_000, REQUEST_TIMEOUT_MS: 20_000, apiHeaders: async () => ({}), useApi: () => ({ data: undefined }) }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  Sheet: ({ open, onOpenChange, title, children }: { open: boolean; onOpenChange: (o: boolean) => void; title?: React.ReactNode; children: React.ReactNode }) =>
    open ? <section><button type="button" onClick={() => onOpenChange(false)}>{'close '}{title}</button>{children}</section> : null,
}));
import { CandidateFunnel } from '@/components/academy/CandidateFunnel';
import { forgetSaves } from '@/lib/academy/load-characterization';

const NAME = 'Test Candidate';
const row = (race: string): Characterization => ({ ...emptyCharacterization('c1'), targetRace: race });
const good = (race: string) => new Response(JSON.stringify({ characterization: row(race) }));
let reads: Array<(r: Response) => void>, saves: Array<(r: Response) => void>;

const flush = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const race = () => document.querySelector<HTMLInputElement>(`input[placeholder="${he.characterizationForm.racePlaceholder}"]`);
const button = (has: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes(has)).at(-1);
const press = async (has: string) => { fireEvent.click(button(has)!); await flush(); };
const formRow = () => button(he.candidateFunnel.characterization)!;
const closeForm = () => press(`close ${he.characterizationForm.sheetTitle.replace('{name}', NAME)}`);
const type = async (value: string) => { fireEvent.change(race()!, { target: { value } }); await wait(1000); };

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2030-01-10T08:00:00Z') });
  reads = []; saves = []; forgetSaves();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
  vi.stubGlobal('fetch', (url: string, init?: { method?: string; signal?: AbortSignal }) => {
    if (url === '/api/academy/candidates') return Promise.resolve(new Response(JSON.stringify({ candidates: [{ id: 'c1', name: NAME, source: 'form', createdAt: '2030-01-09T08:00:00Z' }], events: [] })));
    if (!url.startsWith('/api/academy/characterization')) return Promise.resolve(new Response('{}', { status: 404 }));
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('no answer', 'TimeoutError')));
      (init?.method === 'PUT' ? saves : reads).push(resolve);
    });
  });
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><CandidateFunnel showRegistrations={false} /></NextIntlClientProvider>);
  await flush();
  await press(NAME);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('closed and opened again while a save is on its way', () => {
  const start = async () => { reads[0](good('Race One')); await flush(); await press(he.candidateFunnel.characterization); await type('Race Two'); expect(saves).toHaveLength(1); };
  const comesBack = async () => {
    expect(formRow().disabled).toBe(true);
    expect(reads).toHaveLength(1);
    saves[0](good('Race Two')); await flush();
    expect(formRow().disabled).toBe(true);
    reads.slice(1).forEach((answer) => answer(good('Race Two'))); await flush();
    await press(he.candidateFunnel.characterization);
    expect(race()!.value).toBe('Race Two');
  };
  it('the form alone', async () => { await start(); await closeForm(); await comesBack(); });
  it('the whole card', async () => { await start(); await closeForm(); await press(`close ${NAME}`); await press(NAME); await comesBack(); });
});

it('a read with no answer: "did not load", and no form', async () => {
  await wait(21_000);
  expect(formRow().textContent).toContain(he.candidateFunnel.charState.error);
  expect(formRow().disabled).toBe(true);
});
it('nothing on its way: closing the form reads nothing again', async () => {
  reads[0](good('Race One')); await flush();
  await press(he.candidateFunnel.characterization);
  await closeForm();
  expect(reads).toHaveLength(1);
  expect(formRow().disabled).toBe(false);
});

describe('a save nobody knows the end of', () => {
  const start = async () => { reads[0](good('Race One')); await flush(); await press(he.candidateFunnel.characterization); await type('Race Two'); expect(saves).toHaveLength(1); };
  const readsAgain = async () => {
    expect(race()!.value).toBe('Race Two');
    expect(document.body.textContent).toContain(he.characterizationForm.saveFailed);
    await closeForm();
    expect(reads).toHaveLength(2);
    expect(formRow().disabled).toBe(true);
    reads[1](good('Race Two')); await flush();
    await press(he.candidateFunnel.characterization);
    expect(race()!.value).toBe('Race Two');
    await closeForm();
    expect(reads).toHaveLength(2);
  };
  it('timed out: the text stays, and the form opened again is read again, once', async () => { await start(); await wait(21_000); await readsAgain(); });
  it('a 200 that was cut', async () => { await start(); saves[0](new Response('{"characterization":{"cand')); await flush(); await readsAgain(); });
  it('a 200 with no row in it', async () => { await start(); saves[0](new Response('{"characterization":null}')); await flush(); await readsAgain(); });
});
