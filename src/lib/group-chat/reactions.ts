// Group chat reactions (task 304). Stored on the Stream message itself (Stream's native reactions),
// so there is no table and no migration. The server route is the only writer, and it only accepts the
// fixed set below: a free-form type would let a client paint anything under a teammate's message.
// Everything here is pure; pinned by groupChatReactions.test.ts.

export const REACTIONS = [
  { type: 'like', emoji: '👍' },
  { type: 'love', emoji: '❤️' },
  { type: 'fire', emoji: '🔥' },
  { type: 'clap', emoji: '👏' },
  { type: 'haha', emoji: '😂' },
  { type: 'wow', emoji: '😮' },
] as const;

export type ReactionType = (typeof REACTIONS)[number]['type'];

const TYPES = new Set<string>(REACTIONS.map((r) => r.type));

export function isReactionType(v: unknown): v is ReactionType {
  return typeof v === 'string' && TYPES.has(v);
}

export function reactionEmoji(type: ReactionType): string {
  return REACTIONS.find((r) => r.type === type)!.emoji;
}

/** The reaction fields of a Stream message the thread reads. */
export interface ReactionFieldsLike {
  reaction_counts?: Record<string, number> | null;
  own_reactions?: Array<{ type?: string } | null> | null;
}

export interface ReactionChip {
  type: ReactionType;
  emoji: string;
  count: number;
  mine: boolean;
}

/**
 * The chips under one bubble: known types only, count > 0 (or mine), in the picker's order so the row
 * doesn't jump around as counts change.
 */
export function reactionChips(m: ReactionFieldsLike | null | undefined): ReactionChip[] {
  const counts = m?.reaction_counts ?? {};
  const mine = new Set((m?.own_reactions ?? []).map((r) => r?.type).filter((t): t is string => !!t));
  return REACTIONS.flatMap(({ type, emoji }) => {
    const raw = Number(counts[type] ?? 0);
    const count = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    const own = mine.has(type);
    if (!count && !own) return [];
    return [{ type, emoji, count: Math.max(count, own ? 1 : 0), mine: own }];
  });
}

/** A tap on a chip or in the picker: add it, or take it back if it is already mine. */
export function toggleAction(chips: readonly ReactionChip[], type: ReactionType): 'add' | 'remove' {
  return chips.some((c) => c.type === type && c.mine) ? 'remove' : 'add';
}

/** The chips right after a tap, before Stream's event confirms it (rolled back on a failure). */
export function optimisticChips(chips: readonly ReactionChip[], type: ReactionType): ReactionChip[] {
  const action = toggleAction(chips, type);
  const next = new Map(chips.map((c) => [c.type, { ...c }]));
  const cur = next.get(type);
  if (action === 'remove' && cur) {
    cur.mine = false;
    cur.count = Math.max(0, cur.count - 1);
    if (!cur.count) next.delete(type);
  } else if (action === 'add') {
    next.set(type, { type, emoji: reactionEmoji(type), count: (cur?.count ?? 0) + 1, mine: true });
  }
  return REACTIONS.flatMap((r) => (next.has(r.type) ? [next.get(r.type)!] : []));
}
