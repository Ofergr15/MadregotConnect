'use client';

import { useFirstJanAsk } from '@/components/FirstJanAsk';
import { useFeature } from '@/lib/features/use-feature';
import { useCallback, useState, useEffect, useRef } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { InsetSection, InsetRow } from '@/components/ui/InsetList';
import { Sheet, Button, SegmentedControl, Skeleton, Switch, SaveFailed, LoadError } from '@/components/ui';
import { apiHeaders } from '@/lib/api';
import { EU_SHOE_SIZES } from '@/lib/shoe-catalog';
import { CLOTHING_SIZES, SOCK_SIZES, type ClothingSize, type SockSize } from '@/lib/kit-sizes';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';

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
type SavedField = NonNullable<EditField> | 'discoverable';
type StoredAnswer = Partial<PersonalInfoData> & { hrTracePublic?: boolean | null };

/** The stored details as the form holds them, out of GET /api/athletes/me. */
function infoOf(a: Partial<PersonalInfoData>): PersonalInfoData {
  return {
    name: a.name || '',
    birthDate: a.birthDate || null,
    gender: a.gender || null,
    shoeSize: a.shoeSize || null,
    shirtSize: a.shirtSize || null,
    pantsSize: a.pantsSize || null,
    tightsSize: a.tightsSize || null,
    socksSize: a.socksSize || null,
    phone: a.phone || null,
    discoverable: a.discoverable ?? true,
    heightCm: a.heightCm ?? null,
    weightKg: a.weightKg ?? null,
  };
}

/** How long a read after a lost answer may take, and how long the server gets to finish a save it may still be writing. */
const READ_LIMIT_MS = 10_000, LATE_SAVE_MS = 2_000;

