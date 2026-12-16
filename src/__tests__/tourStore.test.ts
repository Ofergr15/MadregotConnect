import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_TOUR } from '@/lib/tour/coach-tour';

// The app-wide tour store (lib/tour/store.ts): one tour at a time, kept outside React so a
// route change does not lose the step. The practice guard must be on exactly while the coach is
// inside the steps or the closing sheet — otherwise a real write could leave during practice, or
// a real write could be swallowed after the tour ended.

const practice = vi.hoisted(() => ({ startPractice: vi.fn(), stopPractice: vi.fn() }));
vi.mock('@/lib/tour/practice', () => practice);

async function freshStore() {
  vi.resetModules();
  return import('@/lib/tour/store');
}

beforeEach(() => {
  practice.startPractice.mockClear();
  practice.stopPractice.mockClear();
});

describe('tour store', () => {
  it('starts idle', async () => {
    const s = await freshStore();
    expect(s.getTour().phase).toBe('idle');
    expect(s.getTour().tour).toBeNull();
  });

  it('offering a tour opens the sheet without turning practice on', async () => {
    const s = await freshStore();
    s.dispatchTour({ type: 'OFFER', tour: 'coach' });
    expect(s.getTour()).toMatchObject({ tour: 'coach', phase: 'opening', index: 0 });
    expect(practice.startPractice).not.toHaveBeenCalled();
    expect(practice.stopPractice).toHaveBeenCalled();
  });

  it('practice is on from the first step until the tour is skipped', async () => {
    const s = await freshStore();
    s.dispatchTour({ type: 'OFFER', tour: 'coach' });
    s.dispatchTour({ type: 'BEGIN' });
    expect(s.getTour().phase).toBe('step');
    expect(practice.startPractice).toHaveBeenCalledTimes(1);
    s.dispatchTour({ type: 'SKIP' });
    expect(s.getTour()).toMatchObject({ phase: 'done', ended: 'skipped' });
    expect(practice.stopPractice).toHaveBeenCalled();
    expect(practice.startPractice).toHaveBeenCalledTimes(1);
  });

  it('keeps practice on through the closing sheet and drops it on finish', async () => {
    const s = await freshStore();
    s.dispatchTour({ type: 'START', tour: 'coach' });
    // Walk every "see" step with NEXT and every "do" step with a tap on its own target.
    for (let i = 0; i < COACH_TOUR.steps.length; i++) {
      const step = COACH_TOUR.steps[i];
      if (step.kind === 'see') s.dispatchTour({ type: 'NEXT' });
      else s.dispatchTour({ type: 'TARGET_TAPPED', target: step.target.split('|')[0].trim() });
    }
    expect(s.getTour().phase).toBe('closing');
    practice.stopPractice.mockClear();
    s.dispatchTour({ type: 'FINISH' });
    expect(s.getTour()).toMatchObject({ phase: 'done', ended: 'done' });
    expect(practice.stopPractice).toHaveBeenCalledTimes(1);
  });

  it('ignores an action that changes nothing: no emit, no practice toggle', async () => {
    const s = await freshStore();
    const l = vi.fn();
    s.subscribeTour(l);
    s.dispatchTour({ type: 'NEXT' }); // idle: nothing to advance
    s.dispatchTour({ type: 'FINISH' });
    expect(l).not.toHaveBeenCalled();
    expect(practice.startPractice).not.toHaveBeenCalled();
    expect(practice.stopPractice).not.toHaveBeenCalled();
  });

  it('notifies subscribers on change and stops after unsubscribe', async () => {
    const s = await freshStore();
    const l = vi.fn();
    const off = s.subscribeTour(l);
    s.dispatchTour({ type: 'OFFER', tour: 'coach' });
    expect(l).toHaveBeenCalledTimes(1);
    off();
    s.dispatchTour({ type: 'LATER' });
    expect(l).toHaveBeenCalledTimes(1);
    expect(s.getTour().ended).toBe('later');
  });

  it('an unknown tour id never crashes a NEXT', async () => {
    const s = await freshStore();
    s.dispatchTour({ type: 'START', tour: 'nope' });
    expect(() => s.dispatchTour({ type: 'NEXT' })).not.toThrow();
    expect(s.getTour()).toMatchObject({ tour: 'nope', phase: 'step', index: 0 });
  });
});
