// Edges of lib/onboarding-surface: date boundaries, bad input, isSettled, and the
// push gate. The priority order between surfaces is in onboardingSurface.test.ts.
import { describe, expect, it } from 'vitest';
import { NEW_MEMBER_QUIET_DAYS } from '@/lib/badges/award-engine';
import {
  installAnsweredForPush,
  isNewMember,
  isSettled,
  isSignupDay,
  NEW_MEMBER_DAYS,
  pickSurface,
  type SurfaceContext,
} from '@/lib/onboarding-surface';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-17T08:00:00Z'); // 10:00 in Israel
const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** A returning member in a browser tab with nothing to show. */
function ctx(over: Partial<SurfaceContext> = {}): SurfaceContext {
  return {
    now: NOW,
    native: false,
    standalone: false,
    loaded: true,
    memberSince: ago(60 * DAY),
    tourUnseen: false,
    whatsNew: 'none',
    installOffer: false,
    sheetDismissed: false,
    installDismissedForever: false,
    canOffer: true,
    stripHiddenUntil: 0,
    sessionSurface: null,
    ...over,
  };
}

const UNKNOWN_DATES = [null, undefined, '', 'not-a-date'];

describe('isNewMember', () => {
  it('mirrors the badge engine\'s quiet period', () => {
    expect(NEW_MEMBER_DAYS).toBe(NEW_MEMBER_QUIET_DAYS);
  });

  it('is true up to, and not at, NEW_MEMBER_DAYS', () => {
    expect(isNewMember(ago(0), NOW)).toBe(true);
    expect(isNewMember(ago(NEW_MEMBER_DAYS * DAY - 1), NOW)).toBe(true);
    expect(isNewMember(ago(NEW_MEMBER_DAYS * DAY), NOW)).toBe(false);
  });

  it('a signup slightly ahead of the device clock is still new', () => {
    expect(isNewMember(ago(-60_000), NOW)).toBe(true);
  });

  it.each(UNKNOWN_DATES)('unknown signup date %j reads as returning', (d) => {
    expect(isNewMember(d, NOW)).toBe(false);
  });
});

describe('isSignupDay', () => {
  it('turns over at Israel midnight in winter (UTC+2), not UTC midnight', () => {
    const signup = '2026-11-16T22:30:00Z'; // 00:30 on the 17th in Israel
    expect(isSignupDay(signup, Date.parse('2026-11-16T21:59:59Z'))).toBe(false);
    expect(isSignupDay(signup, Date.parse('2026-11-17T21:59:59Z'))).toBe(true);
    expect(isSignupDay(signup, Date.parse('2026-11-17T22:00:00Z'))).toBe(false);
  });

  it('turns over at Israel midnight in summer (UTC+3)', () => {
    const signup = '2026-07-10T09:00:00Z';
    expect(isSignupDay(signup, Date.parse('2026-07-10T20:59:59Z'))).toBe(true);
    expect(isSignupDay(signup, Date.parse('2026-07-10T21:00:00Z'))).toBe(false);
  });

  it('the same date a year later is not the signup day', () => {
    expect(isSignupDay('2025-11-17T08:00:00Z', NOW)).toBe(false);
  });

  it.each(UNKNOWN_DATES)('unknown signup date %j is never the signup day', (d) => {
    expect(isSignupDay(d, NOW)).toBe(false);
  });
});

