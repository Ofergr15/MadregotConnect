// @vitest-environment happy-dom
/** The intake form while somebody else saves the same answers: theirs is not written over, and what was typed here is not lost. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';
import { CharacterizationForm } from '@/components/academy/CharacterizationForm';
import { emptyCharacterization, type Characterization } from '@/lib/academy/characterization';
import { saveAnswer } from '@/lib/academy/characterization-rebase';

/** The server's rule, in small. */
let row: Characterization | null;
let clock = 0;
let sent: Characterization[];
let answer: (status: number, body: unknown) => Promise<{ status: number; body: unknown }>;
const save = (c: Characterization) => { row = { ...c, limitations: c.limitations?.trim() || null, updatedAt: `v${++clock}` }; return row; };
const elsewhere = (patch: Partial<Characterization>) => save({ ...(row ?? emptyCharacterization('A')), ...patch });
async function put(next: Characterization) {
  sent.push(next);
  if (next.updatedAt !== undefined && next.updatedAt !== (row?.updatedAt ?? null)) return answer(409, { characterization: row });
  return answer(200, { characterization: save(next) });
}

function Parent() {
  const [value, setValue] = useState(row);
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem">
      <CharacterizationForm candidateId="A" value={value} today="2026-12-01" onSave={async (next) => {
        const res = await put(next);
        const body = res.body as { characterization: Characterization | null };
        if (body.characterization) setValue(body.characterization);
        return saveAnswer(res.status, body);
      }} />
    </NextIntlClientProvider>
  );
}
const field = (name: string) => (name === 'limits' ? screen.getByLabelText('Injuries or limitations') : screen.getByPlaceholderText(name)) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const pause = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
const KM = '35', WATCH = 'Garmin';

beforeEach(() => {
  vi.useFakeTimers();
  sent = []; clock = 0;
  answer = async (status, body) => ({ status, body });
  row = null;
  elsewhere({ weeklyKm: 30, availableDays: [0, 2] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('its own saves one after the other are never refused, also when one waits for another', async () => {
  let release: () => void = () => {};
  answer = (status, body) => new Promise((resolve) => { release = () => resolve({ status, body }); });
  render(<Parent />);
  type(WATCH, 'Cor'); await pause();
  type(WATCH, 'Coros'); await pause();
  expect(sent).toHaveLength(1);
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
  expect(sent.map((s) => s.updatedAt)).toEqual(['v1', 'v2']);
  expect(row?.watch).toBe('Coros');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('the first save of a new person says there was nothing, and the next one carries its version', async () => {
  row = null;
  render(<Parent />);
  type(WATCH, 'Coros'); await pause();
  type(KM, '20'); await pause();
  expect(sent.map((s) => s.updatedAt)).toEqual([null, 'v2']);
});

it('other answers changed meanwhile: they stay, and this edit is put on top of them', async () => {
  render(<Parent />);
  elsewhere({ weeklyKm: 42, availableDays: [1, 3, 5], limitations: 'knee' });
  type(WATCH, 'Coros'); await pause();
  expect(row).toMatchObject({ weeklyKm: 42, availableDays: [1, 3, 5], limitations: 'knee', watch: 'Coros' });
  expect([field(KM).value, field('limits').value, field(WATCH).value]).toEqual(['42', 'knee', 'Coros']);
  expect(screen.getByRole('alert').textContent).toBe(en.characterizationForm.changedElsewhere);
  type(WATCH, 'Polar'); await pause();
  expect(sent).toHaveLength(3);
  expect(row?.watch).toBe('Polar');
});

it('the same answer changed by both: theirs stands and is shown, and what was typed here stays readable', async () => {
  render(<Parent />);
  elsewhere({ limitations: 'knee', weeklyKm: 42 });
  type('limits', 'old ankle injury'); await pause();
  expect(row).toMatchObject({ limitations: 'knee', weeklyKm: 42 });
  expect(sent).toHaveLength(1);
  expect([field('limits').value, field(KM).value]).toEqual(['knee', '42']);
  expect(screen.getByRole('alert').textContent).toContain('old ankle injury');
  type('limits', 'knee, old ankle injury'); await pause();
  expect(row?.limitations).toBe('knee, old ankle injury');
});

it('typed while the refused save was on its way: kept as well', async () => {
  let release: () => void = () => {};
  const now = answer;
  answer = (status, body) => new Promise((resolve) => { release = () => resolve({ status, body }); });
  render(<Parent />);
  elsewhere({ weeklyKm: 42 });
  type(WATCH, 'Coros'); await pause();
  type('limits', 'ankle');
  answer = now;
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
  await pause();
  expect(row).toMatchObject({ weeklyKm: 42, watch: 'Coros', limitations: 'ankle' });
  expect(field('limits').value).toBe('ankle');
});

it('its own save whose answer was lost is not somebody else', async () => {
  const now = answer;
  answer = async () => { throw new Error('offline'); };
  render(<Parent />);
  type('limits', 'ankle '); await pause();
  expect(row?.limitations).toBe('ankle');
  answer = now;
  type('limits', 'ankle and knee'); await pause();
  expect(row?.limitations).toBe('ankle and knee');
  expect(field('limits').value).toBe('ankle and knee');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('the merged save fails: the form says so and keeps everything on screen', async () => {
  render(<Parent />);
  elsewhere({ weeklyKm: 42 });
  answer = async (status, body) => { if (status !== 409) throw new Error('offline'); return { status, body }; };
  type(WATCH, 'Coros'); await pause();
  expect(screen.getByText(en.characterizationForm.saveFailed)).toBeTruthy();
  expect([field(KM).value, field(WATCH).value]).toEqual(['42', 'Coros']);
});
