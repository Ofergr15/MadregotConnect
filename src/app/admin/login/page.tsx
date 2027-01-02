'use client';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { postLoginPath } from '@/lib/auth/landing';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { JourneyHero, JourneyScreen, PrimaryButton } from '@/components/onboarding/journey-ui';
import { FOCUS, INPUT } from '@/components/join/door';
import { cn } from '@/lib/utils';
import { getSupabase } from '@/lib/supabase/client';

/** The sign-in's own field (components/join/door). */
function Input({ className, ...rest }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input dir="ltr" className={cn(INPUT, FOCUS, 'h-14 border-[#CFCDC6]', className)} {...rest} />;
}

export default function AdminLoginPage() {
  const router = useRouter();
  const t = useTranslations('adminLogin');
  const th = useTranslations('header');
  const tc = useTranslations('common');
  const ta = useTranslations('athletes');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.message || data.error || t('loginFailed'));
      }

      // Adopt the real Supabase session the route just minted, so bearer-gated
      // routes (/api/plans, POST /api/program-weeks) work from this login too.
      if (data.session?.access_token && data.session?.refresh_token) {
        await getSupabase().auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
      }

      localStorage.setItem('coach_email', data.email);
      localStorage.setItem('admin_session', 'true');
      if (data.athleteId) {
        localStorage.setItem('athlete_id', data.athleteId);
        localStorage.setItem('athlete_name', data.name || '');
        localStorage.setItem('athlete_email', data.email);
        if (data.groupId) localStorage.setItem('athlete_group_id', data.groupId);
        else localStorage.removeItem('athlete_group_id');
      } else {
        localStorage.removeItem('athlete_id');
        localStorage.removeItem('athlete_name');
        localStorage.removeItem('athlete_email');
        localStorage.removeItem('athlete_group_id');
      }
      router.push(postLoginPath({ role: data.role, groupId: data.groupId }));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const label = 'mb-2 block text-[17px] font-semibold leading-tight text-ink-900';
  return (
    <form onSubmit={handleSubmit}>
      <JourneyScreen
        hero={<JourneyHero title={th('adminLogin')} />}
        actions={<PrimaryButton type="submit" disabled={loading}>{loading ? tc('signingIn') : th('signInAsAdmin')}</PrimaryButton>}
      >
        <div>
          <label htmlFor="al-email" className={label}>{ta('email')}</label>
          <Input id="al-email"
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="name@mail.com"
            required
          />
        </div>
        <div>
          <label htmlFor="al-password" className={label}>{th('password')}</label>
          <PasswordInput as={Input} id="al-password"
            autoComplete="current-password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
          />
        </div>
        {error && <p role="alert" className="text-[15px] font-semibold leading-snug text-[#B42318]">{error}</p>}
      </JourneyScreen>
    </form>
  );
}
