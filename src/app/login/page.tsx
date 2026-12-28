'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { loginRedirectTarget } from '@/lib/auth/login-link';

export default function LoginPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace(loginRedirectTarget(window.location.search));
  }, [router]);

  return (
    <div className="min-h-viewport bg-[#f0f0f0] flex items-center justify-center">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600"></div>
    </div>
  );
}
