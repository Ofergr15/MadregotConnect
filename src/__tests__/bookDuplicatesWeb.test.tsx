// @vitest-environment happy-dom
import { cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { anywayNow, bookRefusal, notBrought } from '@/lib/academy/book-refusal';
import { DOORS, MINE, THERE, WORKOUT, button, entry, field, press, settle, stubNet, type, words, world, type Door } from './helpers/book-doors';

/** Item 159 on the website: "it is in the book already" in words, at every door. Off: bookDuplicatesWebOff.test.tsx. */
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, title, children, footer }: { open: boolean; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}{footer}</div> : null) }));
vi.mock('@/components/WorkoutEditor', () => ({ WorkoutEditorPanel: ({ onChange }: { onChange: (w: unknown) => void }) => <button onClick={() => onChange(WORKOUT)}>save-day</button> }));

beforeEach(stubNet);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const d = he.bookDuplicates;
const plain = (s: string, name = '') => s.replace(/<\/?b>/g, '').replace('{name}', name);
const refuse = (code: string, existing: unknown = { id: THERE.id, name: THERE.name }, status = 409) => () => Response.json({ error: 'English of the server', code, existing }, { status });
const NAME = he.academyWorkoutEditor.namePlaceholder;
const SINGLE: Door[] = ['new', 'edit', 'adjust', 'send', 'composer'];

describe.each(SINGLE)('%s', (door) => {
  const there = door === 'composer' ? { id: 'w1', name: 'שמונה שמור' } : { id: THERE.id, name: THERE.name };
  it('is there: says which, opens it in its place, and "save anyway" sends the same once more', async () => {
    world.answer = refuse('already_in_book', there);
    await DOORS[door]();
    expect(words()).toContain(plain(d.already, there.name));
    expect(words()).not.toContain('English of the server');
    await press(d.open);
    expect(words()).toContain(door === 'composer' ? 'שמונה שמור · ' : 'בפארק');
    const first = world.sent.at(-1)!;
    world.answer = () => Response.json({ entry: entry('e9', 'שם שהוקלד'), duplicatesChecked: true });
    await press(d.anyway);
    expect(world.sent.at(-1)).toEqual({ ...first, body: { ...first.body, saveAnyway: true } });
    expect(first.body).not.toHaveProperty('saveAnyway');
    expect(words()).not.toContain(plain(d.already, there.name));
  });
  it('the name is taken: no "save anyway", and whose name it is only when it was said', async () => {
    world.answer = refuse('name_taken', there);
    await DOORS[door]();
    expect(words()).toContain(plain(d.nameTaken, there.name));
    expect(button(d.anyway)).toBeUndefined();
    world.answer = refuse('name_taken', null);
    await DOORS[door]();
    expect(words()).toContain(d.nameTakenUnnamed);
    expect(button(d.open)).toBeUndefined();
  });
  it('no name that can be read', async () => {
    world.answer = refuse('name_missing', undefined, 400);
    await DOORS[door]();
    expect(words()).toContain(d.nameMissing);
  });
  it('saved and not compared: said, and never "there is none"', async () => {
    world.answer = () => Response.json({ entry: entry('e9', 'שם שהוקלד'), duplicatesChecked: false });
    await DOORS[door]();
    expect(words()).toContain(d.notCompared);
  });
  it('in English', async () => {
    world.locale = 'en';
    world.answer = refuse('already_in_book', there);
    await DOORS[door]();
    expect(words()).toContain(plain(en.bookDuplicates.already, there.name));
    expect(button(en.bookDuplicates.anyway)).toBeTruthy();
  });
});

describe('nothing typed is lost', () => {
  it('after a refusal the form is as it was; the existing one opens inside it; leaving asks first', async () => {
    world.answer = refuse('already_in_book');
    await DOORS.new();
    expect(field(NAME).value).toBe('שם שהוקלד');
    await press(d.open);
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    await press(d.goTo);
    expect(confirm.mock.calls).toEqual([[d.goToAsk]]);
    expect(field(NAME).value).toBe('שם שהוקלד');
    confirm.mockReturnValue(true);
    await press(d.goTo);
    expect(field(NAME).value).toBe(THERE.name);
    expect(words()).not.toContain(plain(d.already, THERE.name));
    expect(world.sent).toHaveLength(1);
  });
  it('one that cannot be opened: said, and the form stays', async () => {
    world.answer = refuse('already_in_book', { id: 'gone', name: 'x' });
    await DOORS.new();
    await press(d.open);
    expect(words()).toContain(d.openFailed);
    expect(field(NAME).value).toBe('שם שהוקלד');
  });
});

