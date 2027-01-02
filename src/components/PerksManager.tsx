'use client';

import { useState, useEffect, useRef } from 'react';
import { Gift, Loader2, Plus, ImagePlus, X, Trash2, Pencil, Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Sheet, Button, LoadingBlock, EmptyState, ConfirmSheet, SegmentedControl, SaveFailed, Switch } from '@/components/ui';
import { InsetSection, InsetRow } from '@/components/ui/InsetList';
import { REQUEST_TIMEOUT_MS } from '@/lib/api';
import { authedFetch } from '@/lib/auth/authed-fetch';
import { saveOrFind } from '@/lib/http/save-or-find';

interface Perk {
  id: string;
  sponsorName: string;
  titleHe: string;
  titleEn: string;
  descriptionHe: string | null;
  descriptionEn: string | null;
  discountCode: string | null;
  redeemUrl: string | null;
  imageUrl: string | null;
  active: boolean;
  tier: 'all' | 'core_runner';
}

/**
 * The optional-but-wanted fields this perk has not been given yet.
 *
 * Only the three the member's screen actually reacts to: a logo, a code to copy,
 * a link to follow. Titles and descriptions are required to save, so they can
 * never be missing, and the tier always has a value.
 */
function missingOn(p: Perk, t: (key: string) => string): string[] {
  const out: string[] = [];
  if (!p.imageUrl) out.push(t('missingLogo'));
  if (!p.discountCode) out.push(t('missingCode'));
  if (!p.redeemUrl) out.push(t('missingLink'));
  return out;
}

/**
 * Settings > Management > Perks Manager (roadmap #5). Sponsor-perk CRUD,
 * mirroring Store Manager's pattern — no cart/checkout here, just a list a
 * member reads and redeems directly with the sponsor (a code, a link, or
 * free-text instructions).
 */
