import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S5 (flag `youth_no_weather_point`, default off): a U21 youth's run start point is never sent to Open-Meteo.
 * Flag off → exactly as before. Flag on → withheld for a youth's run (for every viewer) and on a failed youth read.
 */
const h = vi.hoisted(() => ({ flag: true, youth: { ids: new Set<string>(), failed: false } }));
vi.mock('@/lib/youth/flag-guard', () => ({ youthGuardOn: async () => h.flag }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));

beforeEach(() => {
  h.flag = true;
  h.youth = { ids: new Set(['youth-1']), failed: false };
});

describe('youthWeatherPointWithheld', () => {
  it("flag on: a youth's run is withheld, an adult's is not", async () => {
    const { youthWeatherPointWithheld } = await import('@/lib/youth/no-weather-point');
    expect(await youthWeatherPointWithheld({} as never, 'youth-1')).toBe(true);
    expect(await youthWeatherPointWithheld({} as never, 'adult-1')).toBe(false);
  });

  it('flag on + failed youth read: withheld for everyone (fails closed)', async () => {
    h.youth = { ids: new Set(), failed: true };
    const { youthWeatherPointWithheld } = await import('@/lib/youth/no-weather-point');
    expect(await youthWeatherPointWithheld({} as never, 'adult-1')).toBe(true);
  });

  it('flag off (the default): nothing withheld, as before', async () => {
    h.flag = false;
    const { youthWeatherPointWithheld } = await import('@/lib/youth/no-weather-point');
    expect(await youthWeatherPointWithheld({} as never, 'youth-1')).toBe(false);
  });

  it('the analysis route asks it before the Open-Meteo call', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/activities/analysis/route.ts'), 'utf8');
    expect(src).toMatch(/const noWeatherPoint = await youthWeatherPointWithheld\(supabase, row\.athlete_id\);/);
    expect(src).toMatch(/const condRead = !noWeatherPoint && row\.start_lat && row\.start_lng \? weather\(/);
  });
});
