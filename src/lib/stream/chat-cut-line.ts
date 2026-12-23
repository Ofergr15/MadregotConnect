/** What staff read after a removal whose chat was not cut at once (`chat` in the answer, lib/stream/removal). Null = nothing to say. Keys in `entryQueue`. */
export function chatCutLine(chat: unknown, how: 'removed' | 'deleted') {
  if (chat === 'retrying') return how === 'removed' ? 'removeDoneChatRetrying' as const : 'deleteDoneChatRetrying' as const;
  if (chat === 'failed') return how === 'removed' ? 'removeDoneChatLeft' as const : 'deleteDoneChatLeft' as const;
  return null;
}
