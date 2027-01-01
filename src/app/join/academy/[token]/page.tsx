'use client';

import { PasswordInput } from '@/components/ui/PasswordInput';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { GraduationCap, CheckCircle2, Watch } from 'lucide-react';
import { Card, Button, LoadingBlock } from '@/components/ui';
import { cn } from '@/lib/utils';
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

/**
 * Academy onboarding — reached from the approval email link. Unlike the normal
 * invite flow, this goes STRAIGHT to Garmin auth (no pace-group step): the coach
 * already approved the applicant and assigns their group later.
 */
export default function AcademyJoinPage() {
  const params = useParams();
  const router = useRouter();
  const token = params.token as string;
  const t = useTranslations('joinAcademy');
  const to = useTranslations('onboarding');
  const garminBusy = useGarminBusyText();

  const [step, setStep] = useState<'garmin' | 'mfa' | 'connecting' | 'done'>('garmin');
  const [garminEmail, setGarminEmail] = useState('');
  const [garminPassword, setGarminPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaSessionId, setMfaSessionId] = useState('');
  // Q-191: set after a rate-limited exchange; the next tap sends this instead of the spent code.
  const [mfaResumeId, setMfaResumeId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The Garmin credential is already on the row — the authenticate route stored it
  // server-side; this only saves the rest of the join form.
  const saveConnection = async () => {
    const res = await fetch('/api/athletes/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken: token }),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || err.error || to('failedToSaveConnection'));
    }
    const data = await res.json();
    if (data.athlete) {
      localStorage.setItem('athlete_id', data.athlete.id);
      localStorage.setItem('athlete_name', data.athlete.name || '');
      localStorage.setItem('athlete_email', data.athlete.email || '');
      if (data.athlete.group_id) localStorage.setItem('athlete_group_id', data.athlete.group_id);
    }
    setStep('done');
  };

  const submitGarmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep('connecting');
    setError(null);
    try {
      const res = await fetch('/api/garmin/authenticate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteToken: token, email: garminEmail, password: garminPassword }),
      });
      const data = await res.json();
      if (data.mfaRequired) { setMfaSessionId(data.sessionId); setMfaResumeId(null); setStep('mfa'); return; }
      if (!res.ok) throw new Error(garminBusy(data) || data.message || data.error || to('failedToConnectGarmin'));
      await saveConnection();
    } catch (err: any) {
      setError(err.message);
      setStep('garmin');
    }
  };

  const submitMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep('connecting');
    setError(null);
    try {
      const res = await fetch('/api/garmin/authenticate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteToken: token, email: garminEmail, ...mfaTapBody(mfaCode, mfaSessionId, mfaResumeId) }),
      });
      const data = await res.json();
      // Rate-limited after the code was accepted: keep the resume id so the next tap resumes.
      setMfaResumeId(nextResumeSessionId(data));
      if (resumeNeedsRestart(!!mfaResumeId, res.ok, data)) {
        setMfaCode('');
        setError(garminBusy(data) || data.message || data.error || to('verificationFailed'));
        setStep('garmin');
        return;
      }
      if (!res.ok) throw new Error(garminBusy(data) || data.message || data.error || to('verificationFailed'));
      await saveConnection();
    } catch (err: any) {
      setError(err.message);
      setStep('mfa');
    }
  };

  return (
    <div className="min-h-screen bg-page flex items-center justify-center p-4">
      <Card className="w-full max-w-md p-6 sm:p-8">
        <div className="text-center mb-6">
          <div className="bg-brand-600/20 w-14 h-14 rounded-2xl flex items-center justify-center ring-1 ring-brand-600/20 mx-auto mb-3">
            <GraduationCap className="h-7 w-7 text-brand-600" />
          </div>
          <h1 className="text-xl font-bold text-ink-700">{t('title')}</h1>
          <p className="text-ink-400 mt-2 text-sm">
            {t('description')}
          </p>
        </div>

        {step === 'connecting' && (
          <div className="text-center py-8">
            <LoadingBlock size={32} className="py-0 mb-3" />
            <p className="text-ink-400 text-sm">{to('connectingGarmin')}</p>
          </div>
        )}

        {step === 'garmin' && (
          <form onSubmit={submitGarmin} className="space-y-4">
            <div>
              {/* htmlFor/id: the label sat above its input but named nothing, so
                  the field announced as its placeholder, "your@email.com". */}
              <label htmlFor="ja-garmin-email" className="block text-sm font-medium text-ink-500 mb-1">{t('garminEmailLabel')}</label>
              <Input id="ja-garmin-email" name="garmin-email" autoComplete="off" type="email" value={garminEmail} onChange={e => setGarminEmail(e.target.value)} required
                placeholder="your@email.com" />
            </div>
            <div>
              <label htmlFor="ja-garmin-password" className="block text-sm font-medium text-ink-500 mb-1">{t('garminPasswordLabel')}</label>
              <PasswordInput as={Input} id="ja-garmin-password" name="garmin-password" autoComplete="off" value={garminPassword} onChange={e => setGarminPassword(e.target.value)} required />
            </div>
            {error && <p className="text-sm text-accent-red">{error}</p>}
            <Button type="submit" variant="primary" size="lg" className="w-full">
              <Watch className="h-5 w-5" /> {t('connectButton')}
            </Button>
            <p className="text-xs text-ink-400 text-center">
              {t('privacyNote')}
            </p>
          </form>
        )}

        {step === 'mfa' && (
          <form onSubmit={submitMfa} className="space-y-4">
            <p id="ja-mfa-prompt" className="text-sm text-ink-500">{t('mfaPrompt')}</p>
            <Input aria-labelledby="ja-mfa-prompt" autoComplete="one-time-code" type="text" inputMode="numeric" value={mfaCode} onChange={e => setMfaCode(e.target.value)} required={!mfaResumeId}
              placeholder="123456" className="text-center tracking-widest" />
            {error && <p className="text-sm text-accent-red">{error}</p>}
            <Button type="submit" variant="primary" size="lg" className="w-full">{t('verifyButton')}</Button>
          </form>
        )}

        {step === 'done' && (
          <div className="text-center py-6">
            <div className="bg-accent-600/20 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
              <CheckCircle2 className="h-8 w-8 text-accent-600" />
            </div>
            <h2 className="text-xl font-bold text-ink-700">{t('connectedTitle')}</h2>
            <p className="text-ink-400 text-sm mt-2">
              {t('connectedDesc')}
            </p>
            <Button variant="primary" className="mt-6" onClick={() => router.push('/dashboard')}>
              {t('openApp')}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
