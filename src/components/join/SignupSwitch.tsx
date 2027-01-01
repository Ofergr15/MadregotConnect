'use client';

import { useSearchParams } from 'next/navigation';
import { SignupFlow } from './SignupFlow';
import { sourceOf, trackFromQuery } from '@/lib/join/signup-flow';

/** /register: the new sign-up while `web_signup_v3` is on, or for a link with `?signup=new`; otherwise the page as it was. `before` is drawn only with that one. */
export function SignupSwitch({ on, u21, before, children }: { on: boolean; u21: boolean; before: React.ReactNode; children: React.ReactNode }) {
  const q = useSearchParams();
  if (on || q?.get('signup') === 'new') return <SignupFlow initialTrack={trackFromQuery(q)} u21={u21} src={sourceOf(q)} noAccount={q?.get('from') === 'login'} />;
  return <>{children}{before}</>;
}
