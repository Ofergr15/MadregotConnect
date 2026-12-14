'use client';

import type { ReactNode } from 'react';

// T-16 (owner 14.12): the staff editors with a phone beside them — edit on one side, the post as a
// member will see it on the other, in an iPhone-sized frame, updating as staff type. The cards
// inside are the feed's own (PublishPreview: FeedPreview / ClubCirclePreview / LockPreview), fed
// the draft, so what the frame shows is what goes up. Behind `editor_phone_preview` (default off);
// off, the callers render exactly what they did before.
//
// Layout: from `lg` up, two columns — the phone on the right (first in the RTL row), sticky in the
// app's scroller, the editor on the left. Below `lg` they stack, the phone first, so the preview
// stays in view at the top of the form on a narrow screen.

/** An iPhone-sized frame (390 pt wide, drawn at 360 px) around a Hebrew RTL screen. */
export function PhoneFrame({ children }: { children: ReactNode }) {
  return (
    <div data-testid="phone-frame" className="mx-auto w-full max-w-[360px] rounded-[52px] bg-[#16161c] p-[10px] shadow-[0_18px_40px_rgba(16,19,43,0.22),inset_0_0_0_1.5px_#3a3a44]">
      <div dir="rtl" lang="he" data-testid="phone-screen"
        className="relative flex min-h-[380px] flex-col overflow-hidden rounded-[42px] bg-page lg:h-[700px]">
        <div aria-hidden className="relative flex h-[46px] shrink-0 items-center justify-between px-7 pt-1 text-[14px] font-bold text-ink-900">
          <bdi dir="ltr" className="tabular-nums">9:41</bdi>
          <span className="absolute left-1/2 top-[9px] h-[28px] w-[100px] -translate-x-1/2 rounded-full bg-black" />
          <span className="flex items-center gap-1" dir="ltr">
            <span className="flex items-end gap-[2px]">{[5, 7, 9, 11].map((h) => <i key={h} className="block w-[3px] rounded-[1px] bg-ink-900" style={{ height: h }} />)}</span>
            <span className="ms-1 block h-[11px] w-[22px] rounded-[3px] border-[1.5px] border-ink-900 p-[1.5px]"><i className="block h-full w-3/4 rounded-[1px] bg-ink-900" /></span>
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-8 pt-1">{children}</div>
        <span aria-hidden className="pointer-events-none absolute bottom-[7px] left-1/2 h-[5px] w-[118px] -translate-x-1/2 rounded-full bg-ink-900/80" />
      </div>
    </div>
  );
}

/**
 * The editor and its phone. `on` false (the flag off) renders the editor alone, untouched.
 * `preview` is what goes in the phone; the caller decides what that is per kind of post.
 */
export function EditorPhoneLayout({ on, preview, children }: { on: boolean; preview: ReactNode; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <div dir="rtl" data-testid="editor-phone-layout" className="flex flex-col gap-4 lg:grid lg:grid-cols-[360px_minmax(0,1fr)] lg:items-start lg:gap-8">
      <aside aria-label="תצוגה מקדימה בטלפון" className="lg:sticky lg:top-0">
        {preview}
        <p className="mx-auto mt-2 max-w-[360px] text-center text-[12px] text-ink-400">כך זה ייראה בטלפון. מתעדכן תוך כדי הקלדה.</p>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
