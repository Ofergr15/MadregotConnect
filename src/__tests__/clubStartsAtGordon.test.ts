import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FEATURES } from '@/lib/features/flags';

// The owner, 25.12: the club's runs always start at "מדרגות גורדון".
describe('the club starts at the Gordon stairs', () => {
  it('the one-day session form says so, and that another place can be written', () => {
    expect(he.daySession.placePlaceholder).toBe('מדרגות גורדון, אם לא כתוב אחרת');
    expect(en.daySession.placePlaceholder).toBe('Gordon stairs, unless you write another place');
  });
  it('a place somebody else picks keeps its own example: an event, a run together', () => {
    expect(JSON.stringify(he)).toContain('פארק הירקון, שער צפוני');
  });
  it("the deck's club workouts are not in the Yarkon", () => {
    expect(readFileSync('public/roadmap-deck.html', 'utf8')).not.toContain('הירקון');
  });
  it('the app switch is on by default', () => {
    expect(FEATURES.native_gordon_start.defaultEnabled).toBe(true);
    expect(FEATURES.native_gordon_start.label).toContain('מדרגות גורדון');
  });
});
