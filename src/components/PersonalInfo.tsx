'use client';

import { useState, useEffect } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { InsetSection, InsetRow } from '@/components/ui/InsetList';
import { Sheet, Button, SegmentedControl, Skeleton, Switch } from '@/components/ui';
import { apiHeaders } from '@/lib/api';
import { EU_SHOE_SIZES } from '@/lib/shoe-catalog';
import { CLOTHING_SIZES, SOCK_SIZES, type ClothingSize, type SockSize } from '@/lib/kit-sizes';
import { type NameProblem, nameProblem, normalizeDisplayName } from '@/lib/names/latin';

// EU running-shoe sizing, half-size steps — a free-text field let people type
// anything (US/UK/cm mixed in), so this is a fixed picklist instead. The range
// (36–50, extended from 46 after a member had no size to pick) and the reasoning
// live in lib/shoe-catalog.ts, where a test holds the bounds.
const SHOE_SIZES = EU_SHOE_SIZES;

interface PersonalInfoData {
  name: string;
  birthDate: string | null;
  gender: 'male' | 'female' | null;
  shoeSize: string | null;
  shirtSize: ClothingSize | null;
  pantsSize: ClothingSize | null;
  tightsSize: ClothingSize | null;
  socksSize: SockSize | null;
  phone: string | null;
  discoverable: boolean;
  /** Migration 155; optional so a row without the columns still round-trips. */
  heightCm?: number | null;
  weightKg?: number | null;
}

type EditField =
  | 'name' | 'birthDate' | 'gender' | 'shoeSize'
  | 'shirtSize' | 'pantsSize' | 'tightsSize' | 'socksSize'
  | 'phone' | 'height' | 'weight' | null;

// Athlete self-service personal info (name / birth date / gender / shoe size /
// the four kit sizes / phone) — Settings detail screen. shirtSize/phone were already
// collected for Academy registrants (academy_intake JSON + a promoted phone
// column) but had no self-service path for regular club members — same
// fields, same InsetSection + drill-in-Sheet pattern as everything else here.
// Saves via PUT /api/athletes/me, which gates the `id` it is given on
// requireCallerForAthlete (self-or-staff, resolved from the verified session)
// — so staff can edit a member here too, not just the athlete themself.
/** Fields a deep link (`?focus=`) may open straight away — the setup checklist's missing ones. */
export const PERSONAL_FOCUS_FIELDS = ['name', 'birthDate', 'gender', 'shoeSize', 'shirtSize', 'pantsSize', 'tightsSize', 'socksSize', 'phone', 'height', 'weight'] as const;

