'use client';

import { useState, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, X, Save, CheckCircle2 } from 'lucide-react';
import { AcademySettings as Settings, DEFAULT_ACADEMY_SETTINGS, MAX_COACH_CAPACITY } from '@/lib/academy/settings';
import { Card, Button, Spinner, LoadingBlock, Switch, SaveFailed } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { formatPace } from '@/lib/pace/format';

// Index = report.day (0 = Sunday): the order is the stored value, not a display choice.
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function AcademySettingsPanel() {
  const t = useTranslations('academySettings');
  const [s, setS] = useState<Settings>(DEFAULT_ACADEMY_SETTINGS);
  const [loading, setLoading] = useState(true);
  // Not read: no form at all. The defaults would look like the club's settings, and a save would write them over it.
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const [newTest, setNewTest] = useState('');
  const [newRecipient, setNewRecipient] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch('/api/academy/settings', { headers: await bearerHeaders(false) });
      const data = await res.json();
      if (!res.ok || !data.settings) throw new Error('settings not read');
      // Spread over the defaults: a blob saved before a field existed (coachCapacity)
      // still renders that field with its default rather than an empty input.
      setS({ ...DEFAULT_ACADEMY_SETTINGS, ...data.settings });
    } catch { setLoadFailed(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setFailed(false);
    try {
      const res = await fetch('/api/academy/settings', {
        method: 'PUT', headers: await bearerHeaders(),
        body: JSON.stringify({ settings: s }),
      });
      if (res.ok) { setSaved(true); setTimeout(() => setSaved(false), 2500); }
      else setFailed(true);
    } catch { setFailed(true); } finally { setSaving(false); }
  };

  if (loading) return <LoadingBlock />;
  if (loadFailed) {
    return (
      <div className="space-y-4 max-w-2xl" dir="rtl" role="alert">
        <p className="text-sm text-ink-700">{t('loadFailed')}</p>
        <Button onClick={() => void load()}>{t('retry')}</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl" dir="rtl">
      {/* Tests */}
      <Section title={t('testsTitle')} desc={t('testsDesc')}>
        <div className="flex flex-wrap gap-2 mb-3">
          {s.tests.map(test => (
            <span key={test} className="flex items-center gap-1.5 bg-page/60 rounded-lg ps-3 pe-2 py-1.5 text-sm text-ink-700">
              {test}
              {/* A bare 14px icon is a 12×12 tap target. The halo takes it to 44
                  without moving the chip: these sit in a wrapping row, so growing
                  the box itself would re-flow the whole list. */}
              <button onClick={() => setS({ ...s, tests: s.tests.filter(x => x !== test) })}
                aria-label={t('remove', { name: test })}
                className="relative text-ink-400 hover:text-accent-red active:text-accent-red after:absolute after:-inset-[15px] after:content-['']"
                disabled={s.tests.length <= 1}>
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <input value={newTest} onChange={e => setNewTest(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && newTest.trim()) { setS({ ...s, tests: [...new Set([...s.tests, newTest.trim()])] }); setNewTest(''); } }}
            aria-label={t('newTestLabel')}
            placeholder={t('newTestPlaceholder')} className="flex-1 bg-page border border-page rounded-lg px-3 h-11 text-base text-ink-700" />
          <button onClick={() => { if (newTest.trim()) { setS({ ...s, tests: [...new Set([...s.tests, newTest.trim()])] }); setNewTest(''); } }}
            className="flex items-center gap-1 px-3 min-h-[44px] rounded-lg bg-page hover:bg-ink-300/40 text-sm text-ink-700"><Plus className="h-4 w-4" /> {t('add')}</button>
        </div>
      </Section>

      {/* Coach capacity */}
      <Section title={t('capacityTitle')} desc={t('capacityDesc')}>
        <label className="flex items-center gap-3">
          <span className="text-sm text-ink-500">{t('capacityBefore')}</span>
          <input type="number" min={1} max={MAX_COACH_CAPACITY} step={1} value={s.coachCapacity}
            aria-label={t('capacityTitle')}
            onChange={e => setS({ ...s, coachCapacity: Math.min(MAX_COACH_CAPACITY, Math.max(1, Math.round(Number(e.target.value) || 1))) })}
            className="w-24 bg-page border border-page rounded-lg px-3 h-11 text-base text-ink-700 tabular-nums" />
          <span className="text-sm text-ink-500">{t('capacityAfter')}</span>
        </label>
      </Section>

      {/* Pace alerts */}
      <Section title={t('paceAlertsTitle')} desc={t('paceAlertsDesc')}>
        <div className="flex items-center gap-3">
          <Switch checked={s.paceAlerts} onChange={(v) => setS({ ...s, paceAlerts: v })} size="sm"
            ariaLabel={t('paceAlertsTitle')} />
          <span className="text-sm text-ink-500">{s.paceAlerts ? t('paceAlertsOn') : t('paceAlertsOff')}</span>
        </div>
      </Section>

      {/* Tolerances */}
      <Section title={t('tolerancesTitle')} desc={t('tolerancesDesc')}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <TolField label={t('tolPace')} value={s.tolerances.paceSec}
            onChange={v => setS({ ...s, tolerances: { ...s.tolerances, paceSec: v } })} step={1} />
          {/* The HR tolerance was gradeable from the day HR grading shipped, and only
              the code could set it — so every heart-rate session in the club was
              judged against a default nobody had agreed to. It belongs next to the
              pace tolerance because it is the same decision on the other metric. */}
          <TolField label={t('tolHr')} value={s.tolerances.hrBpm}
            onChange={v => setS({ ...s, tolerances: { ...s.tolerances, hrBpm: v } })} step={1} />
          <TolField label={t('tolDistance')} value={Math.round(s.tolerances.distance * 100)}
            onChange={v => setS({ ...s, tolerances: { ...s.tolerances, distance: v / 100 } })} step={1} />
          <TolField label={t('tolDuration')} value={Math.round(s.tolerances.duration * 100)}
            onChange={v => setS({ ...s, tolerances: { ...s.tolerances, duration: v / 100 } })} step={1} />
        </div>
        <p className="text-xs text-ink-400 mt-2">
          {t('paceExample', { tol: s.tolerances.paceSec, low: fmtPace(300 - s.tolerances.paceSec), high: fmtPace(300 + s.tolerances.paceSec) })}
          {' '}{t('hrExample', { tol: s.tolerances.hrBpm, low: 150 - s.tolerances.hrBpm, high: 150 + s.tolerances.hrBpm })}
        </p>
      </Section>

      {/* Weekly report */}
      <Section title={t('reportTitle')} desc={t('reportDesc')}>
        <label className="mb-3 flex min-h-[44px] items-center justify-between gap-3 text-sm text-ink-700">
          <span>{t('reportOn')}</span>
          <input type="checkbox" role="switch" checked={s.report.on === true} onChange={e => setS({ ...s, report: { ...s.report, on: e.target.checked } })} className="h-6 w-6 accent-ink-900" />
        </label>
        <label className="block text-xs text-ink-400 mb-1.5" htmlFor="report-day">{t('reportDay')}</label>
        {/* Safari zooms for a <select> under 16px exactly as it does for an input. */}
        <select id="report-day" value={s.report.day} onChange={e => setS({ ...s, report: { ...s.report, day: Number(e.target.value) } })}
          className="bg-page border border-page rounded-lg px-3 h-11 text-base text-ink-700 mb-3">
          {DAY_KEYS.map((d, i) => <option key={d} value={i}>{t(`days.${d}`)}</option>)}
        </select>
        <div className="flex flex-wrap gap-2 mb-2">
          {s.report.recipients.map(r => (
            <span key={r} className="flex items-center gap-1.5 bg-page/60 rounded-lg ps-3 pe-2 py-1.5 text-sm text-ink-700" dir="ltr">
              {r}
              <button onClick={() => setS({ ...s, report: { ...s.report, recipients: s.report.recipients.filter(x => x !== r) } })}
              aria-label={t('remove', { name: r })}
              className="relative text-ink-400 hover:text-accent-red active:text-accent-red after:absolute after:-inset-[15px] after:content-['']"><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
          {s.report.recipients.length === 0 && <span className="text-xs text-ink-400">{t('defaultRecipient')}</span>}
        </div>
        <div className="flex gap-2">
          <input value={newRecipient} onChange={e => setNewRecipient(e.target.value)} type="email" dir="ltr"
            aria-label={t('newRecipientLabel')}
            placeholder="coach@example.com" className="flex-1 bg-page border border-page rounded-lg px-3 h-11 text-base text-ink-700" />
          <button onClick={() => { const v = newRecipient.trim(); if (v) { setS({ ...s, report: { ...s.report, recipients: [...new Set([...s.report.recipients, v])] } }); setNewRecipient(''); } }}
            className="flex items-center gap-1 px-3 min-h-[44px] rounded-lg bg-page hover:bg-ink-300/40 text-sm text-ink-700"><Plus className="h-4 w-4" /> {t('add')}</button>
        </div>
      </Section>

      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={saving}>
          {saving ? <Spinner size={16} /> : <Save className="h-4 w-4" />} {t('save')}
        </Button>
        {saved && <span className="flex items-center gap-1.5 text-sm text-accent-900"><CheckCircle2 className="h-4 w-4" /> {t('saved')}</span>}
        {failed && <SaveFailed text={t('saveFailed')} />}
      </div>
    </div>
  );
}

function Section({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <Card variant="solid">
      <h3 className="text-sm font-bold text-ink-700">{title}</h3>
      <p className="text-xs text-ink-400 mb-4">{desc}</p>
      {children}
    </Card>
  );
}

function TolField({ label, value, onChange, step }: { label: string; value: number; onChange: (v: number) => void; step: number }) {
  return (
    // The input lives INSIDE the label, which is what ties the two together: as
    // siblings the caption was on screen but the field had no accessible name, so
    // voice control and a screen reader both got "number field" four times over.
    <label className="block">
      <span className="block text-xs text-ink-400 mb-1.5">{label}</span>
      {/* text-base and not text-sm: at 14px iOS Safari zooms the page the moment the
          field takes focus, and this is a screen of nothing but number fields. */}
      <input type="number" min={0} step={step} value={value}
        onChange={e => onChange(Math.max(0, Number(e.target.value) || 0))}
        className="w-full bg-page border border-page rounded-lg px-3 h-11 text-base text-ink-700 tabular-nums" />
    </label>
  );
}

function fmtPace(sec: number): string {
  return formatPace(sec);
}
