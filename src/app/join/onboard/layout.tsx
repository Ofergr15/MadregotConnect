import { redirect } from 'next/navigation';
import { signupFlowSwitches } from '@/lib/join/signup-flow-server';

// The switch is read on every visit.
export const dynamic = 'force-dynamic';

/** A sign-in that found no account lands here. While `web_signup_v3` is on it goes on to the one sign-up form; the page below is the form as it was. */
export default async function OnboardLayout({ children }: { children: React.ReactNode }) {
  if ((await signupFlowSwitches()).on) redirect('/register?from=login');
  return children;
}
