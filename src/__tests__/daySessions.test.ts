import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { daySessions } from '@/lib/plans/day-sessions';

type Kind = NonNullable<ParsedWorkout['partKind']>;
const day = (...kinds: Kind[]) => daySessions(kinds.map((partKind) => ({ partKind }))).map((s) => s.map((w) => w.partKind));

describe('daySessions', () => {
  it.each<[Kind[], Kind[][]]>([
    [['main'], [['main']]],
    [['main', 'main'], [['main'], ['main']]],
    [['morning', 'evening'], [['morning'], ['evening']]],
    [['single', 'main'], [['single'], ['main']]],
    [['warmup', 'main', 'cooldown'], [['warmup', 'main', 'cooldown']]],
    [['warmup', 'test', 'main'], [['warmup', 'test', 'main']]],
    [['test', 'main'], [['test', 'main']]],
    [['warmup', 'main', 'main'], [['warmup', 'main', 'main']]],
    [['warmup', 'test'], [['warmup', 'test']]],
    [['warmup', 'main', 'single'], [['warmup', 'main'], ['single']]],
    [['warmup', 'morning', 'evening'], [['warmup', 'morning'], ['evening']]],
    [['single', 'cooldown'], [['single', 'cooldown']]],
  ])('%j', (kinds, sessions) => { expect(day(...kinds)).toEqual(sessions); });
});
