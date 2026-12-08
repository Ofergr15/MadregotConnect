'use client';

import { useId, useRef, useState, type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { FeedAvatar } from '@/components/FeedAvatar';
import { detectMentionQuery, filterCandidates, insertMention, moveHighlight, type MentionCandidate } from '@/lib/feed/mention-input';

/**
 * A plain textarea with "@name" mention autocomplete — typing "@" opens a
 * roster search (reusing /api/athletes/discover, the same endpoint Member
 * Discovery already uses), and picking someone inserts the structured
 * `@[Name](athleteId)` token the server actually parses (see
 * src/lib/feed/mentions.ts) rather than plain "@name" text, which would be
 * ambiguous the moment two athletes share a name.
 *
 * Task 249: `candidates` replaces the roster with a fixed list (the group chat passes its room, so
 * nobody outside the room is offered — the server ignores such a tag anyway). The list is a real
 * combobox: ↑/↓ walk it, Enter/Tab pick, Escape closes, and while it is open Enter never reaches the
 * parent's onKeyDown (so picking a name in the chat doesn't send the message).
 */
export function MentionTextarea({
  value,
  onChange,
  viewerId,
  placeholder,
  className,
  style,
  autoFocus,
  rows,
  onKeyDown,
  autoGrow,
  autoGrowMax = 120,
  candidates,
  id,
  maxLength,
  wrapperClassName = 'relative',
  above = false,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  viewerId: string | null;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
  autoFocus?: boolean;
  rows?: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  autoGrow?: boolean;
  autoGrowMax?: number;
  /** A fixed list to offer instead of the club roster (/api/athletes/discover). */
  candidates?: readonly MentionCandidate[];
  id?: string;
  maxLength?: number;
  wrapperClassName?: string;
  /** Open the list above the box (a composer pinned to the bottom of the screen). */
  above?: boolean;
  /** The box's accessible name. Default: the placeholder, unless an `id` says a <label for> names it. */
  ariaLabel?: string;
}) {
  const t = useTranslations('mentions');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [open, setOpen] = useState<{ query: string; start: number } | null>(null);
  const [highlight, setHighlight] = useState(0);

  // The route takes the viewer from the session, so viewerId is out of the URL.
  // It stays as part of the fetch gate: a mention list is only useful once we
  // know who's typing, and this keeps the "don't fetch yet" timing unchanged.
  const { data } = useApi<{ athletes: MentionCandidate[] }>(
    !candidates && open !== null && viewerId ? '/api/athletes/discover' : null,
  );
  const suggestions = open ? filterCandidates(candidates ?? data?.athletes ?? [], open.query, viewerId) : [];
  const showing = open !== null && suggestions.length > 0;

  const detect = (text: string, cursor: number) => {
    const next = detectMentionQuery(text, cursor);
    if (next?.query !== open?.query || next?.start !== open?.start) setHighlight(0);
    setOpen(next);
  };

  const pick = (who: MentionCandidate) => {
    if (!open) return;
    const next = insertMention(value, open.start, open.query.length, who);
    onChange(next.value);
    setOpen(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.cursor, next.cursor);
    });
  };

  return (
    <div className={wrapperClassName}>
      <textarea
        ref={textareaRef}
        id={id}
        autoFocus={autoFocus}
        rows={rows}
        value={value}
        maxLength={maxLength}
        role="combobox"
        // A placeholder vanishes on the first letter; without a name the screen reader announces
        // a bare "combobox" (task 262). An id means the caller has a <label htmlFor>.
        aria-label={ariaLabel ?? (id ? undefined : placeholder)}
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={showing ? listId : undefined}
        aria-activedescendant={showing ? `${listId}-${highlight}` : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          detect(e.target.value, e.target.selectionStart);
          if (autoGrow) {
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, autoGrowMax)}px`;
          }
        }}
        onClick={(e) => detect(value, e.currentTarget.selectionStart)}
        onKeyUp={(e) => { if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) detect(value, e.currentTarget.selectionStart); }}
        onKeyDown={(e) => {
          if (showing) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => moveHighlight(h, e.key, suggestions.length)); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(suggestions[Math.min(highlight, suggestions.length - 1)]); return; }
            if (e.key === 'Escape') { e.preventDefault(); setOpen(null); return; }
          }
          onKeyDown?.(e);
        }}
        placeholder={placeholder}
        className={className}
        style={style}
      />
      {showing && (
        <ul id={listId} role="listbox" aria-label={t('suggestions')}
          className={`absolute z-20 start-0 end-0 ${above ? 'bottom-full mb-1' : 'top-full mt-1'} bg-card border border-page rounded-xl shadow-lg overflow-hidden`}>
          {suggestions.map((a, i) => (
            <li
              key={a.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === highlight}
              onMouseDown={(e) => { e.preventDefault(); pick(a); }}
              className={`w-full flex items-center gap-2 px-3 py-2 cursor-pointer text-start ${i === highlight ? 'bg-page' : 'hover:bg-page'}`}
            >
              <FeedAvatar name={a.name} url={a.avatarUrl} className="w-7 h-7 shrink-0" />
              <span className="text-sm text-ink-700 truncate" dir="auto">{a.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