describe('after a send, where the screen has no name field', () => {
  const book = () => world.sent.filter(s => s.url === '/api/academy/library');
  const save = () => button(d.otherNameSave)!;
  it('a taken name: another one is written in the note and saved, and only the book is asked again', async () => {
    world.answer = refuse('name_taken');
    await DOORS.send();
    const first = book()[0];
    expect(field(d.otherNameLabel).value).toBe(first.body.name);
    expect(save().disabled).toBe(true);
    await type(d.otherNameLabel, 'גם תפוס');
    await press(d.otherNameSave);
    expect(field(d.otherNameLabel).value).toBe('גם תפוס');
    // An error of another kind: what was typed stays, and it can be tried again.
    await type(d.otherNameLabel, ' שם פנוי ');
    world.answer = () => Response.json({ error: 'x' }, { status: 500 });
    await press(d.otherNameSave);
    expect(field(d.otherNameLabel).value).toBe(' שם פנוי ');
    expect(words()).toContain(he.workoutBook.saveFailed);
    world.answer = () => Response.json({ entry: entry('e9', 'שם פנוי'), duplicatesChecked: true });
    await press(d.otherNameSave);
    expect(world.sent).toHaveLength(4);
    expect(book().at(-1)).toEqual({ ...first, body: { ...first.body, name: 'שם פנוי' } });
    expect(field(d.otherNameLabel)).toBeUndefined();
    expect(words()).toContain(he.workoutBook.savedToBook);
  });
  it('the new name, and the workout is there under another: "save anyway" goes with the new name', async () => {
    world.answer = refuse('name_taken');
    await DOORS.send();
    await type(d.otherNameLabel, 'שם פנוי');
    world.answer = refuse('already_in_book');
    await press(d.otherNameSave);
    expect(field(d.otherNameLabel)).toBeUndefined();
    await press(d.anyway);
    expect(book().at(-1)!.body).toMatchObject({ name: 'שם פנוי', saveAnyway: true });
  });
  it('there under this very name: a new name too', async () => {
    world.answer = refuse('already_in_book', { id: MINE.id, name: MINE.name });
    await DOORS.send();
    expect(button(d.anyway)).toBeUndefined();
    expect(field(d.otherNameLabel)).toBeTruthy();
  });
  it.each(['new', 'adjust', 'composer'] as Door[])('%s: no second name field', async (door) => {
    world.answer = refuse('name_taken');
    await DOORS[door]();
    expect(words()).toContain(plain(d.nameTaken, THERE.name));
    expect(field(d.otherNameLabel)).toBeUndefined();
  });
});

describe('when "save anyway" is offered', () => {
  it('not under the very name that is there, and not for steps that were changed since', async () => {
    world.answer = refuse('already_in_book', { id: MINE.id, name: 'שם  שהוקלד' });
    await DOORS.new();
    expect(button(d.anyway)).toBeUndefined();
    expect(words()).toContain(d.otherName);
    await type(NAME, 'שם אחר');
    expect(button(d.anyway)).toBeTruthy();
    fireEvent.click(button(he.academyWorkoutEditor.step_easy)!);
    await settle();
    expect(button(d.anyway)).toBeUndefined();
  });
  it('refused again: another name first', () => {
    const r = bookRefusal(409, { code: 'already_in_book', existing: null }, { name: 'A × 4', what: 's', anyway: true })!;
    expect(anywayNow(r, { name: 'a  × 4', what: 's' })).toBe('other-name');
    expect(anywayNow(r, { name: 'B', what: 's' })).toBe('yes');
  });
  it('only the codes of this rule, with their own status', () => {
    const sent = { name: '', what: '', anyway: false };
    for (const [status, code] of [[409, 'changed'], [409, 'toString'], [500, 'name_taken'], [409, undefined]] as const) expect(bookRefusal(status, { code }, sent)).toBeNull();
    expect(bookRefusal(409, null, sent)).toBeNull();
    expect(notBrought({ duplicates: [null, { key: 1 }, { key: 'k', code: 'else' }] })).toEqual([]);
  });
});

describe.each(['import', 'fill'] as const)('%s: which rows were not brought in', (door) => {
  const rows = [
    { key: 'k2', name: 'שני בספר', code: 'already_in_book', existing: { id: THERE.id, name: THERE.name } },
    { key: 'k3', name: 'שלישי', code: 'already_in_book', existing: null },
    { key: 'k4', name: 'רביעי', code: 'name_taken', existing: { id: MINE.id, name: MINE.name } },
  ];
  it('each by its name and what is there; one is saved anyway, by its key alone', async () => {
    world.answer = () => Response.json({ written: 1, skipped: 3, duplicates: rows, duplicatesChecked: false });
    await DOORS[door]();
    const list = () => [...document.querySelectorAll('section li')].map(li => li.textContent!);
    expect(list()).toHaveLength(3);
    expect(list()[0]).toContain(plain(d.rowInBook, THERE.name));
    expect(list()[1]).toContain(d.rowInBookUnnamed);
    expect(list()[2]).toContain(plain(d.rowNameTaken, MINE.name));
    expect(list()[2]).not.toContain(d.anyway);
    expect(words()).toContain(d.notCompared);
    world.answer = () => Response.json({ written: 1, skipped: 2, duplicates: rows.slice(1), duplicatesChecked: true });
    await press(d.anywayFor.replace('{name}', 'שני בספר'));
    expect(world.sent.at(-1)!.body).toEqual(door === 'fill' ? { action: 'fill', saveAnyway: ['k2'] } : { keys: ['k2'], kinds: { k2: 'easy' }, saveAnyway: ['k2'] });
    expect(list()).toHaveLength(2);
    // Another row was written, and this one is still left out: not saved.
    world.answer = () => Response.json({ written: 1, skipped: 2, duplicates: rows.slice(1) });
    await press(d.anywayFor.replace('{name}', 'שלישי'));
    expect(list()).toHaveLength(2);
    expect(list()[0]).toContain(d.rowFailed);
    // Not in an answer that does not say it was written, no list of what was left out, an error: nobody knows.
    for (const answer of [() => Response.json({ written: 0, skipped: 0, duplicates: [] }), () => Response.json({ written: 1, skipped: 0 }), () => Response.json({ error: 'x' }, { status: 500 })]) {
      world.answer = answer;
      await press(d.anywayFor.replace('{name}', 'שלישי'));
      expect(list()[0]).toContain(d.rowUnknown);
      expect(list()[0]).not.toContain(d.rowFailed);
    }
    // Refused again, now for its name.
    world.answer = () => Response.json({ written: 0, skipped: 1, duplicates: [{ ...rows[1], code: 'name_taken' }] });
    await press(d.anywayFor.replace('{name}', 'שלישי'));
    expect(list()[0]).toContain(d.rowNameTakenUnnamed);
    expect(list()[0]).toContain(d.rowFailed);
  });
});
