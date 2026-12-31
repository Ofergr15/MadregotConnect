import { describe, expect, it, vi } from 'vitest';
import { cleanHiddenList, DEFAULT_HIDDEN_DEFAULT, readDefaultHidden } from '@/lib/athletes/default-hidden';
import { readFileSync } from 'fs';

describe('default hidden fields (migration 193)', () => {
  it('calories are hidden by default', () => {
    expect(DEFAULT_HIDDEN_DEFAULT).toEqual(['calories']);
  });
  it('accepts only the existing hiddenFields keys, deduped and sorted; a pace entry is accepted from old apps and dropped', () => {
    expect(cleanHiddenList(['pace', 'calories', 'pace'])).toEqual(['calories']);
    expect(cleanHiddenList(['pace'])).toEqual([]);
    expect(cleanHiddenList([])).toEqual([]);
    expect(cleanHiddenList(['location'])).toBeNull();
    expect(cleanHiddenList('calories')).toBeNull();
  });
  // The app sends the whole list back at the next tap: a made-up ['calories'] would show the heart rate of someone who hid it.
  it('not read is null (no switches on the screen), never the default list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = (answer: () => unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => answer() }) }) }) }) as never;
    expect(await readDefaultHidden(db(() => ({ data: null, error: { code: '57014' } })), 'a')).toBeNull();
    expect(await readDefaultHidden(db(() => { throw new Error('gone'); }), 'a')).toBeNull();
    expect(await readDefaultHidden(db(() => ({ data: null, error: { code: '42703' } })), 'a')).toBeNull();
    expect(await readDefaultHidden(db(() => ({ data: { default_hidden_fields: ['heart_rate', 'pace'] }, error: null })), 'a')).toEqual(['heart_rate']);
    expect(await readDefaultHidden(db(() => ({ data: { default_hidden_fields: null }, error: null })), 'a')).toEqual(['calories']);
    vi.restoreAllMocks();
  });
  it('the migration seeds new feed items from the list, under the same payload key masking reads', () => {
    const sql = readFileSync('supabase/migrations/193_settings_profile.sql', 'utf8');
    expect(sql).toMatch(/jsonb_build_object\('hiddenFields', to_jsonb\(hidden\)\)/);
    expect(sql).toMatch(/DEFAULT ARRAY\['calories'\]/);
    // One FK to athletes only (CLAUDE.md: a second one breaks unhinted embeds).
    expect(sql.match(/REFERENCES athletes/g)).toHaveLength(1);
  });
});
