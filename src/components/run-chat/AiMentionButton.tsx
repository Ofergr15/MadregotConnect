'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { Channel as StreamChannel } from 'stream-chat';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { AI_USER_ID, AI_USER_NAME } from '@/lib/stream/constants';

interface Props {
  channel: StreamChannel;
  className?: string;
}

/**
 * Inserts a real Stream mention for aicoach into the channel MessageComposer
 * (DOM textarea hacks don't update Stream's textComposer state).
 */
export function AiMentionButton({ channel, className }: Props) {
  const t = useTranslations('runChat');
  const handleClick = async () => {
    const tc = channel.messageComposer?.textComposer;
    if (!tc) return;

    const text = tc.text || '';
    const prefix = text === '' || text.endsWith(' ') ? '' : ' ';
    const mentionText = `${prefix}@aicoach `;

    await tc.insertText({ text: mentionText });
    tc.upsertMentionEntity({
      id: AI_USER_ID,
      mentionType: 'user',
      name: AI_USER_NAME,
    });
  };

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => void handleClick()}
            className={cn('h-9 w-9 shrink-0 rounded-full border-page bg-page p-0 hover:border-brand-600', className)}
            aria-label={t('aiAsk')}
          >
            <Avatar className="h-full w-full bg-transparent">
              <AvatarImage src="/aicoach.png" alt={t('aiAlt')} className="object-contain" />
              <AvatarFallback>AI</AvatarFallback>
            </Avatar>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t('aiAsk')}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
