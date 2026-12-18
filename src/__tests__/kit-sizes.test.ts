import { describe, expect, it } from 'vitest';
import {
  CLOTHING_SIZES,
  KIT_SIZE_COLUMNS_100,
  KIT_SIZE_FIELDS,
  SOCK_SIZES,
  kitSizeSetupInput,
} from '@/lib/kit-sizes';

/**
 * The behaviour of lib/kit-sizes on its own. That the lists agree with the database
 * CHECK constraints is kitSizes.test.ts's job and is not repeated here.
 */

describe('kitSizeSetupInput', () => {
  it('maps a fully answered row, each column to its own field', () => {
    // Three different values, so two swapped garments cannot pass.
    expect(kitSizeSetupInput({ pants_size: 'S', tights_size: 'XL', socks_size: '39-42' })).toEqual({
      pantsSize: 'S',
      tightsSize: 'XL',
      socksSize: '39-42',
    });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty string', ''],
  ])('reads %s as unanswered in every column', (_label, empty) => {
    expect(kitSizeSetupInput({ pants_size: empty, tights_size: empty, socks_size: empty })).toEqual({
      pantsSize: null,
      tightsSize: null,
      socksSize: null,
    });
  });

  it('passes every offered size through unchanged', () => {
    for (const size of CLOTHING_SIZES) {
      expect(kitSizeSetupInput({ pants_size: size, tights_size: size })).toMatchObject({
        pantsSize: size,
        tightsSize: size,
      });
    }
    for (const size of SOCK_SIZES) {
      expect(kitSizeSetupInput({ socks_size: size }).socksSize).toBe(size);
    }
  });

  it('returns only the three fields, never the shirt or the rest of the row', () => {
    // Callers spread this over an object that already holds shirtSize: a key here,
    // even a null one, would overwrite the real answer.
    const out = kitSizeSetupInput({ id: 'a1', shirt_size: 'M', shoe_size: '42', pants_size: 'M' });
    expect(Object.keys(out).sort()).toEqual(['pantsSize', 'socksSize', 'tightsSize']);
    expect({ shirtSize: 'M', ...out }.shirtSize).toBe('M');
  });

  it('reads database columns, not the camelCase API fields', () => {
    expect(kitSizeSetupInput({ pantsSize: 'L', tightsSize: 'L', socksSize: '47+' })).toEqual({
      pantsSize: null,
      tightsSize: null,
      socksSize: null,
    });
  });

  it('does not change the row it reads', () => {
    const row = Object.freeze({ pants_size: '', tights_size: 'M' });
    kitSizeSetupInput(row);
    expect(row).toEqual({ pants_size: '', tights_size: 'M' });
  });
});

describe('KIT_SIZE_COLUMNS_100', () => {
  const columns = KIT_SIZE_COLUMNS_100.split(',').map(c => c.trim());

  it('is every kit column except shirt_size, which routes already select', () => {
    expect(columns).toEqual(KIT_SIZE_FIELDS.map(k => k.column).filter(c => c !== 'shirt_size'));
  });

  it('selects exactly what kitSizeSetupInput reads', () => {
    const row = Object.fromEntries(columns.map(c => [c, `value of ${c}`]));
    expect(Object.values(kitSizeSetupInput(row))).toEqual(columns.map(c => `value of ${c}`));
  });

  it('can be appended to a select list without leaving an empty column', () => {
    expect(`id, name, ${KIT_SIZE_COLUMNS_100}`).toMatch(/^[a-z_]+(, [a-z_]+)*$/);
  });
});

describe('size lists', () => {
  it('has no duplicate sizes, fields or columns', () => {
    for (const list of [
      CLOTHING_SIZES,
      SOCK_SIZES,
      KIT_SIZE_FIELDS.map(k => k.field),
      KIT_SIZE_FIELDS.map(k => k.column),
    ]) {
      expect(new Set<string>(list).size).toBe(list.length);
    }
  });

  it('gives each garment its own list', () => {
    const options = Object.fromEntries(KIT_SIZE_FIELDS.map(k => [k.field, k.options]));
    expect(options).toEqual({
      shirtSize: CLOTHING_SIZES,
      pantsSize: CLOTHING_SIZES,
      tightsSize: CLOTHING_SIZES,
      socksSize: SOCK_SIZES,
    });
  });

  it('covers the sock range with no gap or overlap, ending open', () => {
    const spans = SOCK_SIZES.map(s => s.match(/^(\d+)(?:-(\d+)|\+)$/)!);
    for (let i = 1; i < spans.length; i++) {
      expect(Number(spans[i][1])).toBe(Number(spans[i - 1][2]) + 1);
    }
    expect(SOCK_SIZES[SOCK_SIZES.length - 1]).toMatch(/\+$/);
  });
});
