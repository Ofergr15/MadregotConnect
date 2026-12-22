import type { Metadata } from 'next';
import { OpenInAppLink } from '@/components/install/OpenInAppLink';

// The join page's own manifest (api/public/manifest): the icon added from here
// opens on this member's welcome screen. See that route for why.
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  return { manifest: `/api/public/manifest?t=${encodeURIComponent(token)}` };
}

// n3 (22.12): on an iPhone, with the club switch open_in_app_link on, "open in the app" above the page (OpenInAppLink).
export default function JoinLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <OpenInAppLink />
      {children}
    </>
  );
}
