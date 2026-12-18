import { describe, it, expect } from 'vitest';
import {
  EU_SHOE_SIZES,
  SHOE_CATALOG,
  SHOE_CATALOG_ENTRIES,
  catalogShoeName,
  findCatalogShoe,
  type ShoeCatalogEntry,
} from '@/lib/shoe-catalog';

/**
 * Edge cases for lib/shoe-catalog. The basics (size bounds, one row per model,
 * brand-optional lookup) live in shoeCatalog.test.ts; this file holds what that
 * one leaves open.
 */

const synthetic: ShoeCatalogEntry = {
  brand: 'HOKA',
  model: 'Test Model 1',
  surface: 'road',
  carbon: false,
  purpose: 'בדיקה',
  suggestedLimitKm: 100,
};

describe('EU_SHOE_SIZES', () => {
  it('holds all 29 half sizes, written as plain numbers', () => {
    expect(EU_SHOE_SIZES).toHaveLength(29);
    for (const size of EU_SHOE_SIZES) expect(size).toMatch(/^\d{2}(\.5)?$/);
  });

  it('does not go past its bounds', () => {
    expect(EU_SHOE_SIZES).not.toContain('35.5');
    expect(EU_SHOE_SIZES).not.toContain('50.5');
  });
});

describe('SHOE_CATALOG', () => {
  it('flattens to the same entries, in picker order', () => {
    let i = 0;
    for (const group of SHOE_CATALOG) {
      for (const model of group.models) expect(SHOE_CATALOG_ENTRIES[i++]).toBe(model);
    }
    expect(SHOE_CATALOG_ENTRIES).toHaveLength(i);
  });

  it('labels every group', () => {
    for (const group of SHOE_CATALOG) expect(group.label.trim()).not.toBe('');
  });

  it('puts trail shoes in the trail groups and nowhere else', () => {
    for (const group of SHOE_CATALOG) {
      const expected = group.id.endsWith('-trail') ? 'trail' : 'road';
      for (const model of group.models) expect(model.surface, model.model).toBe(expected);
    }
  });

  // The flag and the prose are written by hand side by side, and the picker shows
  // the prose: they must not tell two stories about the plate.
  it('agrees with its own purpose line about the carbon plate', () => {
    for (const e of SHOE_CATALOG_ENTRIES) {
      const proseSaysCarbon = e.purpose.includes('קרבון') && !e.purpose.includes('ללא קרבון');
      expect(proseSaysCarbon, e.model).toBe(e.carbon);
    }
  });
});

describe('catalogShoeName', () => {
  it('is the brand, one space, and the model as written', () => {
    expect(catalogShoeName(synthetic)).toBe('HOKA Test Model 1');
  });

  it('gives every model a distinct stored name', () => {
    const names = SHOE_CATALOG_ENTRIES.map(catalogShoeName);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('findCatalogShoe', () => {
  it('returns the catalogue entry itself, limit included', () => {
    for (const e of SHOE_CATALOG_ENTRIES) {
      expect(findCatalogShoe(e.model)).toBe(e);
      expect(findCatalogShoe(catalogShoeName(e).toUpperCase())).toBe(e);
    }
  });

  it('collapses tabs, newlines and non-breaking spaces like ordinary ones', () => {
    expect(findCatalogShoe('hoka\tmach\n7')?.model).toBe('Mach 7');
    expect(findCatalogShoe('\u00a0Mach\u00a07\u00a0')?.model).toBe('Mach 7');
  });

  it('tells the two Rocket X models apart', () => {
    expect(findCatalogShoe('rocket x 3')?.surface).toBe('road');
    expect(findCatalogShoe('rocket x trail')?.surface).toBe('trail');
    expect(findCatalogShoe('rocket x')).toBeNull();
  });

  it('does not match the brand alone, another brand, or extra words', () => {
    expect(findCatalogShoe('HOKA')).toBeNull();
    expect(findCatalogShoe('Nike Mach 7')).toBeNull();
    expect(findCatalogShoe('HOKA HOKA Mach 7')).toBeNull();
    expect(findCatalogShoe('Mach 7 blue')).toBeNull();
    expect(findCatalogShoe('Mach 71')).toBeNull();
  });

  // Whitespace collapses but is never invented, and there is no transliteration.
  it('is not fuzzy about a missing space, punctuation or Hebrew spelling', () => {
    expect(findCatalogShoe('mach7')).toBeNull();
    expect(findCatalogShoe('Cielo X1 3')).toBeNull();
    expect(findCatalogShoe('Cielo X1 3x0')).toBeNull();
    expect(findCatalogShoe('מאך 7')).toBeNull();
  });

  it('does not find an entry that is not in the catalogue', () => {
    expect(findCatalogShoe(catalogShoeName(synthetic))).toBeNull();
  });
});
