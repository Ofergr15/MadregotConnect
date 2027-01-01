'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { looksLikeToken, splitName } from '@/lib/academy/intake';
import { sourceOf } from '@/lib/join/signup-flow';
import { SignupFlow, type Invite } from './SignupFlow';

interface Prefill { name?: string; email?: string; phone?: string; existing?: boolean; imported?: boolean }

/**
 * /academy-register. The address stays: it is in links that were sent and in the iPhone app's list. What it opens, while `web_signup_v3`
 * is on, is the one sign-up form: for everybody, or for the person a personal link (?i=…) was made for. `children` is the academy's own
 * form, for whoever trains with us already and is asked only to go over their details.
 */
export function AcademySwitch({ on, u21, children }: { on: boolean; u21: boolean; children: React.ReactNode }) {
  const q = useSearchParams();
  const raw = q?.get('i');
  const token = on && looksLikeToken(raw) ? raw as string : null;
  const [known, setKnown] = useState<{ token: string; prefill: Prefill | null } | null>(null);

  useEffect(() => {
    if (!token) return;
    let gone = false;
    const answer = (prefill: Prefill | null) => { if (!gone) setKnown({ token, prefill }); };
    fetch(`/api/academy/register?i=${token}`).then((r) => r.json()).then((d: { prefill?: Prefill | null }) => answer(d?.prefill ?? null)).catch(() => answer(null));
    return () => { gone = true; };
  }, [token]);

  if (!on) return <>{children}</>;
  if (!token) return <SignupFlow initialTrack={null} u21={u21} src={sourceOf(q)} />;
  if (known?.token !== token) return <div className="min-h-viewport bg-[#F6F5F1]" aria-busy="true" />;
  const p = known.prefill;
  if (p?.existing || p?.imported) return <>{children}</>;
  const { firstName, lastName } = splitName(p?.name ?? '');
  const invite: Invite = { token, known: { first: firstName, last: lastName, email: p?.email, phone: p?.phone } };
  return <SignupFlow key={token} initialTrack={null} u21={u21} src={sourceOf(q)} invite={invite} />;
}
