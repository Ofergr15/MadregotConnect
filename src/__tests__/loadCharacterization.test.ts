import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyCharacterization } from '@/lib/academy/characterization';

// The read of a person's answers and their saves on the way (lib/academy/load-characterization). Synthetic data only.
vi.mock('@/lib/api', () => ({ AUTH_TIMEOUT_MS: 10_000, REQUEST_TIMEOUT_MS: 20_000, apiHeaders: async () => ({}) }));
import { forgetSaves, loadCharacterization, saveCharacterization, savePending } from '@/lib/academy/load-characterization';

const row = (race: string) => ({ ...emptyCharacterization('c1'), targetRace: race });
const good = (race: string) => new Response(JSON.stringify({ characterization: row(race) }));
let reads: Array<(r: Response) => void>, saves: Array<(r: Response) => void>;
const flush = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => {
  reads = []; saves = []; forgetSaves();
  vi.stubGlobal('fetch', (_url: string, init?: { method?: string }) => new Promise<Response>((r) => { (init?.method === 'PUT' ? saves : reads).push(r); }));
});
afterEach(() => { vi.unstubAllGlobals(); });

it('a save that began after the read began: waited for, and read again', async () => {
  const got = loadCharacterization('c1');
  await flush();
  void saveCharacterization('c1', row('new'));
  await flush();
  reads[0](good('old'));
  await flush();
  expect(reads).toHaveLength(1);
  saves[0](good('new'));
  await flush();
  reads[1](good('new'));
  expect((await got)?.targetRace).toBe('new');
});

it('two saves at once, the later one answered first: both are waited for', async () => {
  void saveCharacterization('c1', row('one'));
  void saveCharacterization('c1', row('two'));
  const got = loadCharacterization('c1');
  await flush();
  saves[1](good('two'));
  await flush();
  expect([reads.length, savePending('c1')]).toEqual([0, true]);
  saves[0](good('one'));
  await flush();
  expect(savePending('c1')).toBe(false);
  reads[0](good('two'));
  expect((await got)?.targetRace).toBe('two');
});
