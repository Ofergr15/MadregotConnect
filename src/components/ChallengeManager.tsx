'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Trophy, Loader2, Plus, Pencil, Trash2 } from 'lucide-react';
import { useTranslations, useLocale } from 'next-intl';
import { pickLocalized } from '@/lib/badges/localize';
import { cn } from '@/lib/utils';
import { Sheet, SegmentedControl, Button, LoadingBlock, EmptyState, ConfirmSheet, Switch } from '@/components/ui';
import { InsetSection, InsetRow } from '@/components/ui/InsetList';
import { authedFetch } from '@/lib/auth/authed-fetch';
import { REQUEST_TIMEOUT_MS } from '@/lib/api';
import { saveOrFind } from '@/lib/http/save-or-find';

interface Challenge {
  id: string;
  nameHe: string;
  nameEn: string;
  descriptionHe: string | null;
  descriptionEn: string | null;
  metric: 'distance_km' | 'workout_count' | 'elevation_m';
  targetValue: number;
  scope: 'individual' | 'group';
  startDate: string;
  endDate: string;
  active: boolean;
  icon: string;
  iconUrl: string | null;
}

type Metric = 'distance_km' | 'workout_count' | 'elevation_m';
type Scope = 'individual' | 'group';

function metricLabel(c: Challenge, t: (key: string, v?: Record<string, number>) => string): string {
  const key = c.metric === 'distance_km' ? 'metricKm' : c.metric === 'elevation_m' ? 'metricMeters' : 'metricWorkoutsCount';
  return t(key, { value: c.targetValue });
}

/**
 * Settings > Management > Challenge Manager detail screen (roadmap #13,
 * Phase 4). Shows the full challenge history (read-only list, including
 * ended ones — the athlete-facing GET /api/challenges only shows currently
 * active ones) and a "+ New Challenge" form. Creating a challenge also
 * creates its underlying badge (rule_type='challenge_completed') server-side
 * — see POST /api/admin/challenges — so this form needs no separate "pick a
 * badge" step.
 */
