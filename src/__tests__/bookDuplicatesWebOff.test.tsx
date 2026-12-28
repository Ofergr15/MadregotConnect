// @vitest-environment happy-dom
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOORS, MINE, WORKOUT, entry, stubNet, world, type Door } from './helpers/book-doors';

/**
 * `workout_book_no_duplicates` off: the server answers as it always did, and the page and what it sends are the same to the letter. The
 * snapshot was written by the commit before (4b10e198c), where this same file passes.
 */
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, title, children, footer }: { open: boolean; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}{footer}</div> : null) }));
vi.mock('@/components/WorkoutEditor', () => ({ WorkoutEditorPanel: ({ onChange }: { onChange: (w: unknown) => void }) => <button onClick={() => onChange(WORKOUT)}>save-day</button> }));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T10:00:00Z') }); stubNet(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const page = () => document.body.innerHTML.replace(/(?:_r_|:r|radix-)[\w:]+/g, 'ID');

const refused = { new: 'A workout by that name is already on this shelf', import: 'A workout by one of these names is already on the shelf' };
describe.each(Object.keys(DOORS) as Door[])('%s', (door) => {
  it.each<[string, () => Response]>([
    ['saved', () => (door === 'import' || door === 'fill' ? Response.json({ written: 1, skipped: 1 }) : Response.json({ entry: entry(MINE.id, 'שם שהוקלד') }))],
    ['refused', () => Response.json({ error: door === 'import' || door === 'fill' ? refused.import : refused.new }, { status: 409 })],
    ['failed', () => Response.json({ error: 'Failed to save the workout' }, { status: 500 })],
  ])('%s', async (_n, answer) => {
    world.answer = answer;
    await DOORS[door]();
    expect(world.sent.length).toBeGreaterThan(0);
    // An edit also says what the workout was when it was opened (server 40, no switch). Everything else is as in the snapshot.
    const sent = world.sent.map(({ body: { was, ...body }, ...rest }) => {
      expect(was).toEqual(door === 'edit' ? { name: MINE.name, kind: MINE.kind, notes: MINE.notes, steps: MINE.steps } : undefined);
      return { ...rest, body };
    });
    expect({ sent, page: page() }).toMatchSnapshot();
  });
});