export function PerksManager() {
  const t = useTranslations('perksManager');
  const tPublish = useTranslations('publish');
  /** A new perk may be told to the whole club: one whose save got no answer is looked for, not sent again. */
  const adding = useRef(saveOrFind<Perk>());
  const [perks, setPerks] = useState<Perk[]>([]);
  const [loading, setLoading] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [sponsorName, setSponsorName] = useState('');
  const [titleHe, setTitleHe] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [descriptionHe, setDescriptionHe] = useState('');
  const [descriptionEn, setDescriptionEn] = useState('');
  const [discountCode, setDiscountCode] = useState('');
  const [redeemUrl, setRedeemUrl] = useState('');
  const [tier, setTier] = useState<'all' | 'core_runner'>('all');
  /** Off: a new perk tells nobody unless the person adding it asks. */
  const [notify, setNotify] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageCleared, setImageCleared] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [failed, setFailed] = useState<'update' | 'delete' | null>(null);
  const [actionsTarget, setActionsTarget] = useState<Perk | null>(null);

  /** `quietly`: the form is open over the list, and a loading page would close it. */
  const fetchPerks = (quietly = false) => {
    if (!quietly) setLoading(true);
    authedFetch('/api/admin/perks')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setPerks(d?.perks || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchPerks(); }, []);

  const resetForm = () => {
    setEditingId(null);
    setSponsorName(''); setTitleHe(''); setTitleEn(''); setDescriptionHe(''); setDescriptionEn('');
    setDiscountCode(''); setRedeemUrl(''); setTier('all'); setNotify(false);
    setImageFile(null); setImagePreview(null); setImageCleared(false); setError(null);
  };
  const openNew = () => { resetForm(); adding.current.forget(); setSheetOpen(true); };
  const openEdit = (perk: Perk) => {
    setEditingId(perk.id);
    setSponsorName(perk.sponsorName);
    setTitleHe(perk.titleHe);
    setTitleEn(perk.titleEn);
    setDescriptionHe(perk.descriptionHe || '');
    setDescriptionEn(perk.descriptionEn || '');
    setDiscountCode(perk.discountCode || '');
    setRedeemUrl(perk.redeemUrl || '');
    setTier(perk.tier);
    setImageFile(null);
    setImagePreview(perk.imageUrl);
    setImageCleared(false);
    setError(null);
    setActionsTarget(null);
    setSheetOpen(true);
  };
  const handleImagePick = (file: File | null) => {
    setImageFile(file);
    setImagePreview(file ? URL.createObjectURL(file) : null);
    setImageCleared(!file);
  };

  const canSave = sponsorName.trim().length > 0 && titleHe.trim().length > 0 && titleEn.trim().length > 0 && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      let uploadedImageUrl: string | undefined;
      if (imageFile) {
        const form = new FormData();
        form.append('file', imageFile);
        const uploadRes = await authedFetch('/api/admin/perks/image', { method: 'POST', body: form });
        const uploadData = await uploadRes.json().catch(() => ({}));
        if (!uploadRes.ok) throw new Error(uploadData.error || t('uploadError'));
        uploadedImageUrl = uploadData.url;
      }

      const payload: Record<string, unknown> = {
        sponsorName: sponsorName.trim(),
        titleHe: titleHe.trim(),
        titleEn: titleEn.trim(),
        descriptionHe: descriptionHe.trim() || undefined,
        descriptionEn: descriptionEn.trim() || undefined,
        discountCode: discountCode.trim() || undefined,
        redeemUrl: redeemUrl.trim() || undefined,
        tier,
      };
      if (uploadedImageUrl) payload.imageUrl = uploadedImageUrl;
      else if (imageCleared) payload.imageUrl = null;

      /** A perk for core runners only, where it can't be saved as one: in our words. */
      const notYet = (said: { code?: string }) => said.code === 'migration_pending' && t('coreOnlyNotYet');
      const init = { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
      if (editingId) {
        const res = await authedFetch(`/api/admin/perks/${editingId}`, { method: 'PATCH', ...init });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(notYet(data) || data.message || data.error || t('updateError'));
      } else {
        // The picture has a new address at each press, so the file itself says which one it is.
        const { imageUrl: _image, ...words } = payload;
        const known = new Set(perks.map((p) => p.id));
        const saved = await adding.current.save({
          key: JSON.stringify([words, imageFile && [imageFile.name, imageFile.size, imageFile.lastModified], imageCleared]),
          send: () => authedFetch('/api/admin/perks', { method: 'POST', ...init, body: JSON.stringify({ ...payload, notify }) }),
          find: async () => {
            const res = await authedFetch('/api/admin/perks', { cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
            if (!res.ok) throw new Error(String(res.status));
            const { perks: now } = (await res.json()) as { perks: Perk[] };
            return now.find((p) => !known.has(p.id) && Object.entries(words).every(([k, v]) => (p[k as keyof Perk] ?? undefined) === v));
          },
        });
        if (saved.state === 'unclear') { setError(tPublish('noAnswer')); fetchPerks(true); return; }
        if (saved.state === 'refused') throw new Error(notYet(saved.body as { code?: string }) || saved.body.message || saved.body.error || t('createError'));
      }

      setSheetOpen(false);
      resetForm();
      fetchPerks();
    } catch (err: unknown) {
      setError((err as Error).message || (editingId ? t('updateError') : t('createError')));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (perk: Perk) => {
    setFailed(null);
    setPerks((prev) => prev.map((p) => (p.id === perk.id ? { ...p, active: !p.active } : p)));
    try {
      const res = await authedFetch(`/api/admin/perks/${perk.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !perk.active }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setFailed('update');
      setPerks((prev) => prev.map((p) => (p.id === perk.id ? { ...p, active: perk.active } : p)));
    }
  };

  const removePerk = async (id: string) => {
    setPerks((prev) => prev.filter((p) => p.id !== id));
    setFailed(null);
    try {
      const res = await authedFetch(`/api/admin/perks/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(String(res.status));
    } catch { setFailed('delete'); fetchPerks(); }
  };

  if (loading) return <LoadingBlock />;

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-ink-700">{t('existingPerks')}</h2>
        <Button onClick={openNew}>
          <Plus className="h-4 w-4" />
          {t('newPerk')}
        </Button>
      </div>

      {failed && <SaveFailed action={failed === 'delete'} text={failed === 'update' ? t('updateError') : undefined} className="mb-2" />}
      {perks.length === 0 ? (
        <EmptyState icon={Gift} title={t('noPerks')} />
      ) : (
        <InsetSection>
          {perks.map((p) => (
            <InsetRow
              key={p.id}
              label={p.titleHe}
              labelClamp
              sublabel={p.sponsorName}
              onClick={() => setActionsTarget(p)}
              // Under the text, not trailing: three chips beside the title left it
              // 58px on a 375 phone ("טיפול ר…").
              meta={
                <>
                  {/*
                    What this row is still MISSING, named on the row itself.
                    All thirteen live perks were saved with no discount code and no
                    sponsor link, and one with no logo — the athlete page renders
                    all three the moment they exist, so nothing was broken except
                    that a half-filled perk looked exactly like a finished one in
                    this list. An amber chip is the cheapest possible fix for that:
                    the manager now says which rows still need a visit.
                  */}
                  {missingOn(p, t).length > 0 && (
                    <span className="text-2xs font-bold px-2 py-0.5 rounded-full bg-band-3/15 text-band-3-ink">
                      {t('missingPrefix')} {missingOn(p, t).join(' · ')}
                    </span>
                  )}
                  {p.tier === 'core_runner' && (
                    <span className="text-2xs font-bold px-2 py-0.5 rounded-full bg-accent-600/15 text-accent-900">
                      {t('tierCoreRunner')}
                    </span>
                  )}
                  <span className={cn('text-2xs font-bold px-2 py-0.5 rounded-full', p.active ? 'bg-accent-600/15 text-accent-900' : 'bg-page text-ink-400')}>
                    {p.active ? t('active') : t('inactive')}
                  </span>
                </>
              }
            />
          ))}
        </InsetSection>
      )}

      <Sheet open={!!actionsTarget} onOpenChange={(o) => !o && setActionsTarget(null)} title={actionsTarget?.titleHe || ''}>
        {actionsTarget && (
          <InsetSection>
            <InsetRow icon={Pencil} iconBg="bg-brand-600/15" label={t('edit')} onClick={() => openEdit(actionsTarget)} />
            <InsetRow
              icon={actionsTarget.active ? EyeOff : Eye}
              iconBg="bg-page/50"
              label={actionsTarget.active ? t('deactivate') : t('activate')}
              onClick={() => { toggleActive(actionsTarget); setActionsTarget(null); }}
            />
            <InsetRow
              icon={Trash2}
              iconBg="bg-accent-red/15"
              label={t('delete')}
              danger
              onClick={() => { setDeleteTarget(actionsTarget.id); setActionsTarget(null); }}
            />
          </InsetSection>
        )}
      </Sheet>

      <Sheet open={sheetOpen} onOpenChange={(o) => { setSheetOpen(o); if (!o) resetForm(); }} title={editingId ? t('editPerk') : t('newPerk')}>
        <div className="space-y-4 pb-2">
          {error && <div className="p-3 rounded-xl bg-accent-red/10 border border-accent-red/20 text-accent-red-ink text-xs">{error}</div>}

          <div>
            <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('sponsorName')}</label>
            <input value={sponsorName} onChange={(e) => setSponsorName(e.target.value)} className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 focus:outline-none focus:border-brand-600/50" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('titleHebrew')}</label>
              <input value={titleHe} onChange={(e) => setTitleHe(e.target.value)} dir="rtl" className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 focus:outline-none focus:border-brand-600/50" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('titleEnglish')}</label>
              <input value={titleEn} onChange={(e) => setTitleEn(e.target.value)} dir="ltr" className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 focus:outline-none focus:border-brand-600/50" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('descriptionHebrew')}</label>
              <input value={descriptionHe} onChange={(e) => setDescriptionHe(e.target.value)} dir="rtl" placeholder={t('optional')} className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('descriptionEnglish')}</label>
              <input value={descriptionEn} onChange={(e) => setDescriptionEn(e.target.value)} dir="ltr" placeholder={t('optional')} className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('discountCodeOptional')}</label>
              <input value={discountCode} onChange={(e) => setDiscountCode(e.target.value)} dir="ltr" placeholder="MADREGOT15" className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('redeemUrlOptional')}</label>
              <input value={redeemUrl} onChange={(e) => setRedeemUrl(e.target.value)} dir="ltr" placeholder="https://..." className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50" />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('visibleTo')}</label>
            <SegmentedControl<'all' | 'core_runner'>
              value={tier}
              onChange={setTier}
              options={[
                { value: 'all', label: t('tierAll') },
                { value: 'core_runner', label: t('tierCoreRunner') },
              ]}
            />
          </div>

          {!editingId && (
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-ink-700">{t('notify')}</p>
                <p className="text-xs text-ink-400 mt-0.5">{t('notifyHint')}</p>
              </div>
              <Switch checked={notify} onChange={setNotify} size="sm" ariaLabel={t('notify')} />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('perkImage')}</label>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => handleImagePick(e.target.files?.[0] || null)} />
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium text-brand-600 bg-brand-600/10 hover:bg-brand-600/20 transition-all">
                <ImagePlus className="h-4 w-4" />
                {imagePreview ? t('changeImage') : t('uploadImage')}
              </button>
              {imagePreview && (
                <div className="relative w-14 h-14 shrink-0">
                  <div className="w-14 h-14 rounded-lg overflow-hidden border border-page/50">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imagePreview} alt="" className="w-full h-full object-cover" />
                  </div>
                  <button type="button" onClick={() => handleImagePick(null)} aria-label={t('removeImage')} className="absolute -top-1 -end-1 w-8 h-8 rounded-full bg-black/70 hover:bg-black/90 flex items-center justify-center text-white transition-colors">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          </div>

          <Button className="w-full" onClick={handleSave} disabled={!canSave}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
            {saving ? t('saving') : (editingId ? t('saveChanges') : t('createPerk'))}
          </Button>
        </div>
      </Sheet>

      <ConfirmSheet
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={t('deletePerk')}
        description={t('deletePerkDesc')}
        confirmLabel={t('delete')}
        onConfirm={() => { if (deleteTarget) removePerk(deleteTarget); }}
      />
    </div>
  );
}
