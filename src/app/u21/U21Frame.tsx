import { TEST_PREVIEW_NOTE } from '@/lib/u21/intake';

/** Around the long form of `u21_entry` and the admin's list of it: every step of both says that they are a test. */
export function U21Frame({ children }: { children: React.ReactNode }) {
  return (
    <div dir="rtl" lang="he" className="min-h-screen bg-gray-50 text-gray-900">
      <div className="mx-auto max-w-xl px-4 py-8">
        {/* Always shown in this initial protected preview — every step of the long form, and the admin list. */}
        <p role="note" data-testid="u21-test-preview-notice" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-3 text-sm font-medium text-red-800">
          {TEST_PREVIEW_NOTE}
        </p>
        {children}
      </div>
    </div>
  );
}
