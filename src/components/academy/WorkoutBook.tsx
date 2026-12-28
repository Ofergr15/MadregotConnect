'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BookOpen, Copy, Download, Heart, Layers, Pencil, Plus, RotateCcw, Search } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useBookVocab, type BookVocab } from './libraryText';
import { WorkoutEditor, type WorkoutDraftPayload } from './WorkoutEditor';
import { BookImport } from './book/BookImport';
import { BookClassify, BookFill, unclassifiedOf } from './book/BookFill';
import { Shape } from './book/ui';
import { NotCompared } from './book/BookDuplicate';
import { bookRefusal, notCompared, type BookRefusal } from '@/lib/academy/book-refusal';
import { classifyShape } from '@/lib/academy/book-classify';
import { fromLibrarySteps } from '@/lib/academy/book-steps';
import { SaveFailed, LoadError, PartialNote } from '@/components/ui';
import {
  LIBRARY_KINDS,
  duplicateEntry,
  entryHeadline,
  entryShape,
  entryVolume,
  filterLibrary,
  type LibraryEntry,
  type LibraryKind,
  type LibraryScope,
} from '@/lib/academy/library';

// ── ספר האימונים ─────────────────────────────────────────────────────────────
//
// Section 4's workout book. Every decision about what a row MEANS lives in
// `lib/academy/library.ts` — the order, the shape badge, the volume, which efforts a session
// asks for — so nothing here sorts, sums or classifies. This file is the words and the
// pixels.
//
// The screen's one job is recognition. A coach opens it knowing the session they want and
// has to find it in about a second, which is why the badge on the leading edge is the
// STRUCTURE (`6×800`) and not the kind: the academy names its workouts by their structure,
// and a row whose badge reads "אינטרוולים" next to a name reading "אינטרוולים קלאסי" has
// spent its most valuable pixels repeating itself.
//
// Nothing on this screen shows a pace, and that absence is the feature rather than an
// omission. An entry holds `102% מהסף`, and the number a trainee runs does not exist until
// one is chosen — see the explainer box at the bottom, which is on the screen precisely
// because a coach looking for a pace and not finding one would otherwise assume it broke.
//
// Copy lives in messages/{he,en}.json under `academyBookList` (read here as `tb`, so the
// `workoutBook` key check in academyBookMessages.test.ts keeps reading `t` as that namespace).
// Kind and effort names come from ./libraryText's `useBookVocab`.

type ListT = ReturnType<typeof useTranslations<'academyBookList'>>;
const bdi = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

function effortLabel(steps: LibraryEntry['steps'], tb: ListT, vocab: BookVocab): React.ReactNode {
  const headline = entryHeadline(steps);
  if (!headline) return null;
  if (headline.kind === 'hr') {
    // As percentages of max heart rate, for the same reason the paces are percentages of
    // threshold: one entry is read by every trainee, so it cannot hold anyone's bpm.
    const { minPct, maxPct } = headline;
    if (minPct === null && maxPct === null) return tb('hr');
    const range = `${minPct ?? maxPct}${maxPct !== null && minPct !== null ? `–${maxPct}` : ''}`;
    return tb.rich('hrRange', { range, bdi });
  }
  const named = vocab.zone(headline.zone);
  if (named) return named;
  return tb.rich('pctOfThreshold', { pct: String(headline.fastPct), bdi });
}

