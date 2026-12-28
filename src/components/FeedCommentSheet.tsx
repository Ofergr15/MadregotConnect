'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { X, Send, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { enterSends } from '@/lib/chat/composer-enter';
import { useTranslations, useFormatter, useNow } from 'next-intl';
import { fetchComments, addComment, deleteComment } from '@/lib/feed-client';
import { FeedAvatar } from '@/components/FeedAvatar';
import { FeedBodyText } from '@/components/FeedBodyText';
import { AthleteLink } from '@/components/AthleteLink';
import { MentionTextarea } from '@/components/MentionTextarea';
import { Sheet } from '@/components/ui/Sheet';
import { HeroChip } from '@/components/profile/ProfileHero';
import { COMMENT_PREVIEW_COUNT } from '@/lib/feed/comments';
import type { FeedItem } from '@/lib/feed/project';
import type { FeedComment } from '@/lib/feed-client';

interface Props {
  item: FeedItem;
  myAthleteId: string | null;
  /**
   * Hands back both the new count and the tail of the thread, so the card
   * underneath can refresh its inline preview too — otherwise you'd write a
   * comment, close the sheet, and not see it on your own card until a reload.
   */
  onClose: (newCommentCount: number, latest: FeedComment[]) => void;
}

export function FeedCommentSheet({ item, myAthleteId, onClose }: Props) {
  const t = useTranslations('feed');
  const format = useFormatter();
  // Same reason as the `useNow` note in FeedCard: an explicit `now`, or next-intl logs
  // an ENVIRONMENT_FALLBACK error per comment and times the sheet off two clocks.
  const now = useNow();
  const [comments, setComments] = useState<FeedComment[]>([]);
  const [commentCount, setCommentCount] = useState(item.commentCount);
  const [loading, setLoading] = useState(true);
  // A failed read must not read as "no comments yet": that told members to be the
  // first on a run with twelve comments, and closing the sheet then blanked the
  // card's own preview.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    fetchComments(item.id)
      .then(({ comments: c }) => {
        if (cancelled) return;
        // Keep anything sent while the thread was failing to load.
        setComments(prev => [...c, ...prev.filter(p => !c.some(x => x.id === p.id))]);
        setLoading(false);
      })
      .catch(() => { if (!cancelled) { setLoadFailed(true); setLoading(false); } });
    return () => { cancelled = true; };
  }, [item.id, attempt]);

  useEffect(() => {
    if (!loading && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [loading]);

  const handleSend = useCallback(async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const { comment, commentCount: nextCount } = await addComment(item.id, body);
      setComments(prev => [...prev, comment]);
      setCommentCount(nextCount);
      setDraft('');
      setTimeout(() => {
        listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
      }, 50);
    } catch (err: unknown) {
      alert((err as Error).message || t('commentError'));
    } finally {
      setSending(false);
    }
  }, [draft, sending, item.id, t]);

  const handleDelete = useCallback(async (commentId: string) => {
    try {
      const { commentCount: nextCount } = await deleteComment(commentId);
      setComments(prev => prev.filter(c => c.id !== commentId));
      setCommentCount(nextCount);
    } catch (err: unknown) {
      alert((err as Error).message || t('commentDeleteError'));
    }
  }, [t]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (enterSends(e)) {
      e.preventDefault();
      handleSend();
    }
  };

  // Only report the tail once the thread has actually loaded — closing the sheet
  // mid-load, or after the load failed, would otherwise hand back [] (or only what
  // was sent here) and blank a preview that was correct.
  const handleClose = () =>
    onClose(
      commentCount,
      loading || loadFailed
        ? [...item.commentPreview, ...comments].slice(-COMMENT_PREVIEW_COUNT)
        : comments.slice(-COMMENT_PREVIEW_COUNT),
    );

  return (
    <Sheet
      open
      onOpenChange={open => { if (!open) handleClose(); }}
      title={t('comments')}
      trailingAction={
        <button
          onClick={handleClose}
          className="p-1.5 rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
          aria-label={t('close')}
        >
          <X className="h-5 w-5" />
        </button>
      }
      className="h-[80dvh]"
      bodyClassName="flex-1 min-h-0 p-0 flex flex-col"
      footer={
        <div className="flex-none flex items-end gap-2 px-4 pt-2 pb-3 border-t border-page">
          <MentionTextarea
            value={draft}
            onChange={setDraft}
            viewerId={myAthleteId}
            onKeyDown={handleKeyDown}
            placeholder={t('addComment')}
            rows={1}
            autoGrow
            className={cn(
              'flex-1 bg-page border border-page rounded-xl px-3 py-2.5',
              'text-sm text-ink-700 placeholder:text-ink-400',
              'resize-none focus:outline-none focus:border-brand-600 transition-colors',
              'min-h-[40px]',
            )}
          />
          <button
            onClick={handleSend}
            disabled={!draft.trim() || sending}
            aria-label={t('sendComment')}
            className={cn(
              'shrink-0 w-10 h-10 rounded-full flex items-center justify-center transition-all',
              draft.trim() && !sending
                ? 'bg-brand-600 text-white active:scale-90'
                : 'bg-page text-ink-400',
            )}
          >
            {sending
              ? <div className="h-4 w-4 rounded-full border-2 border-ink-300 border-t-transparent animate-spin" />
              : <Send className="h-4 w-4" />}
          </button>
        </div>
      }
    >
      <div ref={listRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-3 min-h-0">
        {loading && (
          <div className="flex justify-center py-8">
            <div className="h-5 w-5 rounded-full border-2 border-brand-600 border-t-transparent animate-spin" />
          </div>
        )}
        {!loading && loadFailed && (
          <div className="flex flex-col items-center gap-2 py-8">
            <p className="text-center text-sm text-ink-400">{t('commentsLoadError')}</p>
            <button
              onClick={() => setAttempt(a => a + 1)}
              className="rounded-xl bg-page px-4 py-2 text-sm font-semibold text-brand-600 active:scale-95 transition-all"
            >
              {t('retry')}
            </button>
          </div>
        )}
        {!loading && !loadFailed && comments.length === 0 && (
          <p className="text-center text-sm text-ink-400 py-8">{t('firstToComment')}</p>
        )}
        {comments.map(c => (
          <div key={c.id} className="flex gap-3">
            {/* The avatar and the name are two separate links, and the bubble
                between them is deliberately NOT one. The comment body renders
                @mentions as real anchors (FeedBodyText), and an <a> inside an <a>
                is invalid markup that browsers un-nest — the mention would stop
                working and the tap would land on whichever link survived. Two
                small targets on the author, none on the text. */}
            <AthleteLink athleteId={c.author.athleteId} name={c.author.name} className="shrink-0 self-start">
              <FeedAvatar
                name={c.author.name}
                url={c.author.avatarUrl}
                className="w-8 h-8 bg-page"
                textClassName="text-ink-500"
              />
            </AthleteLink>
            <div className="flex-1 min-w-0">
              <div className="bg-page rounded-2xl rounded-ss-sm px-3 py-2">
                <p className="mb-0.5 flex flex-wrap items-center gap-1.5">
                  <AthleteLink
                    athleteId={c.author.athleteId}
                    name={c.author.name}
                    className="text-xs font-semibold text-brand-600 hover:underline"
                  >
                    {c.author.name}
                  </AthleteLink>
                  {/* Staff author (server isCoach, the same predicate as the feed's
                      author.isStaff). The profile's brand chip: brand tint, no ink fill. */}
                  {c.isCoach && <HeroChip brand>{t('commentStaffChip')}</HeroChip>}
                </p>
                <p className="text-sm text-ink-700 leading-snug whitespace-pre-line"><FeedBodyText body={c.body} /></p>
              </div>
              <p className="text-2xs text-ink-400 mt-1 ms-1">{format.relativeTime(new Date(c.createdAt), now)}</p>
            </div>
            {c.canDelete && (
              <button
                onClick={() => handleDelete(c.id)}
                aria-label={t('deleteComment')}
                className="-me-2 -mt-1 flex h-11 w-11 shrink-0 self-start items-center justify-center rounded-full text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10 transition-all"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
    </Sheet>
  );
}