export function PersonalInfo({ athleteId, focusField }: { athleteId: string; focusField?: string | null }) {
  const t = useTranslations('settings');
  const [initial, setInitial] = useState<PersonalInfoData | null>(null);
  const [name, setName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [gender, setGender] = useState<'male' | 'female' | null>(null);
  const [shoeSize, setShoeSize] = useState('');
  const [shirtSize, setShirtSize] = useState<ClothingSize | null>(null);
  const [pantsSize, setPantsSize] = useState<ClothingSize | null>(null);
  const [tightsSize, setTightsSize] = useState<ClothingSize | null>(null);
  const [socksSize, setSocksSize] = useState<SockSize | null>(null);
  const [phone, setPhone] = useState('');
  const [discoverable, setDiscoverable] = useState(true);
  // Height and weight (migration 155): typed as text, saved as numbers.
  const [height, setHeight] = useState('');
  const [weight, setWeight] = useState('');
  // Migration 147 — its own PUT, so it never rides the whole-form snapshot.
  const [hrTracePublic, setHrTracePublic] = useState(true);
  const [hrTraceAvailable, setHrTraceAvailable] = useState(false);
  const [hrTraceSaving, setHrTraceSaving] = useState(false);
  const [hrTraceError, setHrTraceError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [editField, setEditField] = useState<EditField>(null);
  const [nameError, setNameError] = useState<NameProblem | null>(null);

  useEffect(() => {
    if (!athleteId) return;
    apiHeaders()
      .then(headers => fetch(`/api/athletes/me?id=${athleteId}`, { headers }))
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        const a = data?.athlete;
        const info: PersonalInfoData = {
          name: a?.name || '',
          birthDate: a?.birthDate || null,
          gender: a?.gender || null,
          shoeSize: a?.shoeSize || null,
          shirtSize: a?.shirtSize || null,
          pantsSize: a?.pantsSize || null,
          tightsSize: a?.tightsSize || null,
          socksSize: a?.socksSize || null,
          phone: a?.phone || null,
          discoverable: a?.discoverable ?? true,
          heightCm: a?.heightCm ?? null,
          weightKg: a?.weightKg ?? null,
        };
        setInitial(info);
        setName(info.name);
        setBirthDate(info.birthDate || '');
        setGender(info.gender);
        setShoeSize(info.shoeSize || '');
        setShirtSize(info.shirtSize);
        setPantsSize(info.pantsSize);
        setTightsSize(info.tightsSize);
        setSocksSize(info.socksSize);
        setPhone(info.phone || '');
        setDiscoverable(info.discoverable);
        setHeight(info.heightCm != null ? String(info.heightCm) : '');
        setWeight(info.weightKg != null ? String(info.weightKg) : '');
        setHrTracePublic(a?.hrTracePublic ?? true);
        setHrTraceAvailable(typeof a?.hrTracePublic === 'boolean');
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [athleteId]);

  // Deep link from the setup checklist (`?focus=<field>`): once the values are in, bring the
  // missing field's row into view and open its editor — the member lands ON the step, not on
  // a list they have to scan for the empty one. Once per mount, so closing the editor sticks.
  const [focusDone, setFocusDone] = useState(false);
  useEffect(() => {
    if (focusDone || !initial || !focusField) return;
    if (!(PERSONAL_FOCUS_FIELDS as readonly string[]).includes(focusField)) return;
    setFocusDone(true);
    document.getElementById(`pi-${focusField}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setEditField(focusField as EditField);
  }, [initial, focusField, focusDone]);

  // Persists a full snapshot (all fields travel together in one PUT) — called
  // from each field's own edit sheet once the user commits that field's
  // change. `name` also propagates to localStorage since the greeting/avatar
  // initials elsewhere in the app read it from there, not from a live fetch.
  const persist = async (data: PersonalInfoData) => {
    if (!athleteId) return;
    setSaving(true);
    setSaved(false);
    try {
      const res = await fetch('/api/athletes/me', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ id: athleteId, ...data }),
      });
      if (res.ok) {
        setInitial(data);
        setName(data.name);
        setBirthDate(data.birthDate || '');
        setGender(data.gender);
        setShoeSize(data.shoeSize || '');
        setShirtSize(data.shirtSize);
        setPantsSize(data.pantsSize);
        setTightsSize(data.tightsSize);
        setSocksSize(data.socksSize);
        setPhone(data.phone || '');
        setDiscoverable(data.discoverable);
        try { localStorage.setItem('athlete_name', data.name); } catch { /* ignore */ }
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      }
    } catch {
      // ignore — the field keeps the attempted value, user can retry
    } finally {
      setSaving(false);
    }
  };

  const persistHrTrace = async (v: boolean) => {
    if (!athleteId) return;
    setHrTracePublic(v);
    setHrTraceSaving(true);
    setHrTraceError(false);
    try {
      const res = await fetch('/api/athletes/me', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ id: athleteId, hrTracePublic: v }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch {
      // Put the switch back: a toggle that reads "off" while the club still sees the
      // line is worse than one that visibly didn't move.
      setHrTracePublic(!v);
      setHrTraceError(true);
    } finally {
      setHrTraceSaving(false);
    }
  };

  // Every field travels together in one PUT — this builds that snapshot from
  // current state plus a single override, so each sheet only needs to name
  // what it's actually changing.
  const snapshot = (override: Partial<PersonalInfoData>): PersonalInfoData => ({
    name, birthDate: birthDate || null, gender, shoeSize: shoeSize.trim() || null,
    shirtSize, pantsSize, tightsSize, socksSize,
    phone: phone.trim() || null, discoverable,
    heightCm: height.trim() ? Number(height) : null,
    weightKg: weight.trim() ? Number(weight.replace(',', '.')) : null,
    ...override,
  });

  // field ⇄ current value ⇄ its option list ⇄ the snapshot override to save.
  // `apply` casts at the one point where a picked string becomes a typed size: the
  // options come from the same constants as the API's validation and the column
  // CHECK (see lib/kit-sizes.ts), so the cast cannot widen what reaches the DB.
  const KIT_ROWS: Array<{
    field: 'shirtSize' | 'pantsSize' | 'tightsSize' | 'socksSize';
    value: string | null;
    options: readonly string[];
    apply: (v: string) => Partial<PersonalInfoData>;
  }> = [
    { field: 'shirtSize', value: shirtSize, options: CLOTHING_SIZES, apply: v => ({ shirtSize: v as ClothingSize }) },
    { field: 'pantsSize', value: pantsSize, options: CLOTHING_SIZES, apply: v => ({ pantsSize: v as ClothingSize }) },
    { field: 'tightsSize', value: tightsSize, options: CLOTHING_SIZES, apply: v => ({ tightsSize: v as ClothingSize }) },
    { field: 'socksSize', value: socksSize, options: SOCK_SIZES, apply: v => ({ socksSize: v as SockSize }) },
  ];

  if (loading) {
    return (
      <InsetSection header={t('personalInfo')}>
        {/* One skeleton per row below: name, birth date, gender, shoe size, four
            kit sizes, phone. */}
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => (
          <div key={i} className="flex items-center gap-3 px-4 py-3 min-h-[52px]">
            <Skeleton className="h-7 w-7 rounded-md shrink-0" />
            <Skeleton className="h-4 flex-1" />
          </div>
        ))}
      </InsetSection>
    );
  }

  const genderLabel = gender ? t(gender === 'male' ? 'genderMale' : 'genderFemale') : undefined;
  const notSet = t('notSet');

  return (
    <div>
      <InsetSection header={t('personalInfo')}>
        <InsetRow
          label={t('fullName')}
          value={name || undefined}
          valueSuccess={!!name}
          onClick={() => setEditField('name')}
          id="pi-name"
        />
        <InsetRow
          label={t('birthDate')}
          value={birthDate || notSet}
          valueMuted={!birthDate}
          valueSuccess={!!birthDate}
          onClick={() => setEditField('birthDate')}
          id="pi-birthDate"
        />
        <InsetRow
          label={t('gender')}
          value={genderLabel || notSet}
          valueMuted={!genderLabel}
          valueSuccess={!!genderLabel}
          onClick={() => setEditField('gender')}
          id="pi-gender"
        />
        <InsetRow
          label={t('height')}
          value={height ? `${height} ${t('unitCm')}` : notSet}
          valueMuted={!height}
          valueSuccess={!!height}
          onClick={() => setEditField('height')}
          id="pi-height"
        />
        <InsetRow
          label={t('weight')}
          value={weight ? `${weight} ${t('unitKg')}` : notSet}
          valueMuted={!weight}
          valueSuccess={!!weight}
          onClick={() => setEditField('weight')}
          id="pi-weight"
        />
        <InsetRow
          label={t('shoeSize')}
          value={shoeSize || notSet}
          valueMuted={!shoeSize}
          valueSuccess={!!shoeSize}
          onClick={() => setEditField('shoeSize')}
          id="pi-shoeSize"
        />
        {/* The four kit sizes, one row each. Rendered from KIT_ROWS rather than
            written out four times: they are the same row with a different list, and
            the club orders all four together. */}
        {KIT_ROWS.map(({ field, value }) => (
          <InsetRow
            key={field}
            label={t(field)}
            value={value || notSet}
            valueMuted={!value}
            valueSuccess={!!value}
            onClick={() => setEditField(field)}
            id={`pi-${field}`}
          />
        ))}
        <InsetRow
          label={t('phone')}
          value={phone || notSet}
          valueSuccess={!!phone}
          valueMuted={!phone}
          onClick={() => setEditField('phone')}
          id="pi-phone"
        />
      </InsetSection>

      {/* Privacy — only controls the Member Discovery browse/search list;
          teammates who already know you (feed, leaderboards, direct follow)
          are unaffected, matching that feature's own stated scope. */}
      <InsetSection header={t('privacy')}>
        <InsetRow
          label={t('discoverable')}
          sublabel={t('discoverableHint')}
          // Two lines: the hint is the whole scope of the switch, and at one line
          // it was cut before it said what stays visible.
          sublabelClamp
          trailing={
            <Switch
              checked={discoverable}
              onChange={(v) => { setDiscoverable(v); persist(snapshot({ discoverable: v })); }}
              disabled={saving}
              loading={saving}
              ariaLabel={t('discoverable')}
            />
          }
        />
        {hrTraceAvailable && <InsetRow
          label={t('hrTracePublic')}
          sublabel={hrTraceError ? t('hrTracePublicError') : t('hrTracePublicHint')}
          sublabelClamp
          trailing={
            <Switch
              checked={hrTracePublic}
              onChange={persistHrTrace}
              disabled={hrTraceSaving}
              loading={hrTraceSaving}
              ariaLabel={t('hrTracePublic')}
            />
          }
        />}
      </InsetSection>

      {saved && (
        <p className="flex items-center gap-1.5 text-accent-900 px-1 -mt-2 mb-2">
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span className="text-xs font-medium">{t('saved')}</span>
        </p>
      )}

      {/* Name edit sheet — shown everywhere else in the app (greeting, feed,
          leaderboards), so it can't be saved empty, and it is the key matching a
          Strava profile to this row, so it can't be saved in Hebrew either. */}
      <Sheet open={editField === 'name'} onOpenChange={o => !o && setEditField(null)} title={t('fullName')}>
        <input aria-label={t('fullNamePlaceholder')}
          type="text"
          value={name}
          onChange={e => { setName(e.target.value); setNameError(null); }}
          placeholder={t('fullNamePlaceholder')}
          className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50 mb-2"
        />
        {nameError && (
          <p className="text-xs text-accent-red mb-2">
            {t(nameError === 'not-latin' ? 'nameEnglishOnly' : 'nameRequired')}
          </p>
        )}
        <Button
          className="w-full mt-2"
          disabled={saving}
          onClick={() => {
            // Latin-only, and refused here rather than by the PUT: persist()
            // ignores a non-ok response, so a server rejection would read as
            // nothing having happened at all. See src/lib/names/latin.ts.
            const problem = nameProblem(name);
            if (problem) { setNameError(problem); return; }
            persist(snapshot({ name: normalizeDisplayName(name) }));
            setEditField(null);
          }}
        >
          {t('saveChanges')}
        </Button>
      </Sheet>

      {/* Birth date edit sheet */}
      <Sheet open={editField === 'birthDate'} onOpenChange={o => !o && setEditField(null)} title={t('birthDate')}>
        <input
          type="date"
          value={birthDate}
          onChange={e => setBirthDate(e.target.value)}
          className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50 [color-scheme:dark] mb-4"
        />
        <Button className="w-full" disabled={saving} onClick={() => { persist(snapshot({})); setEditField(null); }}>
          {t('saveChanges')}
        </Button>
      </Sheet>

      {/* Height and weight (migration 155): a number each, saved with the rest. */}
      {(['height', 'weight'] as const).map((field) => (
        <Sheet key={field} open={editField === field} onOpenChange={o => !o && setEditField(null)} title={t(field)}>
          <div className="mb-4 flex items-center gap-2">
            <input
              type="text"
              inputMode={field === 'height' ? 'numeric' : 'decimal'}
              value={field === 'height' ? height : weight}
              onChange={e => (field === 'height' ? setHeight : setWeight)(e.target.value.replace(/[^\d.,]/g, ''))}
              placeholder={field === 'height' ? '175' : '70'}
              dir="ltr"
              className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-[16px] text-ink-700 placeholder-ink-400 text-end focus:outline-none focus:border-brand-600/50"
            />
            <span className="shrink-0 text-sm font-bold text-ink-400">{field === 'height' ? t('unitCm') : t('unitKg')}</span>
          </div>
          <Button className="w-full" disabled={saving} onClick={() => { persist(snapshot({})); setEditField(null); }}>
            {t('saveChanges')}
          </Button>
        </Sheet>
      ))}

      {/* Gender edit sheet — a two-option exclusive choice, so selecting a
          segment saves and closes immediately (no extra "Save" tap needed). */}
      <Sheet open={editField === 'gender'} onOpenChange={o => !o && setEditField(null)} title={t('gender')}>
        <SegmentedControl<'male' | 'female'>
          value={gender}
          onChange={(g) => { persist(snapshot({ gender: g })); setEditField(null); }}
          options={[
            { value: 'male', label: t('genderMale'), activeBg: 'bg-band-2' },
            { value: 'female', label: t('genderFemale'), activeBg: 'bg-accent-red' },
          ]}
        />
      </Sheet>

      {/* Shoe size edit sheet — fixed EU picklist (was free text), same
          instant-save-on-tap pattern as gender/shirt size. Scrollable since
          21 half-size options don't fit a SegmentedControl row. */}
      <Sheet open={editField === 'shoeSize'} onOpenChange={o => !o && setEditField(null)} title={t('shoeSize')}>
        <div className="max-h-[50vh] overflow-y-auto -mx-1 px-1">
          <InsetSection>
            {SHOE_SIZES.map(size => {
              const isSelected = shoeSize === size;
              return (
                <InsetRow
                  key={size}
                  label={size}
                  onClick={() => { setShoeSize(size); persist(snapshot({ shoeSize: size })); setEditField(null); }}
                  trailing={isSelected ? <CheckCircle2 className="h-5 w-5 text-brand-600" /> : undefined}
                />
              );
            })}
          </InsetSection>
        </div>
      </Sheet>

      {/* Kit size edit sheets — fixed sets, same instant-save-on-tap pattern as
          gender. Socks carry four EU shoe spans, not XS–XXL, which is why each row
          brings its own option list. */}
      {KIT_ROWS.map(({ field, value, options, apply }) => (
        <Sheet key={field} open={editField === field} onOpenChange={o => !o && setEditField(null)} title={t(field)}>
          <SegmentedControl<string>
            value={value}
            onChange={(s) => { persist(snapshot(apply(s))); setEditField(null); }}
            options={options.map(o => ({ value: o as string, label: o }))}
          />
        </Sheet>
      ))}

      {/* Phone edit sheet */}
      <Sheet open={editField === 'phone'} onOpenChange={o => !o && setEditField(null)} title={t('phone')}>
        <input aria-label={t('phonePlaceholder')}
          type="tel"
          value={phone}
          onChange={e => setPhone(e.target.value)}
          placeholder={t('phonePlaceholder')}
          dir="ltr"
          className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 text-end focus:outline-none focus:border-brand-600/50 mb-4"
        />
        <Button className="w-full" disabled={saving} onClick={() => { persist(snapshot({})); setEditField(null); }}>
          {t('saveChanges')}
        </Button>
      </Sheet>
    </div>
  );
}
