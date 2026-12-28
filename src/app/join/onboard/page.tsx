'use client';

import { ACCOUNT_NOT_ACTIVE } from '@/lib/auth/account-inactive';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Loader2, Shield, Watch, Smartphone, Check } from 'lucide-react';
import { signOutEverywhere } from '@/lib/auth/sign-out';
import { apiHeaders } from '@/lib/api';
import { InsetSection, InsetRow, EmptyState, LoadingBlock, SegmentedControl } from '@/components/ui';
import { ApprovalPushOptIn } from '@/components/PushOptIn';
import { WhatsNewOnboardingCard } from '@/components/whats-new/WhatsNewOnboarding';
import { cn, MONDAY_WEEK, type WeekStartDay, memberPackName } from '@/lib/utils';
import { mfaTapBody, nextResumeSessionId, resumeNeedsRestart } from '@/lib/garmin/mfa-client';
import { useGarminBusyText } from '@/lib/garmin/use-busy-text';

// Local input primitive — see src/app/admin/login/page.tsx for why this is
// duplicated locally instead of promoted to the shared ui/index.tsx.
function Input({ className, ...rest }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full min-h-[44px] bg-page border border-ink-300 rounded-2xl px-4 py-3 text-base text-ink-700 placeholder-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-600',
        className
      )}
      {...rest}
    />
  );
}

interface Group {
  id: string;
  name: string;
  paceOffsetSeconds: number;
  level: 'fast' | 'medium' | 'slow';
  marathonGoal?: string;
}

export default function OnboardPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-page flex items-center justify-center">
        <LoadingBlock />
      </div>
    }>
      <OnboardContent />
    </Suspense>
  );
}

