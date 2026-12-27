import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { overrideFor, toggled, weekTimeline, withOverride, type NotifOverride, type OverrideStore } from '@/lib/week-setup/model';

/** Switching a push off and on again must leave this week's text, hour and pack as they were. */
const WEEK = '2026-12-20', KEY = 'dayBefore:2', TODAY = '2026-12-20';
const PACK = '11111111-2222-4333-8444-555555555555';
const DEF = { title: 'ברירת מחדל', body: 'גוף רגיל', hour: 8 };

/** The push as both screens get it from the server, for what is stored now. */
function shown(store: OverrideStore) {
  const o = overrideFor(store, WEEK, 'dayBefore', 2);
  return { title: o?.title ?? DEF.title, body: o?.body ?? DEF.body, hour: o?.hour ?? DEF.hour, audience: o?.audience ?? null, defaultTitle: DEF.title, defaultBody: DEF.body, defaultHour: DEF.hour };
}
const tap = (store: OverrideStore, off: boolean) => withOverride(store, WEEK, KEY, JSON.parse(JSON.stringify(toggled(shown(store), off))), TODAY);

describe('off, then on', () => {
  it.each<[string, NotifOverride]>([
    ['title', { title: 'אחרת' }], ['text', { body: 'טקסט אחר' }], ['hour', { hour: 11 }], ['pack', { audience: PACK }],
    ['all four', { title: 'אחרת', body: 'טקסט אחר', hour: 11, audience: PACK }],
  ])('keeps the %s', (_n, change) => {
    const start = withOverride({}, WEEK, KEY, change, TODAY);
    const off = tap(start, true);
    expect(off[WEEK][KEY]).toEqual({ off: true, ...change });
    expect(tap(off, false)).toEqual(start);
  });

  it('a push nobody changed ends with nothing stored, so it does not read as changed', () => {
    const off = tap({}, true);
    expect(off[WEEK][KEY]).toEqual({ off: true });
    expect(tap(off, false)).toEqual({});
  });

  it('the week screen gets the default hour, to tell a changed hour from the regular one', () => {
    const rows = weekTimeline({
      weekStart: WEEK, teamDays: [2], dayBefore: { enabled: true, hour: 8 }, eveningBefore: { enabled: true, hour: 18 }, fired: new Set(),
      overrides: { [WEEK]: { 'eveningBefore:2': { hour: 20 } } }, approval: () => 'not_needed', copy: (stage) => ({ title: stage, body: 'x' }), custom: [],
    });
    expect(rows.filter((r) => r.stage !== 'weekStory').map((r) => [r.stage, r.hour, r.defaultHour])).toEqual([['dayBefore', 8, 8], ['eveningBefore', 20, 18]]);
  });
});

describe('the two screens', () => {
  it.each(['src/app/(app)/dashboard/notifications/approve/page.tsx', 'src/components/week-setup/WeekSetup.tsx'])('%s switches through toggled(), never with a bare { off }', (file) => {
    const src = readFileSync(file, 'utf8');
    expect(src).toContain('toggled({ ...');
    expect(src).not.toMatch(/put\([^)]*\{ off: true \}/);
    expect(src).not.toMatch(/value: on \? null/);
  });
});
