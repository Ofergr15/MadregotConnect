import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GROUP_HEX, GROUP_INK_HEX, GROUP_NEUTRAL_HEX, memberPackName, resolveGroup } from '@/lib/utils';
import { packOf as clubPackOf } from '@/lib/club-numbers/compute';
import { LANE_HEX } from '@/components/attendance/model';
import { PACK_COLORS } from '@/components/coach-space/Insights';

// The hand-rolled matcher club-numbers used to carry, kept here to prove equivalence.
function legacyClubPack(name: string | null): string {
  const n = (name || '').toLowerCase();
  if (n.includes('group a') || n.includes('group 1') || n.includes('sub 2:30')) return 'דבוקה 1';
  if (n.includes('group b') || n.includes('group 2') || n.includes('sub 2:35')) return 'דבוקה 2';
  if (n.includes('group c') || n.includes('group 3') || n.includes('sub 2:45')) return 'דבוקה 3';
  return 'בלי דבוקה';
}

it("reads the names the club's groups have: packs 1, 2, 3, and a group that is no pack", () => {
  const packs = ['Group A - SUB 2:30', 'Group B - SUB 2:35', 'Group C - SUB 2:45', 'Review Demo'].map((n) => resolveGroup(n).index);
  expect(packs).toEqual([0, 1, 2, -1]); // counted from 0; -1 = none
});

describe('call sites routed through resolveGroup', () => {
  const names = ['Group 1', 'Group A - SUB 2:30', 'group b', 'SUB 2:35', 'Group 3', 'sub 2:45', 'Group C', 'Sprinters', '', null, '  Group 2  '];

  it('club-numbers packOf matches the old inline matcher', () => {
    for (const n of names) {
      expect(clubPackOf({ isAcademy: false, bandNumber: null, groupName: n } as never)).toBe(legacyClubPack(n));
    }
    expect(clubPackOf({ isAcademy: true, bandNumber: 6, groupName: 'Group 1' } as never)).toBe('דבוקה 6');
  });

  it('attendance lane colours are the group hexes (pack 2 is yellow, ticket 164)', () => {
    expect(LANE_HEX).toEqual({ 1: '#16a34a', 2: '#EAB308', 3: '#FF5315', 4: '#0E7490', academy: '#8E7CFF', online: '#B9AEFF' });
    expect(LANE_HEX[1]).toBe(resolveGroup('Group 1').hex);
  });

  it('coach insights packs A/B/C share group 1/2/3 colours, as lines', () => {
    expect(PACK_COLORS).toEqual({ A: GROUP_INK_HEX[0], B: GROUP_INK_HEX[1], C: GROUP_INK_HEX[2], D: GROUP_INK_HEX[3] });
    expect(PACK_COLORS.A).toBe(resolveGroup('Group A').hex);
  });
});

// Ratchet: no new hardcoded per-group colour tables or name matchers outside utils.ts.
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (e === '__tests__' || e === 'node_modules') continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

