// @vitest-environment happy-dom
// The required setup has no watch step (Ofer 1.1.2027), so its members are asked about Garmin once they are inside.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ setup: {} as object }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/install/v2', () => ({ useOnboardingV2: () => true }));
vi.mock('@/lib/onboarding/use-onboarding', () => ({ useOnboarding: () => ({ data: { applicable: true, migrated: true, completed: false, allDone: false, tourSeen: false, tasks: [{ key: 'watch', done: false }] } }) }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: (k: string | null) => ({ data: k ? h.setup : undefined }), apiFetcher: async () => ({ athlete: { hasGarmin: false, hasStrava: true } }) }));
import { ConnectDataSourcePopup } from '@/components/ConnectDataSourcePopup';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let box: HTMLElement; let root: Root;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('athlete_id', 'a1'); box = document.body.appendChild(document.createElement('div')); root = createRoot(box); });
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); });
const show = (afterSetup: boolean) => act(async () => { root.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ConnectDataSourcePopup afterSetup={afterSetup} /></NextIntlClientProvider>); });

it('asks a member who came through the setup, tour or not', async () => { h.setup = { noWatch: false }; await show(true); expect(box.querySelector('[role=dialog]')).toBeTruthy(); });
it('does not ask whoever said they have no Garmin', async () => { h.setup = { noWatch: true }; await show(true); expect(box.querySelector('[role=dialog]')).toBeNull(); });
it('everybody else still waits for the first-run tour', async () => { h.setup = {}; await show(false); expect(box.querySelector('[role=dialog]')).toBeNull(); });
