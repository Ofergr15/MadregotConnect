import { describe, expect, it } from 'vitest';
import {
  pushEnvironment,
  type PushEnvironment,
  type PushEnvironmentFacts,
} from '@/lib/push-environment';

/**
 * Every combination of the four facts, written out. pushEnvironment.test.ts holds the
 * reported cases and the screen's copy; this table pins the ORDER of the checks, so
 * swapping any two of them fails on a named row.
 */
type Row = [inApp: boolean, ios: boolean, standalone: boolean, api: boolean, want: PushEnvironment];

const T = true;
const F = false;

const TABLE: Row[] = [
  // A plain browser or installed app off iOS: only the push API matters.
  [F, F, F, T, 'ready'],
  [F, F, T, T, 'ready'],
  [F, F, F, F, 'unsupported'],
  [F, F, T, F, 'unsupported'],
  // iOS in a tab: install first, whether or not the API shows up there.
  [F, T, F, F, 'installFirst'],
  [F, T, F, T, 'installFirst'],
  // iOS from the home screen. Without the API (iOS before 16.4) installing again won't help.
  [F, T, T, T, 'ready'],
  [F, T, T, F, 'unsupported'],
  // Another app's webview outranks everything else.
  [T, F, F, F, 'inAppBrowser'],
  [T, F, F, T, 'inAppBrowser'],
  [T, F, T, F, 'inAppBrowser'],
  [T, F, T, T, 'inAppBrowser'],
  [T, T, F, F, 'inAppBrowser'],
  [T, T, F, T, 'inAppBrowser'],
  [T, T, T, F, 'inAppBrowser'],
  [T, T, T, T, 'inAppBrowser'],
];

describe('pushEnvironment truth table', () => {
  it('lists all 16 combinations once', () => {
    expect(new Set(TABLE.map((row) => row.slice(0, 4).join())).size).toBe(16);
    expect(TABLE).toHaveLength(16);
  });

  it.each(TABLE)(
    'inAppBrowser=%s ios=%s standalone=%s pushApiAvailable=%s → %s',
    (inAppBrowser, ios, standalone, pushApiAvailable, want) => {
      expect(pushEnvironment({ inAppBrowser, ios, standalone, pushApiAvailable })).toBe(want);
    },
  );
});

describe('pushEnvironment, one fix at a time', () => {
  // The screen gives one instruction at a time, so following it has to lead somewhere new.
  it('walks an iPhone from a webview to ready', () => {
    const webview: PushEnvironmentFacts = {
      inAppBrowser: true,
      ios: true,
      standalone: false,
      pushApiAvailable: false,
    };
    const safariTab = { ...webview, inAppBrowser: false };
    const homeScreen = { ...safariTab, standalone: true, pushApiAvailable: true };

    expect([webview, safariTab, homeScreen].map(pushEnvironment)).toEqual([
      'inAppBrowser',
      'installFirst',
      'ready',
    ]);
  });

  it('does not change the facts it was given', () => {
    const facts = Object.freeze({
      inAppBrowser: false,
      ios: true,
      standalone: true,
      pushApiAvailable: true,
    });
    expect(pushEnvironment(facts)).toBe('ready');
  });
});
