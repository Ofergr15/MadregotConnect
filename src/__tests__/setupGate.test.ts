import { describe, expect, it } from 'vitest';
import { missingDetails, remainingSteps, type SetupFacts } from '@/lib/setup/gate';

/** The required setup (2026-10-20): install, push, then only the missing details. */
const all: SetupFacts = { installed: true, phone: true, push: true, birthDate: '1990-03-14', heightCm: 178, sizes: ['M', 'M', 'S', '39-42', '43'] };

describe('what is left', () => {
  it('nothing, when everything is done', () => expect(remainingSteps(all)).toEqual([]));
  it('in order: install, push, details; the watch is connected inside the app', () => {
    expect(remainingSteps({ ...all, installed: false, push: false, heightCm: null })).toEqual(['install', 'push', 'details']);
  });
  it('a computer has nothing to install and no push to grant', () => {
    expect(remainingSteps({ ...all, phone: false, installed: false, push: false })).toEqual([]);
  });
  it('details: only what is missing; weight is never asked for', () => {
    expect(missingDetails({ birthDate: '1990-03-14', heightCm: null, sizes: ['M', null, 'S', 'M', '43'] })).toEqual({ birthDate: false, height: true, sizes: true });
    expect(remainingSteps({ ...all, sizes: ['M', 'M', 'S', '39-42', null] })).toEqual(['details']);
  });
});
