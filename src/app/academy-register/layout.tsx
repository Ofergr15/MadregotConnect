import { Suspense } from 'react';
import { academyShareMetadata } from '@/lib/academy/share-metadata';
import { AcademySwitch } from '@/components/join/AcademySwitch';
import { signupFlowSwitches } from '@/lib/join/signup-flow-server';

// The switch is read on every visit.
export const dynamic = 'force-dynamic';

// The page itself is a client component, which cannot export metadata.
export const metadata = academyShareMetadata(
  'אקדמיית מדרגות · שאלון הצטרפות',
  'ליווי אישי בריצה: מאמן 1:1 ותוכנית שנבנית בשבילך. כמה דקות של שאלון ואנחנו חוזרים אליך.',
);

export default async function AcademyRegisterLayout({ children }: { children: React.ReactNode }) {
  const { on, u21 } = await signupFlowSwitches();
  return <Suspense><AcademySwitch on={on} u21={u21}>{children}</AcademySwitch></Suspense>;
}