describe('ratchet: group colour/name derivation lives in resolveGroup', () => {
  const root = join(__dirname, '..');
  const files = ['components', 'app', 'lib'].flatMap((d) => walk(join(root, d)))
    .filter((f) => !f.endsWith(join('lib', 'utils.ts')));
  const HEX = `['"]#[0-9a-fA-F]{3,8}['"]`;
  const colourMap = new RegExp(`\\{\\s*['"]?(A|1)['"]?\\s*:\\s*${HEX}\\s*,\\s*['"]?(B|2)['"]?\\s*:\\s*${HEX}`);
  const nameMatcher = /includes\(\s*['"](group [a-c1-3]|sub 2:3[05]|sub 2:45)['"]\s*\)/i;

  it('no hardcoded group-colour map keyed A/B/C or 1/2/3', () => {
    expect(files.filter((f) => colourMap.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('no copied three-hex group palette array', () => {
    const palette = new RegExp(`\\[\\s*'${GROUP_HEX[0]}',\\s*'${GROUP_HEX[1]}',\\s*'${GROUP_HEX[2]}'\\s*\\]`, 'i');
    expect(files.filter((f) => palette.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('no inline group-name matcher', () => {
    expect(files.filter((f) => nameMatcher.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});

// Behaviour of resolveGroup itself (issue #275). The quirks #1169 pinned are fixed
// here (Ofergr15/MadregotConnect-native#313).
describe('resolveGroup: name → group identity', () => {
  const at = (n?: string | null) => resolveGroup(n).index;

  it('resolves every English alias to its group', () => {
    expect(['Group 1', 'Group A', 'SUB 2:30', 'Group A - SUB 2:30'].map(at)).toEqual([0, 0, 0, 0]);
    expect(['Group 2', 'Group B', 'SUB 2:35', 'Group B - SUB 2:35'].map(at)).toEqual([1, 1, 1, 1]);
    expect(['Group 3', 'Group C', 'SUB 2:45', 'Group C - SUB 2:45'].map(at)).toEqual([2, 2, 2, 2]);
  });

  it('is case-insensitive and tolerates surrounding whitespace', () => {
    expect(['GROUP 1', 'group a', 'gRoUp B', 'sub 2:45', '  Group 2  ', '\tGroup 3\n'].map(at)).toEqual([0, 0, 1, 2, 1, 2]);
  });

  it('gives a known group its canonical name, level, hex and colour set', () => {
    const g = resolveGroup('Group B - SUB 2:35');
    expect(g).toMatchObject({ index: 1, displayName: 'Group 2', level: 'medium', hex: GROUP_HEX[1] });
    expect(g.colors.chip).toEqual({ bg: 'bg-pack-2/15', text: 'text-pack-2-ink', border: 'border-pack-2/20' });
    expect(resolveGroup('Group 1')).toMatchObject({ level: 'fast', hex: GROUP_HEX[0] });
    expect(resolveGroup('Group 3')).toMatchObject({ level: 'slow', hex: GROUP_HEX[2] });
  });

  it('null, undefined and empty are unknown with an empty display name', () => {
    for (const n of [null, undefined, '', '   ']) {
      const g = resolveGroup(n);
      expect(g.index).toBe(-1);
      expect(g.colors.chip).toEqual({ bg: 'bg-ink-300/20', text: 'text-ink-500', border: 'border-ink-300/40' });
    }
    expect(resolveGroup(null).displayName).toBe('');
    expect(resolveGroup(undefined).displayName).toBe('');
    expect(resolveGroup('').displayName).toBe('');
  });

  it('an unknown name keeps its (trimmed) text and gets neutral colours and hex', () => {
    const g = resolveGroup('Sprinters');
    expect(g.index).toBe(-1);
    expect(g.displayName).toBe('Sprinters');
    expect(g.colors.chip.bg).toBe('bg-ink-300/20');
    expect(resolveGroup('  Sprinters ').displayName).toBe('Sprinters');
    // The dot (hex) and the chip (classes) agree: both neutral, never group 2's colour.
    expect(g.hex).toBe(GROUP_NEUTRAL_HEX);
    expect(GROUP_HEX).not.toContain(GROUP_NEUTRAL_HEX);
    expect(resolveGroup(null).hex).toBe(GROUP_NEUTRAL_HEX);
    // level has no "none" value; it stays 'medium' for unknown names.
    expect(g.level).toBe('medium');
  });

  it('recognises Hebrew names, including the app\'s own labels', () => {
    expect(['דבוקה 1', 'דבוקה 2', 'קבוצה 3', 'קבוצה א', 'קבוצה ב', 'דבוקה ג', 'דְּבוּקָה 1', 'דבוקה1'].map(at)).toEqual([0, 1, 2, 0, 1, 2, 0, 0]);
    expect(at('דבוקה 1 - SUB 2:30')).toBe(0);
    // memberPackName output round-trips.
    for (const n of ['Group 1', 'SUB 2:35', 'Group C']) {
      expect(at(memberPackName(n))).toBe(at(n));
    }
    // Not a group: other numbers, or the word on its own.
    expect(at('דבוקה 4')).toBe(3); // the club's fourth pack (2.1.2027)
    expect(['דבוקה 5', 'דבוקה 12', 'קבוצה', 'קבוצת ריצה'].map(at)).toEqual([-1, -1, -1, -1]);
  });

  it('normalises spacing, separators and case', () => {
    expect(['Group1', 'GroupA', 'Group  1', 'Group\u00a01', 'Group-1', 'group_2', 'SUB 2.30', 'sub2:30', 'SUB  2:45', 'sub 245'].map(at))
      .toEqual([0, 0, 0, 0, 0, 1, 0, 0, 2, 2]);
  });

  it('matches whole tokens only (no substring false positives)', () => {
    expect(['Group 10', 'Group 12', 'Group 5', 'Group Academy', 'Subgroup B', 'Group Cats', 'Group E', 'SUB 2:300', 'sub 2:351'].map(at))
      .toEqual([-1, -1, -1, -1, -1, -1, -1, -1, -1]);
    expect(resolveGroup('Group 10').hex).toBe(GROUP_NEUTRAL_HEX);
    expect(at('Group 1 (Sunday)')).toBe(0);
    expect(at('Morning - Group B')).toBe(1);
  });

  it('conflicting aliases: the lowest group wins, as before', () => {
    expect(at('Group A - SUB 2:35')).toBe(0);
    expect(at('Group C - SUB 2:30')).toBe(0);
    expect(at('Group 3 - SUB 2:35')).toBe(1);
  });
});
