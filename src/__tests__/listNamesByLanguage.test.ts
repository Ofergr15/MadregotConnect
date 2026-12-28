// The names kept in Hebrew in a list (because a server, a picture or a comparison uses them) and the messages the
// website shows for them: in Hebrew letter for letter the same, in English no Hebrew.
import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ROUTED_KINDS } from '@/lib/notifications/routing';
import { DEVICE_KEY } from '@/lib/notifications/device-words';
import { alertWords } from '@/lib/notifications/alert-words';
import { FEATURE_META, FEATURE_ORDER, STATE_TAG } from '@/lib/stories/area';
import { AUDIENCE_TAG, GROUPS } from '@/lib/podium/model';
import { KIND_LABEL as RUN_KIND } from '@/lib/runs/meetups';
import { KIND_LABEL as FOLDER_KIND } from '@/lib/photos/folder-kind';
import { CELEBRATION_TYPES } from '@/lib/feed/celebration';
import { rolePreview } from '@/lib/role-views';
import { MANAGE_GROUPS } from '@/lib/admin/manage-groups';
import { findPlaces, PLACES } from '@/lib/search/places';
import { placeText } from '@/lib/search/places-en';
import { createTranslator } from 'next-intl';

type Ns = Record<string, unknown>;
const pairs: Array<[string, keyof typeof he, Array<[key: string, hebrew: string]>]> = [
  ['staff alerts', 'roleTabs', ROUTED_KINDS.flatMap((k): Array<[string, string]> => [[`alert_${k.kind}`, k.label], [`alertHint_${k.kind}`, k.hint]])],
  ['devices', 'pushHealth', Object.entries(DEVICE_KEY).map(([word, key]): [string, string] => [key, word])],
  ['stories', 'storiesHome', FEATURE_ORDER.map((f): [string, string] => [`feature_${f}`, FEATURE_META[f].title])],
  ['story states', 'storiesHome', Object.entries(STATE_TAG).map(([s, v]): [string, string] => [`state_${s}`, v.label])],
  ['podium groups', 'podiumOrder', GROUPS.map((g): [string, string] => [`group_${g.key}`, g.label])],
  ['kinds of run', 'runTogether', Object.entries(RUN_KIND).map(([k, v]): [string, string] => [`kind_${k}`, v])],
  ['celebrations', 'celebrationsPage', Object.entries(CELEBRATION_TYPES).map(([k, v]): [string, string] => [`kind_${k}`, v.label])],
  ['kinds of folder', 'photoFolders', Object.entries(FOLDER_KIND).map(([k, v]): [string, string] => [`kind_${k}`, v])],
];

describe.each(pairs)('%s', (_name, ns, rows) => {
  it('Hebrew as in the list, English with no Hebrew', () => {
    expect(rows.length).toBeGreaterThan(0);
    for (const [key, hebrew] of rows) {
      expect((he[ns] as Ns)[key], key).toBe(hebrew);
      expect((en[ns] as Ns)[key], key).toMatch(/^[^\u0590-\u05ff]+$/);
    }
  });
});

it('the podium audience tags', () => { expect(he.podiumCard.audience).toEqual(AUDIENCE_TAG); });

it('a staff alert with no message keeps the words the server sent', () => {
  const { alertName, alertHint } = alertWords(createTranslator({ locale: 'en', messages: en, namespace: 'roleTabs' }));
  expect([alertName({ kind: 'zz', label: 'L' }), alertHint({ kind: 'zz', label: 'L', hint: 'H' })]).toEqual(['L', 'H']);
  expect(alertName({ kind: 'store_order', label: 'L' })).toBe('Store order');
});

it('the line under the roles: from messages the same Hebrew as without them', () => {
  const t = createTranslator({ locale: 'he', messages: he, namespace: 'rolesPage' });
  const say = (key: string, v?: Record<string, string>) => t(key as 'title', v);
  for (const roles of [['runner'], ['coach'], ['admin', 'academy_manager']]) expect(rolePreview(roles, 'coach', say)).toEqual(rolePreview(roles, 'coach'));
});

it('the screens and settings search can open: Hebrew as in the list, English with no Hebrew, found in both', () => {
  const texts = [...PLACES.flatMap((p) => [p.label, p.sub]), ...MANAGE_GROUPS.flatMap((g) => [g.title, ...g.items.flatMap((i) => [i.label, i.sub ?? i.label])])];
  for (const x of texts) {
    expect(placeText('he', x)).toBe(x);
    expect(placeText('en', x), x).toMatch(/^[^\u0590-\u05ff]+$/);
  }
  const sizes = (q: string, locale?: string) => findPlaces({ role: 'athlete' }, q, 8, locale).map((p) => p.label);
  expect(sizes('clothing', 'en')).toEqual(['מידות ביגוד ונעליים']);
  expect(sizes('clothing')).toEqual([]);
  expect(sizes('ביגוד')).toEqual(['מידות ביגוד ונעליים']);
  // A name in English opens nothing the account may not open.
  expect(sizes('server errors', 'en')).toEqual([]);
});