/** What was typed as a number the server keeps: null = cleared, undefined = out of range (the server drops it and answers 200). */
function measure(raw: string, lo: number, hi: number, decimals: 0 | 1): number | null | undefined {
  if (!raw.trim()) return null;
  const n = Number(Number(raw.trim().replace(',', '.')).toFixed(decimals));
  return n >= lo && n <= hi ? n : undefined;
}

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
  const tCheck = useTranslations('profile');
  const tRetry = useTranslations('loadError');
  const firstJan = useFirstJanAsk(useFeature('birth_date_first_jan_check'));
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
  /** It could not be read: the row says so and reads again, in place of a switch on a value nobody knows. */
  const [hrTraceUnread, setHrTraceUnread] = useState(false);
  const [hrTraceSaving, setHrTraceSaving] = useState(false);
  const [hrTraceError, setHrTraceError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [editField, setEditField] = useState<EditField>(null);
  /** The field whose save did not go through, with the reason when it is known. */
  const [failed, setFailed] = useState<{ field: SavedField; why?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Fields whose save got no clear answer and could not be read again either: what is stored is not known. */
  const [unknown, setUnknown] = useState<SavedField[]>([]);
  /** Fields whose last save got no clear answer: the next one is sent even when it looks like what is stored. */
  const resend = useRef(new Set<SavedField>());
  /** Fields typed in since their own save began, or since they were filled. */
  const touched = useRef(new Set<SavedField>());
  const openField = useRef<EditField>(null);
  openField.current = editField;

  /** Puts the form on what is stored, but for `keep`: fields that hold what the person typed. */
  const fill = useCallback((info: PersonalInfoData, keep: ReadonlySet<SavedField> = new Set()) => {
    if (!keep.has('name')) setName(info.name);
    if (!keep.has('birthDate')) setBirthDate(info.birthDate || '');
    setGender(info.gender);
    setShoeSize(info.shoeSize || '');
    setShirtSize(info.shirtSize);
    setPantsSize(info.pantsSize);
    setTightsSize(info.tightsSize);
    setSocksSize(info.socksSize);
    if (!keep.has('phone')) setPhone(info.phone || '');
    setDiscoverable(info.discoverable);
    if (!keep.has('height')) setHeight(info.heightCm != null ? String(info.heightCm) : '');
    if (!keep.has('weight')) setWeight(info.weightKg != null ? String(info.weightKg) : '');
  }, []);

  useEffect(() => {
    if (!athleteId) return;
    let gone = false;
    // Until the read worked there is nothing to edit: a form of blanks could be saved over what is stored.
    setInitial(null);
    setLoading(true);
    apiHeaders()
      .then(headers => fetch(`/api/athletes/me?id=${athleteId}`, { headers }))
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        const a = data?.athlete;
        if (gone || !a) return;
        const info = infoOf(a);
        resend.current.clear();
        touched.current.clear();
        setUnknown([]);
        setInitial(info);
        fill(info);
        setHrTraceError(false);
        setHrTracePublic(a?.hrTracePublic ?? true);
        setHrTraceAvailable(typeof a?.hrTracePublic === 'boolean');
        setHrTraceUnread(a?.hrTraceUnread === true);
      })
      .catch(() => {})
      .finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, [athleteId, attempt, fill]);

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

  /** What the server holds now, or null when it did not say in time. */
  const readStored = (): Promise<StoredAnswer | null> => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(done => { timer = setTimeout(() => { stop.abort(); done(null); }, READ_LIMIT_MS); });
    const read = async (): Promise<StoredAnswer | null> => {
      const res = await fetch(`/api/athletes/me?id=${athleteId}`, { headers: await apiHeaders(), cache: 'no-store', signal: stop.signal });
      return res.ok ? (await res.json())?.athlete ?? null : null;
    };
    return Promise.race([read().catch(() => null), late]).finally(() => clearTimeout(timer));
  };

  /**
   * After a save with no clear answer. The old value on the first read is not yet "not saved": the server may still be
   * writing, and "hidden" must not be shown to somebody who is about to be visible. So it is read once more.
   */
  const readAfterLost = async (isSaved: (now: StoredAnswer) => boolean): Promise<StoredAnswer | null> => {
    const now = await readStored();
    if (!now || isSaved(now)) return now;
    await new Promise(done => setTimeout(done, LATE_SAVE_MS));
    return readStored();
  };

  // Saves what one field's sheet changed, and only that: a field that is the same as what is
  // stored is not sent, so neither a blank nor an old value of another field can overwrite it.
  // `name` also propagates to localStorage since the greeting/avatar
  // initials elsewhere in the app read it from there, not from a live fetch.
  // The sheet closes only after a save; until then it says what is wrong, beside the field.
  const persist = async (field: SavedField, change: Partial<PersonalInfoData>) => {
    if (!athleteId || !initial || saving) return;
    const sent = Object.fromEntries(
      Object.entries(change).filter(([key, value]) => resend.current.has(field) || value !== initial[key as keyof PersonalInfoData]),
    ) as Partial<PersonalInfoData>;
    setFailed(null);
    // From here on a touch is newer than what is being saved.
    touched.current.delete(field);
    // Not the text typed since: a sheet that was opened or typed in meanwhile keeps it, and stays open.
    const show = (info: PersonalInfoData) => fill(info, touched.current);
    const close = () => { if (!touched.current.has(field)) setEditField(now => (now === field ? null : now)); };
    const settle = (stored: PersonalInfoData) => {
      resend.current.delete(field);
      setUnknown(now => now.filter(f => f !== field));
      setInitial(stored);
      show(stored);
      close();
      if (sent.name) { try { localStorage.setItem('athlete_name', sent.name); } catch { /* ignore */ } }
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    };
    if (!Object.keys(sent).length) { show(initial); close(); return; }
    setSaving(true);
    setSaved(false);
    /** The server said what it kept, and it is not what was sent: there is nothing to wait for. */
    let answered = false;
    try {
      const res = await fetch('/api/athletes/me', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ id: athleteId, ...sent }),
      });
      const answer = (await res.json().catch(() => null)) as { code?: string; athlete?: Record<string, unknown> } | null;
      if (res.status >= 400 && res.status < 500) {
        // Refused, so nothing was saved. On a 400 the one field that was sent is the one refused.
        setFailed(res.status === 400
          ? { field, why: t(answer?.code === 'not-latin' ? 'nameEnglishOnly' : answer?.code === 'empty' ? 'nameRequired' : 'valueRefused') }
          : { field });
        setDiscoverable(initial.discoverable);
        return;
      }
      // A 200 is a save only of what its answer shows: a value the server dropped, or a column it does not have yet, is
      // missing there or different. Height and weight saved but not read back are left out of the answer: bodySaved says so.
      const kept = answer?.athlete;
      answered = res.ok && !!kept;
      const isKept = ([key, value]: [string, unknown]) => (kept && key in kept ? kept[key] === value
        : (key === 'heightCm' || key === 'weightKg') && kept?.bodySaved === true);
      if (res.ok && Object.entries(sent).every(isKept)) settle({ ...initial, ...sent });
      else throw new Error(String(res.status));
    } catch {
      // No clear answer: it may have been saved all the same, so what is stored is read again before anything is shown as it.
      resend.current.add(field);
      const isStored = (a: StoredAnswer) => {
        const info = infoOf(a);
        return Object.entries(sent).every(([key, value]) => key in a && info[key as keyof PersonalInfoData] === value);
      };
      const now = await (answered ? readStored() : readAfterLost(isStored));
      if (!now) {
        setUnknown(list => [...list.filter(f => f !== field), field]);
        setFailed({ field, why: tCheck('connectionUnknown') });
        return;
      }
      const stored = infoOf(now);
      if (isStored(now)) { settle(stored); return; }
      // Not saved. What was typed stays while its sheet is open, for another try; the rest shows what is stored.
      setUnknown([]);
      setInitial(stored);
      fill(stored, new Set([...touched.current, ...(openField.current === field ? [field] : [])]));
      setFailed({ field });
    } finally {
      setSaving(false);
    }
  };

  const persistHrTrace = async (v: boolean) => {
    if (!athleteId) return;
    setHrTracePublic(v);
    setHrTraceSaving(true);
    setHrTraceError(false);
    const settle = () => {
      setHrTracePublic(v);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    };
    // Put the switch on what is stored: a toggle that reads "off" while the club still sees the
    // line is worse than one that visibly didn't move.
    const notSaved = (stored: boolean) => { setHrTracePublic(stored); setHrTraceError(true); };
    try {
      const res = await fetch('/api/athletes/me', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ id: athleteId, hrTracePublic: v }),
      });
      if (res.status >= 400 && res.status < 500) { notSaved(!v); return; }
      const kept = res.ok ? (await res.json())?.athlete : null;
      if (kept?.hrTracePublic !== v || kept.hrTraceSaved === false) throw new Error(String(res.status));
      settle();
    } catch {
      // No clear answer, as for the switch above: what is stored is read before it is shown, or nothing is.
      const stored = (await readAfterLost(now => now.hrTracePublic === v))?.hrTracePublic;
      if (stored === v) settle();
      else if (typeof stored === 'boolean') notSaved(stored);
      else setHrTraceUnread(true);
    } finally {
      setHrTraceSaving(false);
    }
  };

  // field ⇄ current value ⇄ its option list ⇄ the change to save.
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

  const reload = () => { setFailed(null); setAttempt(n => n + 1); };
  if (!initial) return <LoadError title={t('personalInfoLoadFailed')} onRetry={() => setAttempt(n => n + 1)} />;

  // A row or a switch would show as stored what nobody knows is. An open sheet stays, with what was typed in it.
  if (unknown.length && !editField) return <LoadError title={tCheck('connectionUnknown')} onRetry={reload} />;

  /** Closed without a save: the rows go back to what is stored. */
  const dismiss = () => { touched.current.clear(); setEditField(null); setFailed(null); fill(initial); };
  const problem = (field: SavedField) => failed?.field === field && <SaveFailed text={failed.why} className="mb-2" />;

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
              onChange={(v) => { setDiscoverable(v); void persist('discoverable', { discoverable: v }); }}
              disabled={saving}
              loading={saving}
              ariaLabel={t('discoverable')}
            />
          }
        />
        {hrTraceUnread ? <InsetRow
          label={t('hrTracePublic')}
          sublabel={tCheck('connectionUnknown')}
          value={tRetry('retry')}
          onClick={reload}
        /> : hrTraceAvailable && <InsetRow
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

      {failed && failed.field !== editField && <SaveFailed text={failed.why} className="-mt-2 mb-2 px-1" />}
      {saved && (
        <p className="flex items-center gap-1.5 text-accent-900 px-1 -mt-2 mb-2">
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span className="text-xs font-medium">{t('saved')}</span>
        </p>
      )}

      {/* Name edit sheet — shown everywhere else in the app (greeting, feed,
          leaderboards), so it can't be saved empty, and it is the key matching a
          Strava profile to this row, so it can't be saved in Hebrew either. */}
      <Sheet open={editField === 'name'} onOpenChange={o => !o && dismiss()} title={t('fullName')}>
        <input aria-label={t('fullNamePlaceholder')}
          type="text"
          value={name}
          onChange={e => { touched.current.add('name'); setName(e.target.value); setFailed(null); }}
          placeholder={t('fullNamePlaceholder')}
          className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50 mb-2"
        />
        {problem('name')}
        <Button
          className="w-full mt-2"
          disabled={saving}
          onClick={() => {
            // Latin-only; the PUT refuses the same names. See src/lib/names/latin.ts.
            const wrong = nameProblem(name);
            if (wrong) { setFailed({ field: 'name', why: t(wrong === 'not-latin' ? 'nameEnglishOnly' : 'nameRequired') }); return; }
            void persist('name', { name: normalizeDisplayName(name) });
          }}
        >
          {t('saveChanges')}
        </Button>
      </Sheet>

      {/* Birth date edit sheet */}
      <Sheet open={editField === 'birthDate'} onOpenChange={o => !o && dismiss()} title={t('birthDate')}>
        <input
          type="date"
          value={birthDate}
          onChange={e => { touched.current.add('birthDate'); setBirthDate(e.target.value); }}
          className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50 [color-scheme:dark] mb-4"
        />
        {problem('birthDate')}
        {firstJan.or(birthDate, () => void persist('birthDate', { birthDate }), (
          <Button className="w-full" disabled={saving} onClick={() => { if (!firstJan.holds(birthDate, initial?.birthDate)) void persist('birthDate', { birthDate: birthDate || null }); }}>
            {t('saveChanges')}
          </Button>
        ))}
      </Sheet>

      {/* Height and weight (migration 155): a number each. */}
      {(['height', 'weight'] as const).map((field) => (
        <Sheet key={field} open={editField === field} onOpenChange={o => !o && dismiss()} title={t(field)}>
          <div className="mb-4 flex items-center gap-2">
            <input
              type="text"
              inputMode={field === 'height' ? 'numeric' : 'decimal'}
              value={field === 'height' ? height : weight}
              onChange={e => { touched.current.add(field); (field === 'height' ? setHeight : setWeight)(e.target.value.replace(/[^\d.,]/g, '')); }}
              placeholder={field === 'height' ? '175' : '70'}
              dir="ltr"
              className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-[16px] text-ink-700 placeholder-ink-400 text-end focus:outline-none focus:border-brand-600/50"
            />
            <span className="shrink-0 text-sm font-bold text-ink-400">{field === 'height' ? t('unitCm') : t('unitKg')}</span>
          </div>
          {problem(field)}
          <Button className="w-full" disabled={saving} onClick={() => {
            const n = field === 'height' ? measure(height, 100, 250, 0) : measure(weight, 25, 250, 1);
            if (n === undefined) { setFailed({ field, why: t(field === 'height' ? 'heightInvalid' : 'weightInvalid') }); return; }
            void persist(field, field === 'height' ? { heightCm: n } : { weightKg: n });
          }}>
            {t('saveChanges')}
          </Button>
        </Sheet>
      ))}

      {/* Gender edit sheet — a two-option exclusive choice, so selecting a
          segment saves and closes immediately (no extra "Save" tap needed). */}
      <Sheet open={editField === 'gender'} onOpenChange={o => !o && dismiss()} title={t('gender')}>
        {problem('gender')}
        <SegmentedControl<'male' | 'female'>
          value={gender}
          onChange={(g) => void persist('gender', { gender: g })}
          options={[
            { value: 'male', label: t('genderMale'), activeBg: 'bg-band-2' },
            { value: 'female', label: t('genderFemale'), activeBg: 'bg-accent-red' },
          ]}
        />
      </Sheet>

      {/* Shoe size edit sheet — fixed EU picklist (was free text), same
          instant-save-on-tap pattern as gender/shirt size. Scrollable since
          21 half-size options don't fit a SegmentedControl row. */}
      <Sheet open={editField === 'shoeSize'} onOpenChange={o => !o && dismiss()} title={t('shoeSize')}>
        {problem('shoeSize')}
        <div className="max-h-[50vh] overflow-y-auto -mx-1 px-1">
          <InsetSection>
            {SHOE_SIZES.map(size => {
              const isSelected = shoeSize === size;
              return (
                <InsetRow
                  key={size}
                  label={size}
                  onClick={() => void persist('shoeSize', { shoeSize: size })}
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
        <Sheet key={field} open={editField === field} onOpenChange={o => !o && dismiss()} title={t(field)}>
          {problem(field)}
          <SegmentedControl<string>
            value={value}
            onChange={(s) => void persist(field, apply(s))}
            options={options.map(o => ({ value: o as string, label: o }))}
          />
        </Sheet>
      ))}

      {/* Phone edit sheet */}
      <Sheet open={editField === 'phone'} onOpenChange={o => !o && dismiss()} title={t('phone')}>
        <input aria-label={t('phonePlaceholder')}
          type="tel"
          value={phone}
          onChange={e => { touched.current.add('phone'); setPhone(e.target.value); }}
          placeholder={t('phonePlaceholder')}
          dir="ltr"
          className="w-full px-3 py-2.5 rounded-xl bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 text-end focus:outline-none focus:border-brand-600/50 mb-4"
        />
        {problem('phone')}
        <Button className="w-full" disabled={saving} onClick={() => void persist('phone', { phone: phone.trim() || null })}>
          {t('saveChanges')}
        </Button>
      </Sheet>
    </div>
  );
}
