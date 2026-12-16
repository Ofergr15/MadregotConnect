import { describe, it, expect } from 'vitest';
import { messageMentionsAi } from '@/lib/run-chat/ai-mention';

describe('messageMentionsAi', () => {
  it('is false for no message', () => {
    expect(messageMentionsAi(null)).toBe(false);
    expect(messageMentionsAi(undefined)).toBe(false);
    expect(messageMentionsAi({})).toBe(false);
  });
  it('is true when the AI user is in mentioned_users (object or string form)', () => {
    expect(messageMentionsAi({ mentioned_users: [{ id: 'u1' }, { id: 'aicoach' }] })).toBe(true);
    expect(messageMentionsAi({ mentioned_users: ['aicoach'] })).toBe(true);
  });
  it('is false for other mentions', () => {
    expect(messageMentionsAi({ mentioned_users: [{ id: 'u1' }, 'u2'], text: 'hi @dana' })).toBe(false);
  });
  it.each(['@aicoach what now', 'hey @AICoach', 'שאלה @ai', '@AI, help', 'נו @מאמן AI תגיד'])('matches text %j', (text) => {
    expect(messageMentionsAi({ text })).toBe(true);
  });
  it.each(['mail@aid.com', '@aim high', 'no mention', '@aicoachs'])('does not match %j', (text) => {
    expect(messageMentionsAi({ text })).toBe(false);
  });
  it("never reacts to the AI's own messages, even when they mention it", () => {
    expect(messageMentionsAi({ user: { id: 'aicoach' }, text: '@ai', mentioned_users: ['aicoach'] })).toBe(false);
  });
});
