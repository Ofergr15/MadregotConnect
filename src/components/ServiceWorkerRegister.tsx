'use client';
import { useEffect } from 'react';
import { registerServiceWorker, type Registrable } from '@/lib/pwa/sw-register';

/**
 * Renders inside <SerwistProvider register={false}>: the provider creates `window.serwist` during
 * its render, and this registers it with the rejection caught (lib/pwa/sw-register.ts).
 */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    const w = window as unknown as { serwist?: Registrable };
    void registerServiceWorker(w.serwist);
  }, []);
  return null;
}
