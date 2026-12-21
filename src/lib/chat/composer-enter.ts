import type { KeyboardEvent } from 'react';
import { fingerIsPrimaryPointer } from '@/lib/install/platform';

/**
 * Ticket 193: every chat composer sent on Enter-without-Shift. A phone keyboard
 * has no Shift+Enter, so its line-break (return) key sent the message and a
 * multi-line message could not be typed at all.
 *
 * One rule for every composer (group chat, academy thread, feedback thread,
 * feed comments, run chat):
 * - a computer (mouse/trackpad is the primary pointer): Enter sends, Shift+Enter
 *   is a new line - unchanged;
 * - a phone or tablet (finger is the primary pointer): the return key is ALWAYS a
 *   new line; the send button sends;
 * - while an IME is composing (keyCode 229), Enter only confirms the candidate.
 */
export interface ComposerEnterSignals {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  fingerPrimary: boolean;
}

export function shouldSendOnEnter({ key, shiftKey, isComposing, fingerPrimary }: ComposerEnterSignals): boolean {
  if (key !== 'Enter') return false;
  if (isComposing) return false;
  if (fingerPrimary) return false;
  return !shiftKey;
}

/** The keydown form: true when this Enter should send the message (the caller then preventDefaults). */
export function enterSends(e: KeyboardEvent<HTMLElement>): boolean {
  if (e.key !== 'Enter') return false;
  const native = e.nativeEvent as Partial<Pick<globalThis.KeyboardEvent, 'isComposing' | 'keyCode'>> | undefined;
  return shouldSendOnEnter({
    key: e.key,
    shiftKey: e.shiftKey,
    isComposing: Boolean(native?.isComposing) || native?.keyCode === 229,
    fingerPrimary: fingerIsPrimaryPointer(),
  });
}
