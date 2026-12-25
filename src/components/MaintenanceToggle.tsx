'use client';

import { useState, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Construction, X, Plus } from 'lucide-react';
import { useApi, apiHeaders } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { InsetRow } from '@/components/ui/InsetList';
import { Sheet, Switch, SaveFailed } from '@/components/ui';

// Admin control: the "under renovation" gate on/off + the allowlist of emails
// allowed during maintenance. Split into a compact inset ROW (so it can share a
// grouped card with other settings rows, like the reference design) and a
// separate ALLOWLIST card shown only when maintenance is on. Both read the same
// SWR-cached /api/maintenance, so state stays in sync from one fetch.
interface MaintenanceData { maintenance: boolean; allowlist: string[]; superUser?: boolean }

// One inset row: colored construction glyph + label + inline toggle. Uses the
// real InsetRow primitive (icon tile + label/sublabel + trailing slot) instead
// of hand-copying its classes, so this row stays in sync with the shared
// component automatically.
export function MaintenanceRow() {
  const t = useTranslations('maintenanceToggle');
  const { data, mutate } = useApi<MaintenanceData>('/api/maintenance');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const on = data?.maintenance ?? null;

  const toggle = async () => {
    if (on == null) return;
    setSaving(true);
    setFailed(false);
    // Optimistic flip in the shared cache; confirm with the server.
    mutate({ ...data, maintenance: !on, allowlist: data?.allowlist ?? [] }, false);
    try {
      const res = await fetch('/api/maintenance', {
        method: 'PUT', headers: await bearerHeaders(),
        body: JSON.stringify({ on: !on }),
      });
      const d = await res.json();
      if (res.ok) mutate({ maintenance: !!d.maintenance, allowlist: d.allowlist ?? data?.allowlist ?? [] }, false);
      else { setFailed(true); mutate(); } // revalidate → roll back
    } catch { setFailed(true); mutate(); }
    finally { setSaving(false); }
  };

  // The switch is the super user's (PUT /api/maintenance answers 403 to anyone
  // else). The settings page is reachable by URL, so the row checks for itself
  // rather than trusting the menu that hides the page (lab 2026-10-17).
  if (!data?.superUser) return null;

  return (
    <InsetRow
      icon={Construction}
      iconBg={on ? 'bg-band-3' : 'bg-ink-300'}
      label={t('label')}
      sublabel={on ? t('subOn') : t('subOff')}
      meta={failed ? <SaveFailed /> : undefined}
      trailing={<Switch checked={!!on} onChange={toggle} disabled={saving || on == null} loading={saving} activeColor="bg-accent-600" ariaLabel="Toggle maintenance mode" />}
    />
  );
}

// The allowlist editor — its own card, shown only while maintenance is on.
export function MaintenanceAllowlist() {
  const t = useTranslations('maintenanceToggle');
  const { data, mutate } = useApi<MaintenanceData>('/api/maintenance');
  const [saving, setSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [athletes, setAthletes] = useState<Array<{ name: string; email: string }>>([]);
  const on = data?.maintenance ?? false;
  const allowlist = data?.allowlist ?? [];

  useEffect(() => {
    apiHeaders().then(h => fetch('/api/admin/users', { headers: h })).then(r => r.ok ? r.json() : null).then(d => {
      if (d?.users) setAthletes(d.users.filter((u: any) => u.email).map((u: any) => ({ name: u.name || u.email, email: u.email })));
    }).catch(() => {});
  }, []);

  const [failed, setFailed] = useState(false);
  const persistAllowlist = async (next: string[]) => {
    setSaving(true);
    setFailed(false);
    mutate({ maintenance: on, allowlist: next }, false); // optimistic
    try {
      const res = await fetch('/api/maintenance', {
        method: 'PUT', headers: await bearerHeaders(),
        body: JSON.stringify({ allowlist: next }),
      });
      const d = await res.json();
      if (res.ok) mutate({ maintenance: !!d.maintenance, allowlist: d.allowlist ?? next }, false);
      else { setFailed(true); mutate(); }
    } catch { setFailed(true); mutate(); }
    finally { setSaving(false); }
  };

  if (!on || !data?.superUser) return null;

  const addEmail = (email: string) => {
    const e = email.toLowerCase().trim();
    if (!e || allowlist.includes(e)) { setPickerOpen(false); return; }
    setPickerOpen(false);
    persistAllowlist([...allowlist, e]);
  };
  const removeEmail = (e: string) => persistAllowlist(allowlist.filter(x => x !== e));

  // Athletes not already on the allowlist — the pool the picker sheet offers.
  const available = athletes.filter(a => !allowlist.includes(a.email.toLowerCase()));

  return (
    <div className="mb-5 rounded-2xl border border-band-3/30 bg-band-3/10 p-4">
      <p className="text-xs font-semibold text-ink-500 mb-2" dir="rtl">
        {t('allowlistTitle')} {allowlist.length > 0 && `(${allowlist.length})`}
      </p>
      {failed && <SaveFailed className="mb-2" />}
      <div className="flex flex-col gap-1.5 mb-2">
        {allowlist.length === 0 && <span className="text-xs text-band-3-ink" dir="rtl">{t('emptyWarning')}</span>}
        {allowlist.map(e => {
          const u = athletes.find(a => a.email.toLowerCase() === e);
          return (
            <div key={e} className="flex items-center gap-2 bg-page/40 rounded-lg px-2.5 py-1.5 min-w-0">
              <span className="text-sm text-ink-700 flex-1 min-w-0 truncate">{u ? u.name : e}{u && <span className="text-ink-400 text-xs"> · {e}</span>}</span>
              {/* Padded hit-area (p-2.5 -m-2.5): visually unchanged 16px icon,
                  but the tappable region grows to the 44px minimum. */}
              <button onClick={() => removeEmail(e)} className="p-2.5 -m-2.5 text-ink-400 hover:text-accent-red active:text-accent-red shrink-0" aria-label={`Remove ${e}`}><X className="w-4 h-4" /></button>
            </div>
          );
        })}
      </div>

      {/* Bottom-sheet athlete picker — replaces the raw <select> (native
          browser dropdown chrome) with tappable InsetRows. */}
      <button
        onClick={() => setPickerOpen(true)}
        disabled={saving || available.length === 0}
        className="inline-flex items-center gap-1 min-h-[44px] bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-sm font-semibold px-3 rounded-lg"
      >
        <Plus className="w-4 h-4" /> {t('add')}
      </button>

      <Sheet open={pickerOpen} onOpenChange={setPickerOpen} title={t('pickUser')}>
        <div className="rounded-2xl bg-page/40 overflow-hidden divide-y divide-page/50">
          {available.map(a => (
            <InsetRow key={a.email} label={a.name} sublabel={a.email} onClick={() => addEmail(a.email)} />
          ))}
          {available.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-ink-400" dir="rtl">{t('noMoreUsers')}</p>
          )}
        </div>
      </Sheet>
    </div>
  );
}
