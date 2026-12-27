'use client';

import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { gpxHref } from '@/lib/strava/gpx-store';
import { useRunChatSession } from './RunChatSession';

/**
 * The run's GPX file. Asked for with the session and only then opened: a plain link carries no session, so the gated route
 * answered it 401. Only the runner sees it, since the route gives the file to nobody else in the chat. Always through that
 * route: a card posted before 2026-10-21 still holds the bucket's old public link.
 */
export function GpxButton({ activityId }: { activityId: string }) {
  const t = useTranslations('runChat');
  const session = useRunChatSession();
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  if (!session?.ownRun) return null;

  const download = async () => {
    if (state === 'busy') return;
    setState('busy');
    try {
      const res = await fetch(gpxHref(activityId), { headers: { Authorization: `Bearer ${session.supabaseToken}`, Accept: 'application/json' } });
      const { url } = (res.ok ? await res.json() : {}) as { url?: string };
      if (!url) throw new Error(`gpx ${res.status}`);
      // The link itself says "save as activity.gpx", so the page stays where it is.
      const a = document.createElement('a');
      a.href = url;
      a.download = 'activity.gpx';
      a.click();
      setState('idle');
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      {state === 'failed' && <span role="alert" dir="auto" className="text-xs text-slate-300">{t('gpxFailed')}</span>}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="h-7 w-7 text-slate-400 hover:bg-white/5 hover:text-white"
            aria-label={t('gpxDownload')}
            aria-busy={state === 'busy'}
            onClick={() => void download()}
          >
            {state === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>GPX</TooltipContent>
      </Tooltip>
    </>
  );
}
