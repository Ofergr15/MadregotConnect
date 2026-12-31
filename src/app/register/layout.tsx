import Link from 'next/link';
import { SignupSwitch } from '@/components/join/SignupSwitch';
import { signupFlowSwitches } from '@/lib/join/signup-flow-server';

// The switch is read on every visit.
export const dynamic = 'force-dynamic';

// Someone who taps "מצטרפים למועדון" by mistake had no way back to sign-in (25.11, right
// after the Frankfurt move when every member signs in again). One fixed link on every
// /register step returns to the landing page with the sign-in sheet open.
// The new sign-up (`web_signup_v3`) has its own on every step, so this one is not drawn there.
export default async function RegisterLayout({ children }: { children: React.ReactNode }) {
  const { on, u21 } = await signupFlowSwitches();
  return (
    <SignupSwitch
      on={on}
      u21={u21}
      before={
        <Link
          href="/?signin=1"
          dir="rtl"
          className="fixed z-[320] rounded-pill bg-black/55 px-4 py-2 text-sm font-bold text-white backdrop-blur"
          style={{ top: 'calc(env(safe-area-inset-top) + 10px)', insetInlineStart: 'max(12px, env(safe-area-inset-left))' }}
        >
          → כבר חברים? כניסה
        </Link>
      }
    >
      {children}
    </SignupSwitch>
  );
}
