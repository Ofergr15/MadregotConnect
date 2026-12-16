import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { registerServiceWorker } from '@/lib/pwa/sw-register';

/** Sentry MADREGOT-WEB-9: a refused SW registration must not become an unhandled rejection. */
describe('registerServiceWorker', () => {
  it('a refused registration resolves false and is logged, never thrown', async () => {
    const log = vi.fn();
    await expect(registerServiceWorker({ register: () => Promise.reject(new Error('Rejected')) }, log)).resolves.toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
  it('registers when allowed', async () => {
    const register = vi.fn(async () => ({}));
    await expect(registerServiceWorker({ register })).resolves.toBe(true);
    expect(register).toHaveBeenCalledTimes(1);
  });
  it('no serwist (no SW support / disabled) is a no-op', async () => {
    await expect(registerServiceWorker(undefined)).resolves.toBe(false);
  });
  it('layout turns off the provider auto-register and mounts the guarded one', () => {
    const layout = readFileSync('src/app/layout.tsx', 'utf8');
    expect(layout).toMatch(/register=\{false\}/);
    expect(layout).toMatch(/<ServiceWorkerRegister \/>/);
  });
});