/** `8300` → `8.3`, `12000` → `12`. Kilometres, because nobody scans a book in metres. */
function km(metres: number): string {
  const value = metres / 1000;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/**
 * How often this entry has been run, in words.
 *
 * Grammatical rather than the mockup's shorthand (`הרצה 28 פעם`): the number is variable and
 * "פעם" next to anything but 1 is wrong in Hebrew. Zero is stated as never run rather than
 * as `0` — a fresh entry is not a neglected one, and it is the state every entry starts in.
 *
 * Short, because it is the last of three things on a line 182px wide at 375px: `הורץ 9 פעמים`
 * was the wording that pushed the heart-rate row past its own width in the audit, and this
 * line truncates from the end, so the longer phrasing cost the count itself.
 */
function countLabel(count: number, tb: ListT): React.ReactNode {
  if (count === 0) return tb('neverRun');
  return tb.rich('runs', { n: count, bdi });
}

/** The pure view. Split out so the audit harness mounts exactly what ships. */
export function BookList({
  entries,
  scope,
  onScope,
  onDuplicate,
  onNew,
  onEdit,
  canEdit,
  busyId,
}: {
  entries: LibraryEntry[];
  scope: LibraryScope;
  onScope: (next: LibraryScope) => void;
  onDuplicate?: (entry: LibraryEntry) => void;
  onNew?: () => void;
  onEdit?: (entry: LibraryEntry) => void;
  /** Whether this viewer may write to the row at all — a mentor may not touch the canon. */
  canEdit?: (entry: LibraryEntry) => boolean;
  busyId?: string | null;
}) {
  const tb = useTranslations('academyBookList');
  const vocab = useBookVocab();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<LibraryKind | null>(null);

  // The whole shelf's size, not the filtered count: the header answers "how big is my book",
  // and a number that drops to 2 while you type is answering a different question.
  const shelfSize = useMemo(
    () => entries.filter(e => e.scope === scope).length,
    [entries, scope],
  );
  const shown = useMemo(
    () => filterLibrary(entries, { scope, kind, query }),
    [entries, scope, kind, query],
  );

  return (
    <div className="space-y-3" dir="rtl">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-ink-500">
          {tb.rich('saved', { n: shelfSize, bdi })}
        </p>
        {/* שלי / אקדמיה. Two shelves rather than one, which is the structural answer to
            "is the book yours or the academy's": a mentor writes on their own shelf and
            pushes from the canon, and a workout from the canon is one Ofer already approved. */}
        <div className="flex rounded-pill bg-page p-0.5">
          {(['mine', 'academy'] as LibraryScope[]).map(value => (
            <button
              key={value}
              type="button"
              onClick={() => onScope(value)}
              // 44px of height on a two-item segmented control, the same as RecordTest's:
              // switching shelves is the most-used control on the screen and it sat at 24px.
              className={cn(
                'min-h-[44px] rounded-pill px-4 text-[13px] font-semibold transition-colors',
                scope === value ? 'bg-card text-ink-900 shadow-sm' : 'text-ink-500',
              )}
            >
              {value === 'mine' ? tb('scopeMine') : tb('scopeAcademy')}
            </button>
          ))}
        </div>
      </div>

      {/* No search and no chips over an empty shelf: six ways to filter nothing is an invitation
          to conclude the book is broken rather than empty. */}
      {shelfSize > 0 && (
      <div className="flex h-11 items-center gap-2 rounded-card bg-card px-3">
        <Search className="h-4 w-4 shrink-0 text-ink-400" />
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          // The field has no visible label — the magnifier is the label — so the name is here.
          aria-label={tb('searchLabel')}
          // Not "או מרחק" as the mockup's placeholder has it: the search deliberately does
          // not match step distances, because '2000' is the warmup of nearly every entry and
          // a box that answers every query with "everything" is not a search box. Promising
          // it in the placeholder would make that a bug report instead of a decision.
          placeholder={tb('searchPlaceholder')}
          // `text-[16px]`, not `text-sm`: iOS Safari zooms the whole page in when a field under
          // 16px takes focus, and the layout then jumps while the coach is typing.
          // `self-stretch`, so the tappable box is the whole 44px row and not the 22px of text
          // inside it — the audit measures the element, and a thumb lands on the element.
          className="min-w-0 flex-1 self-stretch bg-transparent text-[16px] text-ink-900 outline-none placeholder:text-ink-400"
        />
      </div>
      )}

      {shelfSize > 0 && (
      <div className="flex flex-wrap gap-1.5">
        {LIBRARY_KINDS.map(value => (
          <button
            key={value}
            type="button"
            onClick={() => setKind(kind === value ? null : value)}
            aria-pressed={kind === value}
            className={cn(
              // 44px, wrapping onto a second line rather than staying one row of 24px pills:
              // six chips is six chances to filter the book to the wrong thing with a thumb.
              'h-11 min-w-[44px] rounded-pill px-3 text-[13px] font-semibold transition-colors',
              // `ink-700`, not the `ink-600` this first had: there is no 600 in the ramp
              // (900 / 700 / 500 / 400), and a dead Tailwind class fails silently — the
              // chips would have rendered in the inherited colour and looked deliberate.
              kind === value ? 'bg-brand-600 text-white' : 'bg-card text-ink-700',
            )}
          >
            {vocab.kind(value)}
          </button>
        ))}
      </div>
      )}

      {shown.length === 0 ? (
        <p className="py-6 text-center text-xs text-ink-400">
          {shelfSize === 0
            ? (scope === 'mine' ? tb('emptyMine') : tb('emptyAcademy'))
            : tb('noMatch')}
        </p>
      ) : (
        <div className="space-y-1.5">
          {shown.map(entry => (
            <Row
              key={entry.id}
              entry={entry}
              onDuplicate={onDuplicate}
              onEdit={canEdit && !canEdit(entry) ? undefined : onEdit}
              busy={busyId === entry.id}
            />
          ))}
        </div>
      )}

      {/* The footer button, where the mockup puts it: under the shelf, so the answer to "the
          session I want is not here" is one thumb-reach from where the coach just failed to
          find it. */}
      {onNew && (
        <button
          type="button"
          onClick={onNew}
          className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-card bg-brand-600 text-sm font-bold text-white"
        >
          <Plus className="h-4 w-4" />
          {tb('newWorkout')}
        </button>
      )}

      {/* On the screen and not only in the mockup. A coach looking for the pace of a session
          and finding none has to be told that the absence is the design, or the first
          conclusion is that the entry is broken — and the second is to write the pace into
          the name, which is exactly the per-runner workout the book replaces. */}
      <div className="rounded-card bg-brand-600/10 px-3.5 py-3">
        <p className="flex items-start gap-2 text-xs text-brand-600">
          <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {tb.rich('explainer', { bold: (chunks) => <span className="font-bold">{chunks}</span>, bdi })}
          </span>
        </p>
      </div>

      {/* Only when there is an order to explain. Over an empty shelf it reads as a caption for
          a list that failed to load. */}
      {shown.length > 0 && (
        <p className="text-center text-xs text-ink-400">{tb('orderNote')}</p>
      )}
    </div>
  );
}

function Row({
  entry,
  onDuplicate,
  onEdit,
  busy,
}: {
  entry: LibraryEntry;
  onDuplicate?: (entry: LibraryEntry) => void;
  onEdit?: (entry: LibraryEntry) => void;
  busy?: boolean;
}) {
  const tb = useTranslations('academyBookList');
  const vocab = useBookVocab();
  const shape = entryShape(entry.steps);
  // The workout's drawing, as on the day's plan and the classify review — the book showed
  // only names (Ofer 10-24). classifyShape always has bars (the name when steps can't be read).
  const bars = useMemo(() => classifyShape(fromLibrarySteps(entry.steps), entry.name, entry.kind), [entry.steps, entry.name, entry.kind]);
  const { distanceM, durationSec } = entryVolume(entry.steps);
  const effort = effortLabel(entry.steps, tb, vocab);

  return (
    <div className={cn('flex items-center gap-3 rounded-card bg-card px-3 py-3 text-right', busy && 'opacity-50')}>
      {/* The structure, on the leading edge, because that is what a coach recognises the
          session by before reading anything. band-3 for the heart-rate sessions — the
          academy's one warning-free accent that is not brand blue — so the entries that
          need no threshold to push are visible at a glance.

          A session with no shape gets NO badge, which is what the mockup does and what
          `entryShape` returns null to say. This first printed a blue `רצוף` pill instead, and
          the screenshot was the argument against it: four of seven rows carried the same pill,
          so the column of badges stopped being scannable — which is the badge's only job. */}
      {shape && (
        <span
          className={cn(
            'flex shrink-0 items-center gap-1 rounded-pill px-2 py-1 text-xs font-semibold',
            shape.kind === 'hr' ? 'bg-band-3/10 text-band-3-ink' : 'bg-brand-600/10 text-brand-600',
          )}
        >
          {shape.kind === 'hr'
            ? <><Heart className="h-3 w-3" />{tb('hr')}</>
            : <><BookOpen className="h-3 w-3" /><bdi dir="ltr">{shape.count}×{shape.distanceM}</bdi></>}
        </span>
      )}

      {/* The row body IS the edit control, and nothing else would fit: three icon buttons at
          44px each is 132px of a 375px row, on a list whose rows are told apart by names that
          already truncate. An entry this viewer may not write to is not a button at all —
          `canEdit` withholds `onEdit` rather than showing one that 404s. Archive lives inside
          the editor for the same reason: one control here, and the destructive one is a step
          further in. */}
      <div
        // 44px on the BODY once it is the control, and not only on the row: the row's `py-3`
        // belongs to the row, so the two lines of text measured 38px on their own — and the
        // text is what a thumb lands on.
        className={cn('min-w-0 flex-1', onEdit && 'flex min-h-[44px] flex-col justify-center')}
        {...(onEdit ? {
          role: 'button' as const,
          tabIndex: 0,
          onClick: () => onEdit(entry),
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onEdit(entry); }
          },
          'aria-label': tb('editAria', { name: entry.name }),
        } : {})}
      >
        {/* The name gets the whole line. The author used to sit beside it and cost it 50px of
            the 200 it has — on a list whose rows are told apart by their names. */}
        {/* The name in its own `truncate` span and not on the flex row: an ellipsis needs a
            block to clip, and a bare text node beside an icon is an anonymous flex item that
            simply overflows instead. */}
        {/* TWO lines, not one. `truncate` cut "קצרים לפני תחרות — שבוע ההתחדדות האחרון" at 166px
            of the 275 it wants, and the half it dropped is the half that says WHICH taper week.
            A library is chosen from by name, so a second line costs less than an ellipsis;
            `line-clamp-2` still puts a ceiling on it, so a pasted paragraph cannot push the row
            open. `items-start` keeps the pencil on the first line instead of centring it against
            a two-line block. */}
        <p className="flex items-start gap-1 text-sm font-bold text-ink-900">
          <span className="line-clamp-2" dir="auto">{entry.name}</span>
          {onEdit && <Pencil className="mt-1 h-3 w-3 shrink-0 text-ink-400" aria-hidden />}
        </p>
        {/* One measure of size, not two. A session written in minutes is a session whose
            kilometres are its warmup — the mockup's own heart-rate row prints no distance at
            all — and printing both ran the line past its width, which wraps it to a second row
            and pushes the use count there. The author of a canon entry is not here for the same
            reason: it was the item this line lost first. */}
        <p className="mt-0.5 break-words text-xs leading-relaxed text-ink-500">
          {durationSec > 0
            ? <>{tb.rich('minutes', { n: Math.round(durationSec / 60), bdi })} · </>
            : distanceM > 0 ? <>{tb.rich('km', { km: km(distanceM), bdi })} · </> : null}
          {effort && <>{effort} · </>}
          {entry.kindConfirmed === false && <span className="font-bold text-[#8A4308]">{tb('unclassified')} · </span>}
          {countLabel(entry.useCount, tb)}
        </p>
        {bars.length > 0 && <div className="mt-1.5"><Shape bars={bars} /></div>}
      </div>

      {onDuplicate && (
        <button
          type="button"
          onClick={() => onDuplicate(entry)}
          // 44px of tappable height, laid out so the icon still reads as a small control:
          // the audit measures the TAP TARGET, and an icon button sized to its glyph is the
          // finding it raises most often.
          aria-label={tb('duplicateAria', { name: entry.name })}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink-400 active:bg-page"
        >
          <Copy className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

interface Viewer {
  athleteId: string | null;
  isManager: boolean;
}

/** What the editor is open on. `null` is the list. */
type Editing = { mode: 'new'; from?: LibraryEntry } | { mode: 'edit'; entry: LibraryEntry };

/** The fetching wrapper. Staff-only screen, so it does not guard on identity here. */
export function WorkoutBook() {
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [viewer, setViewer] = useState<Viewer>({ athleteId: null, isManager: false });
  const [error, setError] = useState<string | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [scope, setScope] = useState<LibraryScope>('mine');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<BookRefusal | null>(null);
  const [unread, setUnread] = useState(false);
  const [resetFailed, setResetFailed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [filling, setFilling] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [resetting, setResetting] = useState(false);
  const t = useTranslations('workoutBook');
  const tb = useTranslations('academyBookList');

  const reload = useCallback(async (isCancelled: () => boolean = () => false) => {
    try {
      const res = await fetch('/api/academy/library', { headers: await apiHeaders() });
      const data = await res.json();
      if (isCancelled()) return;
      if (!res.ok) { setError(data?.error || tb('loadFailed')); return; }
      setError(null);
      setNotSetUp(!!data.tableMissing);
      setEntries((data.entries || []) as LibraryEntry[]);
      if (data.viewer) setViewer(data.viewer as Viewer);
    } catch {
      if (!isCancelled()) setError(tb('loadFailed'));
    }
  }, [tb]);

  useEffect(() => {
    let cancelled = false;
    void reload(() => cancelled);
    return () => { cancelled = true; };
  }, [reload]);

  /**
   * A row is this coach's to write when it is on their own shelf, or when they hold the canon.
   *
   * The same rule the route enforces, restated here only to decide what to DRAW — the route
   * stays the authority, and it answers a write you may not make with 404. Drawing a control
   * that 404s is the one thing this must not do: the coach's reading of that is not "I may not
   * edit the canon", it is "the book is broken".
   */
  const canEdit = (entry: LibraryEntry) =>
    entry.scope === 'academy' ? viewer.isManager : entry.ownerId === viewer.athleteId;

  const save = async (payload: WorkoutDraftPayload, saveAnyway = false) => {
    setSaving(true);
    setSaveError(null);
    setRefusal(null);
    try {
      const read = editing?.mode === 'edit' ? editing.entry : undefined, editingId = read?.id ?? null;
      const res = await fetch('/api/academy/library', {
        method: editingId ? 'PATCH' : 'POST',
        headers: { ...(await apiHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(editingId ? { id: editingId, action: 'edit', was: read && { name: read.name, kind: read.kind, notes: read.notes, steps: read.steps } } : {}), ...payload, ...(saveAnyway ? { saveAnyway } : {}) }),
      });
      const data = await res.json();
      if (res.status === 409 && data?.code === 'conflict') {
        // Another coach saved it meanwhile. What was typed stays on the page; the list behind it holds the workout as it is now.
        setSaveError(tb('changedMeanwhile'));
        const now = data.entry as LibraryEntry | undefined;
        if (now) setEntries(list => (list || []).map(e => (e.id === now.id ? now : e)));
        return;
      }
      if (!res.ok) {
        const refused = bookRefusal(res.status, data, { name: payload.name, what: JSON.stringify(payload.steps), anyway: saveAnyway });
        if (refused) setRefusal(refused); else setSaveError(data?.error || tb('saveFailed'));
        return;
      }
      setUnread(notCompared(data));
      const saved = data.entry as LibraryEntry;
      setEntries(list => {
        const rest = (list || []).filter(e => e.id !== saved.id);
        return [...rest, saved];
      });
      // Onto the shelf it actually landed on, so the coach sees the row they just wrote
      // rather than an unchanged list — an academy entry saved from the `שלי` tab is
      // otherwise invisible the moment it is saved.
      setScope(saved.scope);
      setEditing(null);
    } catch {
      setSaveError(tb('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const archive = async (entry: LibraryEntry) => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch('/api/academy/library', {
        method: 'PATCH',
        headers: { ...(await apiHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: entry.id, action: 'archive' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setSaveError(data?.error || tb('archiveFailed')); return; }
      setEntries(list => (list || []).filter(e => e.id !== entry.id));
      setEditing(null);
    } catch {
      setSaveError(tb('archiveFailed'));
    } finally {
      setSaving(false);
    }
  };

  /** Opens the editor, or with `null` the list, with nothing left of the save before it. */
  const startEdit = (next: Editing | null) => {
    setSaveError(null); setRefusal(null); setUnread(false); setEditing(next);
  };

  /** From "it is in the book already" to that workout: its editor, or its shelf for whoever may not write to it. */
  const goTo = (entry: LibraryEntry) => {
    setEntries(list => [...(list || []).filter(e => e.id !== entry.id), entry]);
    setScope(entry.scope);
    startEdit(canEdit(entry) ? { mode: 'edit', entry } : null);
  };

  /**
   * Duplicate. Opens the editor rather than writing a row.
   *
   * The point of duplicating is almost always to change something, and the change belongs in
   * front of the coach rather than behind a second tap on a row they have not read. It also
   * puts the shelf's unique index where it can be answered: a copy of a canon entry lands on
   * `שלי` and usually does not collide, and when it does the 409 arrives as a sentence about
   * the name in a form that has a name field, not as a failed tap on a list.
   *
   * `duplicateEntry` still builds it, because it is the thing that deep-clones the steps —
   * sharing the array would let an edit here rewrite the entry it was copied from.
   */
  const duplicate = (entry: LibraryEntry) => {
    startEdit({ mode: 'new', from: { ...entry, ...duplicateEntry(entry, viewer.athleteId ?? '') } });
  };

  const unclassifiedCount = entries ? unclassifiedOf(entries).length : 0;

  // A re-read that failed after a save keeps the book on screen.
  if (error && !entries) return <LoadError title={tb('loadFailed')} onRetry={() => { setError(null); void reload(); }} />;
  // Said plainly rather than as an empty book: migration 109 is pasted in by hand, and a
  // screen that looks merely empty is one nobody thinks to go and apply a migration for.
  if (notSetUp) {
    return <p className="py-6 text-center text-xs text-ink-400">{tb('notSetUp')}</p>;
  }
  if (!entries) return <p className="py-6 text-center text-xs text-ink-400">{tb('loading')}</p>;

  if (editing) {
    const entry = editing.mode === 'edit' ? editing.entry : editing.from;
    return (
      <WorkoutEditor
        // Remounted per entry, so the fields hold the workout that was opened and not the one
        // before it: the editor's state is seeded from `initial` once, by design.
        key={editing.mode === 'edit' ? editing.entry.id : `new:${entry?.id ?? ''}`}
        initial={entry}
        canWriteCanon={viewer.isManager}
        saving={saving}
        error={saveError}
        refusal={refusal}
        onGoTo={goTo}
        onSave={save}
        onArchive={editing.mode === 'edit' ? () => archive(editing.entry) : undefined}
        onCancel={() => startEdit(null)}
      />
    );
  }

  return (
    <>
      {error && <PartialNote text={tb('loadFailed')} onRetry={() => { setError(null); void reload(); }} />}
      {/* The manager's one-time door: every workout the app already holds, reviewed, into
          the canon (book v3). Nothing is written until the review screen's button. */}
      {viewer.isManager && (
        <div className="mb-3 space-y-2">
          {/* The history fill (Ofer, 2026-10-20): every session ever written, in one go, each
              one waiting for a person to choose its type. The reviewed import stays beside it
              for a manager who wants to pick row by row. */}
          <button
            type="button"
            onClick={() => setFilling(true)}
            className="flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-card bg-brand-600 text-sm font-extrabold text-white"
          >
            <Layers className="h-4 w-4" />
            {t('fill.open')}
          </button>
          {unclassifiedCount > 0 && (
            <button
              type="button"
              onClick={() => setClassifying(true)}
              className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-card bg-[#FFF4E5] text-sm font-extrabold text-[#8A4308]"
            >
              {t('classify.open', { n: unclassifiedCount })}
            </button>
          )}
          {/* "Everything I marked — over again from zero" (Ofer 10-23): every entry back to
              unconfirmed, its type the new detection; the classify screen then opens on it. */}
          {(entries?.length ?? 0) > 0 && (
            <button
              type="button"
              disabled={resetting}
              onClick={async () => {
                if (!window.confirm(tb('resetConfirm'))) return;
                setResetting(true);
                setResetFailed(false);
                try {
                  const res = await fetch('/api/academy/library/classify', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ action: 'reset' }) });
                  if (res.ok) { await reload(); setClassifying(true); }
                  else setResetFailed(true);
                } catch {
                  setResetFailed(true);
                } finally { setResetting(false); }
              }}
              className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-card bg-card text-sm font-bold text-ink-700 disabled:opacity-50"
            >
              {resetting ? '…' : <><RotateCcw className="h-4 w-4" aria-hidden />{tb('reset')}</>}
            </button>
          )}
          {resetFailed && <SaveFailed text={t('classify.failed')} className="text-center" />}
          <button
            type="button"
            onClick={() => setImporting(true)}
            className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-card bg-card text-sm font-bold text-brand-600"
          >
            <Download className="h-4 w-4" />
            {t('import.open')}
          </button>
        </div>
      )}
      {unread && <div className="mb-3"><NotCompared /></div>}
      <BookList
        entries={entries}
        scope={scope}
        onScope={setScope}
        onNew={() => startEdit({ mode: 'new' })}
        onEdit={entry => startEdit({ mode: 'edit', entry })}
        onDuplicate={duplicate}
        canEdit={canEdit}
      />
      <BookImport open={importing} onClose={() => setImporting(false)} onImported={() => void reload()} />
      {filling && <BookFill onClose={() => setFilling(false)} onFilled={() => { setScope('academy'); void reload(); }} />}
      {classifying && (
        <BookClassify
          entries={entries}
          onClose={() => setClassifying(false)}
          onClassified={saved => setEntries(list => (list || []).map(e => (e.id === saved.id ? saved : e)))}
        />
      )}
    </>
  );
}
