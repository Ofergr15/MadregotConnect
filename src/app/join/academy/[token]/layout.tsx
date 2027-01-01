import { redirect } from 'next/navigation';
import { signupFlowSwitches } from '@/lib/join/signup-flow-server';

// The switch is read on every visit.
export const dynamic = 'force-dynamic';

/** The page an old approval mail opened, which asked for the watch before anything else. The same token opens /join/{token} today; the watch is connected inside. */
export default async function AcademyJoinLayout({ children, params }: { children: React.ReactNode; params: Promise<{ token: string }> }) {
  const { token } = await params;
  if ((await signupFlowSwitches()).on) redirect(`/join/${encodeURIComponent(token)}`);
  return children;
}