describe('pickSurface edges', () => {
  it('a member of exactly NEW_MEMBER_DAYS gets What\'s New instead of the tour', () => {
    const c = ctx({ tourUnseen: true, whatsNew: 'pending' });
    expect(pickSurface({ ...c, memberSince: ago(NEW_MEMBER_DAYS * DAY - 1) })).toBe('tour');
    expect(pickSurface({ ...c, memberSince: ago(NEW_MEMBER_DAYS * DAY) })).toBe('whatsNew');
  });

  it('a new member past day 0 does not wait for the What\'s New report', () => {
    const c = ctx({ memberSince: ago(2 * DAY), whatsNew: 'unknown', installOffer: true });
    expect(pickSurface(c)).toBe('installSheet');
  });

  it('unknown signup date: no tour, and install is not held back', () => {
    const c = ctx({ memberSince: null, tourUnseen: true, installOffer: true });
    expect(pickSurface(c)).toBe('installSheet');
  });

  it('a live offer gets the sheet even when the strip would qualify', () => {
    expect(pickSurface(ctx({ installOffer: true, sheetDismissed: true }))).toBe('installSheet');
  });

  it('no strip on the signup day or when the device has nothing to offer', () => {
    expect(pickSurface(ctx({ sheetDismissed: true, memberSince: ago(0) }))).toBeNull();
    expect(pickSurface(ctx({ sheetDismissed: true, canOffer: false }))).toBeNull();
  });

  it('the strip returns at the exact moment its hide period ends', () => {
    expect(pickSurface(ctx({ sheetDismissed: true, stripHiddenUntil: NOW + 1 }))).toBeNull();
    expect(pickSurface(ctx({ sheetDismissed: true, stripHiddenUntil: NOW }))).toBe('installStrip');
  });

  it('standalone still shows the tour and What\'s New, fresh or already claimed', () => {
    expect(pickSurface(ctx({ standalone: true, memberSince: ago(0), tourUnseen: true }))).toBe('tour');
    expect(pickSurface(ctx({ standalone: true, whatsNew: 'pending' }))).toBe('whatsNew');
    expect(pickSurface(ctx({ standalone: true, sessionSurface: 'tour' }))).toBe('tour');
    expect(pickSurface(ctx({ standalone: true, sessionSurface: 'whatsNew' }))).toBe('whatsNew');
    expect(pickSurface(ctx({ standalone: true, sessionSurface: 'installSheet' }))).toBeNull();
  });

  it('a claimed session holds its surface before /api/onboarding answers', () => {
    expect(pickSurface(ctx({ loaded: false, sessionSurface: 'whatsNew' }))).toBe('whatsNew');
  });
});

describe('isSettled', () => {
  it('native or a claimed session is settled without any answer', () => {
    const waiting = ctx({ loaded: false, whatsNew: 'unknown' });
    expect(isSettled(waiting)).toBe(false);
    expect(isSettled({ ...waiting, native: true })).toBe(true);
    expect(isSettled({ ...waiting, sessionSurface: 'installStrip' })).toBe(true);
  });

  it('a returning member settles only once What\'s New has reported', () => {
    expect(isSettled(ctx({ whatsNew: 'unknown' }))).toBe(false);
    expect(isSettled(ctx({ whatsNew: 'pending' }))).toBe(true);
    expect(isSettled(ctx({ whatsNew: 'none' }))).toBe(true);
  });

  it.each([true, false])('a new member never waits for What\'s New (tourUnseen: %s)', (tourUnseen) => {
    expect(isSettled(ctx({ memberSince: ago(DAY), whatsNew: 'unknown', tourUnseen }))).toBe(true);
  });
});

describe('installAnsweredForPush edges', () => {
  it('a real answer counts even while the stack is undecided', () => {
    expect(installAnsweredForPush(ctx({ loaded: false }), true)).toBe(true);
  });

  it('waits while the sheet holds the session, not while another surface does', () => {
    expect(installAnsweredForPush(ctx({ sessionSurface: 'installSheet' }), false)).toBe(false);
    for (const held of ['tour', 'whatsNew', 'installStrip'] as const) {
      expect(installAnsweredForPush(ctx({ sessionSurface: held, installOffer: true }), false)).toBe(true);
    }
  });

  it('opening from the home-screen icon releases a session the sheet had claimed', () => {
    expect(installAnsweredForPush(ctx({ sessionSurface: 'installSheet', standalone: true }), false)).toBe(true);
  });

  it('a settled session with nothing to show does not block push', () => {
    expect(installAnsweredForPush(ctx(), false)).toBe(true);
  });
});
