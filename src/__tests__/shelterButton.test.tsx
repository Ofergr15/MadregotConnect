// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import snapshot from '@/lib/shelters/snapshot.json';

const h = vi.hoisted(() => ({ on: true as boolean | null, asked: [] as string[], allowed: 'prompt' }));
vi.mock('@/lib/features/use-feature', () => ({ useFeatureKnown: () => h.on }));
vi.mock('@/lib/api', () => ({ useApi: (k: string | null) => { if (!k) return {}; h.asked.push(k); return { data: { ...snapshot, source: 'city' } }; } }));
vi.mock('@/components/ui', () => ({ Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
import { ShelterButton } from '@/components/shelter/ShelterButton';

let ok: PositionCallback, no: PositionErrorCallback;
const watchPosition = vi.fn((a: PositionCallback, b: PositionErrorCallback) => { ok = a; no = b; return 1; });
const draw = async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ShelterButton /></NextIntlClientProvider>); await act(async () => {}); };
const stand = (latitude: number, longitude: number) => act(async () => ok({ coords: { latitude, longitude, accuracy: 10 } } as GeolocationPosition));

beforeEach(() => {
  h.on = true; h.asked = []; h.allowed = 'prompt'; watchPosition.mockClear(); localStorage.clear();
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { watchPosition, clearWatch: vi.fn() } });
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: h.allowed }) } });
});
afterEach(cleanup);

describe('the red shelter button', () => {
  it('switch off: nothing is drawn; switch not readable: as this device last knew it', async () => {
    h.on = false; await draw(); expect(screen.queryByTestId('shelter-button')).toBeNull(); cleanup();
    h.on = null; await draw(); expect(screen.queryByTestId('shelter-button')).toBeNull(); cleanup();
    h.on = true; await draw(); cleanup();
    h.on = null; await draw(); expect(screen.getByTestId('shelter-button')).toBeTruthy();
  });
  it('asks for the location only on a tap, then one tap navigates in Google Maps', async () => {
    await draw();
    expect(watchPosition).not.toHaveBeenCalled();
    expect(h.asked).toEqual([]);
    fireEvent.click(screen.getByTestId('shelter-button'));
    await stand(32.083, 34.768);
    const link = screen.getByTestId('shelter-first');
    expect(link.textContent).toContain('מקלט 421');
    expect(link.textContent).toMatch(/כ-170 מ׳ · מזרחה · נפתח בחירום/);
    expect(link.getAttribute('href')).toContain('google.com/maps/dir/?api=1&destination=32.08');
    // Where the person stands is in no request and in no store.
    expect(new Set(h.asked)).toEqual(new Set(['/api/shelters']));
    expect(JSON.stringify({ ...localStorage })).not.toContain('34.768');
  });
  it('allowed before: still looks only once it is opened', async () => {
    h.allowed = 'granted'; await draw();
    expect(watchPosition).not.toHaveBeenCalled();
  });
  it('too far to reach in time: what to do comes before the way', async () => {
    await draw(); fireEvent.click(screen.getByTestId('shelter-button')); await stand(32.101, 34.818);
    expect(screen.getByTestId('shelter-first').textContent).toContain('בשטח פתוח שוכבים ומגינים על הראש');
  });
  it('outside Tel Aviv, one street over the border too: a search, never a shelter of ours', async () => {
    await draw(); fireEvent.click(screen.getByTestId('shelter-button')); await stand(32.0925, 34.811);
    const href = screen.getByTestId('shelter-first').getAttribute('href')!;
    expect(href).toContain('google.com/maps/search/?api=1&query=');
    expect(href).not.toContain('32.09');
    // The minute and a half is Tel Aviv's.
    expect(screen.getByTestId('shelter-more').textContent).not.toContain('דקה וחצי');
  });
  it('no permission: says so, and the instructions are there', async () => {
    await draw(); fireEvent.click(screen.getByTestId('shelter-button'));
    await act(async () => no({ code: 1 } as GeolocationPositionError));
    expect(screen.getByText('אין גישה למיקום')).toBeTruthy();
    expect(screen.getByText('בזמן התרעה')).toBeTruthy();
  });
});
