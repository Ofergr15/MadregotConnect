import { splitNumericRuns, textDir } from '@/lib/bidi';
import { cn } from '@/lib/utils';

/** One value and one word after it ("8–10 ק״מ"): the end of a line never comes between them. A longer text may wrap. */
const ONE_VALUE = /^[+~−]?\d[\d.,:×x–\s-]*[^\d\s]+$/;

/**
 * Authored text with its numeric runs pinned left-to-right.
 *
 * Use this for any string a PERSON wrote that the app then renders inside Hebrew —
 * a chat message, a coach's note, a workout name off the plan. A value the app formats
 * WITH its unit goes through `Figure` below; a bare number stays in `<bdi dir="ltr">`.
 *
 * Whitespace is preserved, so the caller still owns `whitespace-pre-wrap`.
 */
export function BidiText({ text }: { text: string }) {
  const parts = splitNumericRuns(text);
  return (
    <>
      {parts.map((p, i) =>
        p.isolate ? (
          <bdi key={i} dir="ltr">{p.text}</bdi>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

/**
 * A value with its unit, or a whole session line: "8.1 ק״מ", "8–10 ק״מ", "4:10 לק״מ", "6×1000 מ׳".
 * The one way to show them: the number is read first and the unit after it, in Hebrew and in English,
 * whatever stands around it. The direction is in the elements only. No hidden mark enters the text, so
 * what is copied from here, or sent from the same formatter to a watch or a push, is unchanged.
 * No text shows nothing.
 */
export function Figure({ text: given, className }: { text: string | null | undefined; className?: string }) {
  const text = given ?? '';
  return <bdi dir={textDir(text)} className={cn(ONE_VALUE.test(text) && 'whitespace-nowrap', className) || undefined}><BidiText text={text} /></bdi>;
}
