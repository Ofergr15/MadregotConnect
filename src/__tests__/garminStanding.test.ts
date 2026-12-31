import { describe, expect, it } from 'vitest';
import { applySetupWrite, connectionOf, deriveSetup, garminStanding } from '@/lib/onboarding/native-setup';

/** The owner, 31.12.2026: a full connection is Garmin, unless the person said that they have none. */
describe('garminStanding', () => {
  it('Garmin, or the answer that there is none', () => {
    expect(garminStanding({ garminConnected: true, progress: null })).toBe('connected');
    expect(garminStanding({ garminConnected: false, progress: { garmin: 'none' } })).toBe('none');
    expect(garminStanding({ garminConnected: false, progress: null })).toBe('missing');
    expect(garminStanding({ garminConnected: false, progress: { strava: 'none', watch: 'skipped' } })).toBe('missing');
  });

  it('a real connection wins over the answer', () => {
    expect(garminStanding({ garminConnected: true, progress: { garmin: 'none' } })).toBe('connected');
  });

  it('the answer is stored beside the steps and keeps them', () => {
    const next = applySetupWrite({ photo: 'skipped' }, { step: 'garmin', value: 'none' });
    expect(next).toEqual({ photo: 'skipped', garmin: 'none' });
    expect(applySetupWrite(next, { step: 'strava', value: 'none' })).toEqual({ photo: 'skipped', garmin: 'none', strava: 'none' });
    for (const value of ['skipped', '', undefined, 1]) expect(applySetupWrite({}, { step: 'garmin', value })).toBeNull();
  });

  it('the checklist reads it back, and counts as before', () => {
    const base = { garminConnected: false, stravaConnected: false, avatarUrl: null };
    const said = deriveSetup({ ...base, progress: { garmin: 'none' } });
    expect(said.without).toEqual(['garmin']);
    expect(said.doneCount).toBe(0);
    expect(deriveSetup({ ...base, progress: null })).not.toHaveProperty('without');
  });
});

describe('connectionOf', () => {
  const all = { opened: true, garmin: 'connected', notifications: true, photo: true } as const;
  it('full with Garmin, or with the answer that there is none', () => {
    expect(connectionOf(all)).toEqual({ state: 'full', missing: [] });
    expect(connectionOf({ ...all, garmin: 'none' })?.state).toBe('full');
  });

  it('partial says what is left, in the order it is asked', () => {
    expect(connectionOf({ opened: false, garmin: 'missing', notifications: false, photo: false })).toEqual({ state: 'partial', missing: ['app', 'garmin', 'notifications', 'photo'] });
    expect(connectionOf({ ...all, photo: false })?.missing).toEqual(['photo']);
  });

  it('devices that were not read are not missing notifications', () => {
    expect(connectionOf({ ...all, notifications: null })).toBeNull();
  });
});