export function ChallengeManager() {
  const t = useTranslations('challengeManager');
  const tPublish = useTranslations('publish'); // the one "no answer" sentence
  /** A new one whose save got no answer may be there: it is looked for, now and before a second press. */
  const adding = useRef(saveOrFind<Challenge>());
  const locale = useLocale();
  const [challenges, setChallenges] = useState<Challenge[]>([]);
  const [loading, setLoading] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [nameHe, setNameHe] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [descriptionHe, setDescriptionHe] = useState('');
  const [descriptionEn, setDescriptionEn] = useState('');
  const [metric, setMetric] = useState<Metric>('distance_km');
  const [targetValue, setTargetValue] = useState('');
  const [scope, setScope] = useState<Scope>('individual');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [activeState, setActiveState] = useState(true);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Challenge | null>(null);
  const [actionsTarget, setActionsTarget] = useState<Challenge | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);

  /**
   * The list, plus a reason when there isn't one.
   *
   * This used to swallow every failure into an empty array, which made three
   * different situations render as "no challenges yet": nothing created, no
   * staff access, and the `challenges` table not existing because migration 062
   * was never run by hand. Only the first of those is fixed by using the form.
   */
  const fetchChallenges = useCallback((quietly = false) => {
    if (!quietly) setLoading(true);
    setLoadError(null);
    authedFetch('/api/admin/challenges')
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.message || data.error || t('loadError'));
        setChallenges(data.challenges || []);
        setSetupRequired(!!data.setupRequired);
      })
      .catch((err: unknown) => setLoadError((err as Error).message || t('loadError')))
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => { fetchChallenges(); }, [fetchChallenges]);

  const resetForm = () => {
    setEditingId(null);
    setNameHe('');
    setNameEn('');
    setDescriptionHe('');
    setDescriptionEn('');
    setMetric('distance_km');
    setTargetValue('');
    setScope('individual');
    setStartDate('');
    setEndDate('');
    setActiveState(true);
    setError(null);
  };

  const openNew = () => {
    resetForm();
    setSheetOpen(true);
  };

  const openEdit = (challenge: Challenge) => {
    setEditingId(challenge.id);
    setNameHe(challenge.nameHe);
    setNameEn(challenge.nameEn);
    setDescriptionHe(challenge.descriptionHe || '');
    setDescriptionEn(challenge.descriptionEn || '');
    setMetric(challenge.metric);
    setTargetValue(String(challenge.targetValue));
    setScope(challenge.scope);
    setStartDate(challenge.startDate);
    setEndDate(challenge.endDate);
    setActiveState(challenge.active);
    setError(null);
    setSheetOpen(true);
  };

  const canSave =
    nameHe.trim().length > 0 &&
    nameEn.trim().length > 0 &&
    Number(targetValue) > 0 &&
    !!startDate &&
    !!endDate &&
    endDate >= startDate &&
    !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        nameHe: nameHe.trim(),
        nameEn: nameEn.trim(),
        descriptionHe: descriptionHe.trim() || undefined,
        descriptionEn: descriptionEn.trim() || undefined,
        metric,
        targetValue: Number(targetValue),
        scope,
        startDate,
        endDate,
        ...(editingId ? { active: activeState } : {}),
      };
      const init = { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
      if (editingId) {
        const res = await authedFetch(`/api/admin/challenges/${editingId}`, { method: 'PATCH', ...init });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || data.error || t('updateError'));
      } else {
        const known = new Set(challenges.map((x) => x.id));
        const saved = await adding.current.save({
          key: JSON.stringify(payload),
          send: () => authedFetch('/api/admin/challenges', { method: 'POST', ...init }),
          find: async () => {
            const res = await authedFetch('/api/admin/challenges', { cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
            if (!res.ok) throw new Error(String(res.status));
            const now = ((await res.json()) as { challenges: Challenge[] }).challenges;
            return now.find((x) => !known.has(x.id) && x.nameHe === payload.nameHe && x.nameEn === payload.nameEn && (x.descriptionHe ?? undefined) === payload.descriptionHe
              && (x.descriptionEn ?? undefined) === payload.descriptionEn
              && x.metric === metric && Number(x.targetValue) === payload.targetValue && x.scope === scope && x.startDate === startDate && x.endDate === endDate);
          },
        });
        if (saved.state === 'unclear') { setError(tPublish('noAnswer')); fetchChallenges(true); return; }
        if (saved.state === 'refused') throw new Error(saved.body.message || saved.body.error || t('createError'));
      }

      setSheetOpen(false);
      resetForm();
      fetchChallenges();
    } catch (err: unknown) {
      setError((err as Error).message || (editingId ? t('updateError') : t('createError')));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setDeleteError(null);
    try {
      const res = await authedFetch(`/api/admin/challenges/${target.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || t('deleteError'));
      fetchChallenges();
    } catch (err: unknown) {
      setDeleteError((err as Error).message || t('deleteError'));
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-ink-700">{t('existingChallenges')}</h2>
        <Button onClick={openNew}>
          <Plus className="h-4 w-4" />
          {t('newChallenge')}
        </Button>
      </div>

      {deleteError && (
        <div className="mb-3 p-3 rounded-xl bg-accent-red/10 border border-accent-red/20 text-accent-red-ink text-xs">{deleteError}</div>
      )}

      {loadError && (
        <div className="mb-3 p-3 rounded-xl bg-accent-red/10 border border-accent-red/20 text-accent-red-ink text-xs" dir="auto">{loadError}</div>
      )}

      {/* Not an error — the table simply isn't in the database yet. Amber, not
          red, and it says what to do about it. */}
      {setupRequired && (
        <div className="mb-3 p-3 rounded-xl bg-band-3/10 border border-band-3/20 text-band-3-ink text-xs" dir="auto">{t('setupRequired')}</div>
      )}

      {loading ? (
        <LoadingBlock />
      ) : challenges.length === 0 ? (
        <EmptyState icon={Trophy} title={t('noChallenges')} />
      ) : (
        <InsetSection>
          {/* The row opens an Edit / Delete sheet, as the perks list does. The two
              inline icon buttons were 36px, and with the status chip beside them they
              left the title 117-133px on a 375 phone, so every name was cut. */}
          {challenges.map((c) => (
            <InsetRow
              key={c.id}
              label={pickLocalized(c.nameHe, c.nameEn, locale)}
              labelClamp
              sublabel={`${metricLabel(c, t as (key: string, v?: Record<string, number>) => string)} · ${c.startDate} → ${c.endDate}`}
              sublabelClamp
              onClick={() => setActionsTarget(c)}
              meta={
                <span className={cn('text-2xs font-bold px-2 py-0.5 rounded-full', c.active ? 'bg-accent-600/15 text-accent-900' : 'bg-page text-ink-400')}>
                  {c.active ? t('active') : t('inactive')}
                </span>
              }
              trailing={
                <div className="w-9 h-9 shrink-0 rounded-full bg-page/60 border border-page/50 flex items-center justify-center overflow-hidden">
                  {c.iconUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.iconUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-base">{c.icon}</span>
                  )}
                </div>
              }
            />
          ))}
        </InsetSection>
      )}

      <Sheet open={!!actionsTarget} onOpenChange={(o) => !o && setActionsTarget(null)} title={actionsTarget ? pickLocalized(actionsTarget.nameHe, actionsTarget.nameEn, locale) : ''}>
        {actionsTarget && (
          <InsetSection>
            <InsetRow icon={Pencil} iconBg="bg-brand-600/15" label={t('edit')} onClick={() => { const target = actionsTarget; setActionsTarget(null); openEdit(target); }} />
            <InsetRow
              icon={Trash2}
              iconBg="bg-accent-red/15"
              label={t('delete')}
              danger
              onClick={() => { setDeleteTarget(actionsTarget); setActionsTarget(null); }}
            />
          </InsetSection>
        )}
      </Sheet>

      <Sheet open={sheetOpen} onOpenChange={(o) => { setSheetOpen(o); if (!o) resetForm(); }} title={editingId ? t('editChallenge') : t('newChallenge')}>
        <div className="space-y-4 pb-2">
          {error && (
            <div className="p-3 rounded-xl bg-accent-red/10 border border-accent-red/20 text-accent-red-ink text-xs">{error}</div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('nameHebrew')}</label>
              <input
                value={nameHe}
                onChange={(e) => setNameHe(e.target.value)}
                dir="rtl"
                className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('nameEnglish')}</label>
              <input
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                dir="ltr"
                className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('descriptionHebrew')}</label>
              <input
                value={descriptionHe}
                onChange={(e) => setDescriptionHe(e.target.value)}
                dir="rtl"
                placeholder={t('optional')}
                className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('descriptionEnglish')}</label>
              <input
                value={descriptionEn}
                onChange={(e) => setDescriptionEn(e.target.value)}
                dir="ltr"
                placeholder={t('optional')}
                className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('metric')}</label>
            <SegmentedControl<Metric>
              value={metric}
              onChange={setMetric}
              options={[
                { value: 'distance_km', label: t('metricDistance') },
                { value: 'workout_count', label: t('metricWorkouts') },
                { value: 'elevation_m', label: t('metricElevation') },
              ]}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-400 mb-1.5">
              {t('targetValue')} ({metric === 'distance_km' ? 'km' : metric === 'elevation_m' ? 'm' : t('metricWorkouts')})
            </label>
            <input
              type="number"
              min={0}
              step="any"
              inputMode="decimal"
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
              placeholder="100"
              className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('scope')}</label>
            <SegmentedControl<Scope>
              value={scope}
              onChange={setScope}
              options={[
                { value: 'individual', label: t('scopeIndividual') },
                { value: 'group', label: t('scopeGroup') },
              ]}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('startDate')}</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 [color-scheme:dark] focus:outline-none focus:border-brand-600/50"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink-400 mb-1.5">{t('endDate')}</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 [color-scheme:dark] focus:outline-none focus:border-brand-600/50"
              />
            </div>
          </div>

          {editingId && (
            <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-page/50 border border-page/50">
              <span className="text-sm font-medium text-ink-700">{activeState ? t('active') : t('inactive')}</span>
              <Switch checked={activeState} onChange={(v) => setActiveState(v)} size="sm" />
            </div>
          )}

          <Button className="w-full" onClick={handleSave} disabled={!canSave}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trophy className="h-4 w-4" />}
            {saving ? (editingId ? t('updating') : t('creating')) : (editingId ? t('saveChanges') : t('createChallenge'))}
          </Button>
        </div>
      </Sheet>

      <ConfirmSheet
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={t('deleteChallenge')}
        description={t('deleteChallengeDesc')}
        confirmLabel={t('delete')}
        onConfirm={handleDelete}
      />
    </div>
  );
}