function OnboardContent() {
  const t = useTranslations('onboarding');
  const tc = useTranslations('common');
  const tBlocked = useTranslations('blocked');
  const garminBusy = useGarminBusyText();
  // An account staff closed says so in the member's words; every other failure keeps the server's text.
  const failText = (body: { code?: string; message?: string; error?: string } | null, fallback: string) =>
    (body?.code === ACCOUNT_NOT_ACTIVE ? tBlocked('revokedBody') : garminBusy(body) || body?.message || body?.error || fallback);
  const searchParams = useSearchParams();
  const skipGroup = searchParams.get('skipGroup') === '1';
  const skipGarmin = searchParams.get('skipGarmin') === '1';
  const [name, setName] = useState(searchParams.get('name') || '');
  const [email, setEmail] = useState(searchParams.get('email') || '');
  const [selectedGroup, setSelectedGroup] = useState('');
  // Which day this member's own week starts on (migration 119). Asked HERE as well
  // as on the profile because it decides how every weekly number they are about to
  // be shown is cut, and a default they never chose is the thing that gets reported
  // as wrong — Monday matches their watch, Sunday matches the Israeli calendar, and
  // only they know which one they read. Monday is preselected because it is what
  // the watch says and what the club's leaderboard uses.
  const weekStartDay: WeekStartDay = MONDAY_WEEK;
  const [groups, setGroups] = useState<Group[]>([]);
  const [garminEmail, setGarminEmail] = useState(searchParams.get('email') || '');
  const [garminPassword, setGarminPassword] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaSessionId, setMfaSessionId] = useState('');
  // Q-191: set after a rate-limited exchange; the next tap sends this instead of the spent code.
  const [mfaResumeId, setMfaResumeId] = useState<string | null>(null);
  const [skippedGarmin, setSkippedGarmin] = useState(false);
  const [step, setStep] = useState<'info' | 'garmin' | 'mfa' | 'connecting' | 'done'>('info');
  const [error, setError] = useState<string | null>(null);
  // The save calls need this tab's Supabase session (connect / Garmin, 2026-11-22). If it has
  // expired the server answers 401: say so plainly, keep what was chosen, and offer the way
  // back — sign-in lands here again through /auth/resolve for a row that isn't active yet.
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const DRAFT_KEY = 'onboard_draft';
  const saveDraft = () => {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ email, selectedGroup, garminEmail })); } catch { /* private mode: they retype */ }
  };
  const guard401 = (res: Response) => {
    if (res.status !== 401) return;
    saveDraft();
    setNeedsSignIn(true);
    throw new Error(t('sessionExpired'));
  };
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d && d.email && d.email === email) {
        if (d.selectedGroup) setSelectedGroup(d.selectedGroup);
        if (d.garminEmail) setGarminEmail(d.garminEmail);
      }
      sessionStorage.removeItem(DRAFT_KEY);
    } catch { /* nothing to restore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const signInAgain = async () => {
    saveDraft();
    await signOutEverywhere();
    window.location.href = '/';
  };

  useEffect(() => {
    if (!skipGroup) {
      // The PUBLIC list (id, name, pace label). This page has no session — it is
      // where somebody gets one — and /api/groups is gated now.
      fetch('/api/public/groups')
        .then(res => res.json())
        .then(data => {
          const fetchedGroups = data.groups || [];
          setGroups(fetchedGroups);
          if (fetchedGroups.length === 1) {
            setSelectedGroup(fetchedGroups[0].id);
          }
        })
        .catch(() => {});
    }
  }, [skipGroup]);

  const handleInfoSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // The pace group is OPTIONAL at sign-up — the coach assigns/adjusts it later.
    // No requirement to pick one here.
    setError(null);
    if (!garminEmail) setGarminEmail(email);
    if (skipGarmin) {
      handleSaveGroupOnly();
    } else {
      setStep('garmin');
    }
  };

  const handleSaveGroupOnly = async () => {
    setStep('connecting');
    try {
      const saveRes = await fetch('/api/athletes/update-group', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ email, groupId: selectedGroup, weekStartDay }),
      });
      guard401(saveRes);
      if (!saveRes.ok) {
        const err = await saveRes.json();
        throw new Error(failText(err, t('failedToSave')));
      }
      const data = await saveRes.json();
      if (data.athlete) {
        localStorage.setItem('athlete_id', data.athlete.id);
        localStorage.setItem('athlete_name', data.athlete.name || name);
        localStorage.setItem('athlete_email', data.athlete.email || email);
        if (data.athlete.group_id) localStorage.setItem('athlete_group_id', data.athlete.group_id);
      }
      setStep('done');
    } catch (err: any) {
      setError(err.message);
      setStep('info');
    }
  };

  // Garmin exchange. The route stores the credential on this person's row and
  // answers with a status only. The row isn't linked to the session yet, so it is named by
  // `signupEmail` — accepted only with this session's bearer and only when it is the
  // session's own verified address (lib/garmin/store-auth.ts, door 3).
  // A brand-new sign-up may have no row yet: create it (the same connect call the
  // flow ends with) and ask once more.
  const garminAuthenticate = async (payload: Record<string, unknown>) => {
    const post = async () => fetch('/api/garmin/authenticate', {
      method: 'POST',
      headers: await apiHeaders(true),
      body: JSON.stringify({ ...payload, signupEmail: email }),
    });
    let res = await post();
    if (res.status === 404) {
      const created = await fetch('/api/athletes/connect', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ name, email, groupId: selectedGroup || undefined, weekStartDay }),
      });
      if (created.ok) res = await post();
    }
    return res;
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep('connecting');
    setError(null);

    try {
      const authRes = await garminAuthenticate({ email: garminEmail, ...mfaTapBody(mfaCode, mfaSessionId, mfaResumeId) });
      guard401(authRes);

      const authData = await authRes.json();
      // Rate-limited after the code was accepted: keep the resume id so the next tap resumes.
      setMfaResumeId(nextResumeSessionId(authData));
      if (resumeNeedsRestart(!!mfaResumeId, authRes.ok, authData)) {
        setMfaRequired(false);
        setMfaCode('');
        setError(failText(authData, t('verificationFailed')));
        setStep('garmin');
        return;
      }
      if (!authRes.ok) {
        throw new Error(failText(authData, t('verificationFailed')));
      }

      const saveRes = await fetch('/api/athletes/connect', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ name, email, groupId: selectedGroup || undefined, weekStartDay }),
      });
      guard401(saveRes);
      if (!saveRes.ok) {
        const err = await saveRes.json();
        throw new Error(failText(err, t('failedToSaveConnection')));
      }
      const data = await saveRes.json();
      if (data.athlete) {
        localStorage.setItem('athlete_id', data.athlete.id);
        localStorage.setItem('athlete_name', data.athlete.name || name);
        localStorage.setItem('athlete_email', data.athlete.email || email);
        if (data.athlete.group_id) localStorage.setItem('athlete_group_id', data.athlete.group_id);
      }
      setStep('done');
    } catch (err: any) {
      setError(err.message);
      setStep('mfa');
    }
  };

  const handleGarminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep('connecting');
    setError(null);

    try {
      const authRes = await garminAuthenticate({ email: garminEmail, password: garminPassword });
      guard401(authRes);

      const authData = await authRes.json();

      if (authData.mfaRequired) {
        setMfaRequired(true);
        setMfaSessionId(authData.sessionId);
        setMfaResumeId(null);
        setStep('mfa');
        return;
      }

      if (!authRes.ok) {
        throw new Error(failText(authData, t('failedToConnectGarmin')));
      }

      const saveRes = await fetch('/api/athletes/connect', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({
          name,
          email,
          groupId: selectedGroup || undefined,
          weekStartDay,
        }),
      });

      guard401(saveRes);
      if (!saveRes.ok) {
        const err = await saveRes.json();
        throw new Error(failText(err, t('failedToSaveConnection')));
      }

      const data = await saveRes.json();
      if (data.athlete) {
        localStorage.setItem('athlete_id', data.athlete.id);
        localStorage.setItem('athlete_name', data.athlete.name || name);
        localStorage.setItem('athlete_email', data.athlete.email || email);
        if (data.athlete.group_id) localStorage.setItem('athlete_group_id', data.athlete.group_id);
      }

      setStep('done');
    } catch (err: any) {
      setError(err.message);
      setStep('garmin');
    }
  };

  if (step === 'done') {
    return (
      <div className="min-h-screen bg-page flex items-center justify-center p-4">
        <div className="bg-card rounded-card border border-page p-6 sm:p-8 w-full max-w-md">
          <div className="flex flex-col items-center justify-center mb-6">
            <div className="flex items-center gap-3 mb-2">
              <img src="/images/logo.png" alt="Madregot After 2KM" className="h-8 w-8 object-contain invert" />
              <span className="text-lg font-bold text-ink-700 uppercase tracking-tight">Madregot After 2KM</span>
            </div>
          </div>

          <div className="bg-accent-600/20 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle2 className="h-8 w-8 text-accent-600" />
          </div>

          <h1 className="text-2xl font-bold text-ink-700 text-center">
            {skippedGarmin ? t('registrationComplete') : t('garminConnected')}
          </h1>
          <p className="text-ink-400 mt-3 text-center">
            {skippedGarmin
              ? t('canConnectLater')
              : t('garminLinked')}
          </p>

          <div className="mt-6 bg-band-3/10 border border-band-3/20 rounded-xl">
            <EmptyState
              icon={Shield}
              title={t('waitingApproval')}
              description={t('approvalMessage')}
              className="py-6"
            />
          </div>

          {!skippedGarmin && (
            <div className="mt-6 space-y-3">
              <div className="bg-page/30 rounded-lg p-4 flex items-start gap-3">
                <Watch className="h-5 w-5 text-brand-600 mt-0.5" />
                <div>
                  <h3 className="text-sm font-medium text-ink-700">{t('inTheMeantime')}</h3>
                  <p className="text-xs text-ink-400 mt-1">{t('syncGarminTip')}</p>
                </div>
              </div>
            </div>
          )}

          {/* The digest sheet never opens for somebody new, so this is the one
              place these two features are introduced — and the one place the app
              explains that future ones arrive the same way. */}
          <WhatsNewOnboardingCard />

          <div className="mt-6">
            <button
              onClick={async () => {
                await signOutEverywhere();
                window.location.href = '/';
              }}
              className="block w-full bg-page hover:bg-ink-300/40 text-ink-700 font-medium px-4 py-3 rounded-lg transition-colors text-center"
            >
              {t('backHome')}
            </button>
          </div>
        </div>
        <ApprovalPushOptIn />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-page flex items-center justify-center p-4">
      <div className="bg-card rounded-card border border-page p-6 sm:p-8 w-full max-w-md">
        <div className="flex flex-col items-center justify-center mb-6">
          <div className="flex items-center gap-3 mb-2">
            <img src="/images/logo.png" alt="Madregot After 2KM" className="h-10 w-10 object-contain brightness-0 invert" />
            <div className="flex flex-col leading-tight">
              <span className="text-lg font-bold text-ink-700 tracking-tight">Madregot</span>
              <span className="text-xs font-medium tracking-wide text-ink-400">After 2KM Running Club</span>
            </div>
          </div>
        </div>

        <div className="text-center mb-6">
          <h1 className="text-xl font-bold text-ink-700">{t('completeSetup')}</h1>
          <p className="text-ink-400 mt-2 text-sm">
            {t('chooseGroup')}
          </p>
        </div>

        <div className="flex items-center justify-center gap-2 mb-6">
          <div className={`h-2 w-8 rounded-full ${step === 'info' || step === 'garmin' || step === 'mfa' || step === 'connecting' ? 'bg-brand-600' : 'bg-ink-300'}`} />
          <div className={`h-2 w-8 rounded-full ${step === 'garmin' || step === 'mfa' || step === 'connecting' ? 'bg-brand-600' : 'bg-ink-300'}`} />
        </div>

        {step === 'info' && (
          <form onSubmit={handleInfoSubmit} className="space-y-4">
            <div>
              <label htmlFor="jo-yourName" className="block text-sm font-medium text-ink-500 mb-1">{t('yourName')}</label>
              <Input id="jo-yourName"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Yossi Cohen"
                required
              />
            </div>
            <div>
              <label htmlFor="jo-emailLabel" className="block text-sm font-medium text-ink-500 mb-1">{t('emailLabel')}</label>
              <Input id="jo-emailLabel"
                type="email"
                value={email}
                readOnly
                className="bg-page/50 text-ink-500 cursor-not-allowed focus:ring-0"
              />
              <p className="text-xs text-ink-400 mt-1">{t('fromGoogle')}</p>
            </div>
            {groups.length > 0 && (
              <div>
                <InsetSection header={`${t('yourPaceGroup')} (${t('optional')})`}>
                  {groups.map(g => {
                    const isSelected = selectedGroup === g.id;
                    return (
                      <InsetRow
                        key={g.id}
                        label={memberPackName(g.name)}
                        sublabel={g.marathonGoal ? `${t('marathonGoal')} ${g.marathonGoal}` : undefined}
                        onClick={() => setSelectedGroup(isSelected ? '' : g.id)}
                        trailing={isSelected ? <Check className="h-4 w-4 text-brand-600 shrink-0" /> : undefined}
                      />
                    );
                  })}
                </InsetSection>
                <p className="text-xs text-ink-400 -mt-3 mb-1">{t('groupAssignedLater')}</p>
              </div>
            )}
            {/* Week start choice removed (settings rev 3, Q7): weekly km is always the watch week. */}
            {error && step === 'info' && (
              <div className="bg-accent-red/10 border border-accent-red/30 rounded-lg p-3 text-accent-red-ink text-sm">
                {error}
                {needsSignIn && (
                  <button type="button" onClick={signInAgain} className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-lg bg-brand-600 px-4 font-medium text-white hover:bg-brand-700" data-testid="onboard-sign-in-again">
                    {t('signInAgain')}
                  </button>
                )}
              </div>
            )}
            <button
              type="submit"
              className="w-full bg-brand-600 hover:bg-brand-700 text-white font-medium px-4 py-3 rounded-lg transition-colors"
            >
              {t('continue')}
            </button>
            <button
              type="button"
              onClick={async () => {
                await signOutEverywhere();
                window.location.href = '/';
              }}
              // A full-width 44px row: as bare text it measured 20 tall.
              className="flex min-h-[44px] w-full items-center justify-center text-sm text-ink-500 hover:text-ink-700 transition-colors mt-1"
            >
              {t('backToHome')}
            </button>
          </form>
        )}

        {(step === 'garmin' || step === 'connecting') && (
          <form onSubmit={handleGarminSubmit} className="space-y-4">
            <div className="bg-page/50 rounded-lg p-3 flex items-start gap-2">
              <Shield className="h-4 w-4 text-brand-600 mt-0.5 shrink-0" />
              <p className="text-xs text-ink-400">
                <span className="text-ink-700 font-medium">{t('oneTimeSetup')}</span> {t('garminHelper')}
              </p>
            </div>

            <div>
              <label htmlFor="jo-garminEmail" className="block text-sm font-medium text-ink-500 mb-1">{t('garminEmail')}</label>
              <Input id="jo-garminEmail"
                name="garmin-email"
                autoComplete="off"
                type="email"
                value={garminEmail}
                onChange={(e) => setGarminEmail(e.target.value)}
                placeholder="your-garmin@email.com"
                required
              />
            </div>

            <div>
              <label htmlFor="jo-garminPassword" className="block text-sm font-medium text-ink-500 mb-1">{t('garminPassword')}</label>
              <PasswordInput as={Input} id="jo-garminPassword"
                name="garmin-password"
                autoComplete="off"
                value={garminPassword}
                onChange={(e) => setGarminPassword(e.target.value)}
                placeholder={t('enterPassword')}
                required
              />
            </div>

            {error && (
              <div className="bg-accent-red/10 border border-accent-red/30 rounded-lg p-3 text-accent-red-ink text-sm">
                {error}
                {needsSignIn && (
                  <button type="button" onClick={signInAgain} className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-lg bg-brand-600 px-4 font-medium text-white hover:bg-brand-700" data-testid="onboard-sign-in-again">
                    {t('signInAgain')}
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={step === 'connecting'}
              className="w-full bg-brand-600 hover:bg-brand-700 text-white font-medium px-4 py-3 rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {step === 'connecting' ? (
                <><Loader2 className="h-4 w-4 animate-spin" />{t('connectingGarmin')}</>
              ) : (
                t('connectGarmin')
              )}
            </button>

            <button
              type="button"
              onClick={() => setStep('info')}
              className="w-full text-ink-400 hover:text-ink-900 text-sm py-2 transition-colors"
            >
              {tc('back')}
            </button>

            <button
              type="button"
              onClick={async () => {
                setStep('connecting');
                try {
                  const saveRes = await fetch('/api/athletes/connect', {
                    method: 'POST',
                    headers: await apiHeaders(true),
                    body: JSON.stringify({
                      name,
                      email,
                      groupId: selectedGroup || undefined,
                      weekStartDay,
                    }),
                  });
                  guard401(saveRes);
      if (!saveRes.ok) {
                    const err = await saveRes.json();
                    throw new Error(failText(err, t('failedToSave')));
                  }
                  const data = await saveRes.json();
                  if (data.athlete) {
                    localStorage.setItem('athlete_id', data.athlete.id);
                    localStorage.setItem('athlete_name', data.athlete.name || name);
                    localStorage.setItem('athlete_email', data.athlete.email || email);
                    if (data.athlete.group_id) localStorage.setItem('athlete_group_id', data.athlete.group_id);
                  }
                  setSkippedGarmin(true);
                  setStep('done');
                } catch (err: any) {
                  setError(err.message);
                  setStep('garmin');
                }
              }}
              disabled={step === 'connecting'}
              className="w-full border border-ink-300 hover:border-ink-300 text-ink-500 hover:text-ink-900 font-medium text-sm px-4 py-2.5 rounded-lg transition-colors"
            >
              {t('connectLater')}
            </button>
          </form>
        )}

        {/* MFA verification step */}
        {step === 'mfa' && (
          <form onSubmit={handleMfaSubmit} className="space-y-4">
            <div className="bg-band-3/10 border border-band-3/30 rounded-lg p-3 flex items-start gap-2">
              <Shield className="h-4 w-4 text-band-3 mt-0.5 shrink-0" />
              <p className="text-xs text-ink-500">
                <span className="text-band-3-ink font-medium">{t('verificationRequired')}</span> {t('mfaHelper')}
              </p>
            </div>

            <div>
              <label htmlFor="jo-verificationCode" className="block text-sm font-medium text-ink-500 mb-1">
                {t('verificationCode')}
              </label>
              <Input id="jo-verificationCode"
                type="text"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder={t('enterCode')}
                maxLength={6}
                className="border-band-3/50 focus:ring-band-3 text-center text-xl tracking-widest"
                required
                autoFocus
              />
            </div>

            {error && (
              <div className="bg-accent-red/10 border border-accent-red/30 rounded-lg p-3 text-accent-red-ink text-sm">
                {error}
                {needsSignIn && (
                  <button type="button" onClick={signInAgain} className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-lg bg-brand-600 px-4 font-medium text-white hover:bg-brand-700" data-testid="onboard-sign-in-again">
                    {t('signInAgain')}
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={!mfaCode || mfaCode.length < 6}
              className="w-full bg-brand-600 hover:bg-brand-700 text-white font-medium px-4 py-3 rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {t('verifyConnect')}
            </button>

            <button
              type="button"
              onClick={() => { setStep('garmin'); setMfaRequired(false); setMfaCode(''); setMfaResumeId(null); }}
              className="w-full text-ink-400 hover:text-ink-900 text-sm py-2 transition-colors"
            >
              {t('backToLogin')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
