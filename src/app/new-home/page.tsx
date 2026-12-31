import type { Metadata } from 'next';
import { NewHome } from '@/components/landing/NewHome';

// The redesigned landing page, on trial: nothing links here and search engines are told to skip it.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function NewHomePage() {
  return <NewHome />;
}
