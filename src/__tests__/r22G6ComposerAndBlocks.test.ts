import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { shouldSendOnEnter } from '@/lib/chat/composer-enter';
import { paletteGesture } from '@/lib/workout/palette-gesture';

const src = (rel: string) => readFileSync(path.join(__dirname, '..', rel), 'utf8');

// R22 G6, ticket 193: the line-break key sent the message on a phone.
describe('chat composer Enter (ticket 193)', () => {
  const base = { key: 'Enter', shiftKey: false, isComposing: false, fingerPrimary: false };

  it('on a phone the return key is a new line, never send', () => {
    expect(shouldSendOnEnter({ ...base, fingerPrimary: true })).toBe(false);
    expect(shouldSendOnEnter({ ...base, fingerPrimary: true, shiftKey: true })).toBe(false);
  });

  it('on a computer Enter sends and Shift+Enter is a new line (unchanged)', () => {
    expect(shouldSendOnEnter(base)).toBe(true);
    expect(shouldSendOnEnter({ ...base, shiftKey: true })).toBe(false);
  });

  it('Enter that confirms an IME candidate never sends; other keys never send', () => {
    expect(shouldSendOnEnter({ ...base, isComposing: true })).toBe(false);
    expect(shouldSendOnEnter({ ...base, key: 'a' })).toBe(false);
  });

  const composers = [
    'components/group-chat/GroupChatThread.tsx',
    'components/academy/ThreadTranscript.tsx',
    'components/FeedbackThread.tsx',
    'components/FeedCommentSheet.tsx',
    'components/run-chat/RunChatContentEditable.tsx',
  ];
  it.each(composers)('%s decides Enter through the shared rule, not its own Shift check', (file) => {
    const s = src(file);
    expect(s).toContain("from '@/lib/chat/composer-enter'");
    expect(s).toMatch(/enterSends/);
    expect(s).not.toMatch(/key === 'Enter' && !e\.shiftKey/);
  });

  it('the run-chat stock composer gets the same rule (it sends on Enter by default)', () => {
    expect(src('components/run-chat/RunChatContentEditable.tsx')).toMatch(/<StreamTextareaComposer shouldSubmit=\{enterSends\}/);
  });
});

// R22 G6, ticket 184: the workout block palette clipped its labels and could not scroll.
describe('workout block palette (ticket 184)', () => {
  it('a sideways move scrolls, an up/down move drags, a tiny move does neither', () => {
    expect(paletteGesture(30, 4)).toBe('scroll');
    expect(paletteGesture(-30, 4)).toBe('scroll');
    expect(paletteGesture(3, 40)).toBe('drag');
    expect(paletteGesture(2, 2)).toBeNull();
  });

  it('the palette row scrolls sideways and its tiles neither clip nor block the pan', () => {
    const s = src('components/WorkoutEditor.tsx');
    const row = s.slice(s.indexOf('data-block-palette'), s.indexOf('{BLOCKS.map'));
    expect(row).toContain('overflow-x-auto');
    const tile = s.slice(s.indexOf('data-block={b.k}'), s.indexOf('<BlockGlyph glyph={b.glyph}'));
    expect(tile).toContain('touch-pan-x');
    expect(tile).not.toContain('overflow-hidden');
    expect(tile).not.toContain('touch-none');
    expect(tile).not.toContain('min-w-0');
  });
});
