'use client';

import { UsageTables } from '@/components/admin/UsageTables';
import { useIsSuperUser } from '@/lib/impersonation';

/** /dashboard/usage: who uses the app and the website, as plain tables. The super user only; the route decides on its own. */
export default function UsagePage() {
  return useIsSuperUser() ? <UsageTables /> : null;
}
