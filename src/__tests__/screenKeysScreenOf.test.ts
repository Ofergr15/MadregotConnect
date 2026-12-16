import { describe, it, expect } from 'vitest';
import { screenOf } from '@/lib/screen-keys';

describe('screenOf', () => {
  it('folds uuid segments into :id', () => {
    expect(screenOf('/dashboard/teammate/123e4567-e89b-12d3-a456-426614174000')).toBe('/dashboard/teammate/:id');
  });

  it('drops the query and trailing slash, and keeps root as /', () => {
    expect(screenOf('/dashboard/week/?x=1')).toBe('/dashboard/week');
    expect(screenOf('/')).toBe('/');
    expect(screenOf('?a=1')).toBe('/');
  });

  it('leaves non-uuid segments alone', () => {
    expect(screenOf('/dashboard/athletes/42')).toBe('/dashboard/athletes/42');
  });
});
