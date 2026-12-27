import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AdminShell } from '@/components/web-admin/AdminShell';

// מדרגות web (step 1): the desktop admin panel. Its own route group, outside the mobile (app)
// shell, like /patrick. The shell asks GET /api/admin/web-admin/access (staff + flag web_admin)
// before it renders anything; every screen's data comes from the existing, gated routes.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('webAdmin');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default function MadregotAdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminShell>{children}</AdminShell>;
}
