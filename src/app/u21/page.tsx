import { U21ContactForm } from '@/components/u21/U21ContactForm';
import { U21Closed } from '@/components/u21/U21Closed';
import { createServerClient } from '@/lib/supabase/server';
import { u21ContactSwitch } from '@/lib/u21/contact-server';
import { SignupFlow } from '@/components/join/SignupFlow';
import { signupFlowSwitches } from '@/lib/join/signup-flow-server';
import { u21EntryOn } from '@/lib/u21/flag';
import { U21Frame } from './U21Frame';
import { U21LongForm } from './U21LongForm';

export const dynamic = 'force-dynamic';

/**
 * /u21. `u21_contact_only` on = the short form and a phone call, whatever else is on. Only `u21_entry` on = the long form, as it was.
 * Neither, or one of them was not read = closed: nothing is asked. The long form with its health questions was open to anybody here
 * while its own send was closed (28.12).
 */
export default async function U21Page() {
  const db = createServerClient();
  const contact = await u21ContactSwitch(db);
  // The same four details, on the screen of the new sign-up (`web_signup_v3`).
  if (contact === 'on') return (await signupFlowSwitches()).on ? <SignupFlow initialTrack="u21" u21 /> : <U21ContactForm />;
  if (contact === 'off' && await u21EntryOn(db)) return <U21Frame><U21LongForm /></U21Frame>;
  return <U21Closed />;
}
