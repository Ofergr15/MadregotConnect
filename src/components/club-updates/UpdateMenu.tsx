'use client';

import { Link2, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Sheet } from '@/components/ui';
import type { ClubUpdate } from '@/lib/club-updates/server';

/** "•••" on an update (mockup screen 10): edit, pin, breaking on/off, copy link, delete. */
export function UpdateMenu({ update, onClose, onEdit, onPin, onBreaking, onCopy, onDelete }: {
  update: ClubUpdate | null;
  onClose: () => void;
  onEdit: () => void;
  onPin: () => void;
  onBreaking: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations('updateMenu');
  const u = update;
  const row = 'flex min-h-[56px] w-full items-center gap-3 border-b border-page px-4 text-start text-[15.5px] font-bold text-ink-900 last:border-0 active:bg-page';
  const ic = 'flex h-8 w-8 items-center justify-center rounded-[10px]';
  return (
    <Sheet open={!!u} onOpenChange={(o) => { if (!o) onClose(); }} title={t('title')}>
      {u && (
        <div className="space-y-2 px-3 pb-4" dir="rtl">
          <div className="overflow-hidden rounded-[20px] bg-card">
            <button type="button" className={row} onClick={onEdit}><span className={`${ic} bg-[#EEF0FF]`}><Pencil className="h-4 w-4 text-brand-600" /></span>{t('edit')}<small className="ms-auto text-[11.5px] font-semibold text-ink-400">{t('editHint')}</small></button>
            <button type="button" className={row} onClick={onPin}><span className={`${ic} bg-[#EEF0FF]`}>{u.pinned ? <PinOff className="h-4 w-4 text-brand-600" /> : <Pin className="h-4 w-4 text-brand-600" />}</span>{u.pinned ? t('unpin') : t('pin')}<small className="ms-auto text-[11.5px] font-semibold text-ink-400">{u.pinned ? t('unpinHint') : t('pinHint')}</small></button>
            <button type="button" className={row} onClick={onBreaking}><span className={`${ic} bg-[#FFE6DB] text-[15px]`}>🟠</span>{u.breaking ? t('unbreaking') : t('breaking')}<small className="ms-auto text-[11.5px] font-semibold text-ink-400">{u.breaking ? t('unbreakingHint') : t('breakingHint')}</small></button>
            <button type="button" className={row} onClick={onCopy}><span className={`${ic} bg-[#EEF0FF]`}><Link2 className="h-4 w-4 text-brand-600" /></span>{t('copyLink')}</button>
          </div>
          <div className="overflow-hidden rounded-[20px] bg-card">
            <button type="button" className={`${row} text-[#D92D20]`} onClick={onDelete}><span className={`${ic} bg-[#FDECEA]`}><Trash2 className="h-4 w-4 text-[#D92D20]" /></span>{t('delete')}</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
