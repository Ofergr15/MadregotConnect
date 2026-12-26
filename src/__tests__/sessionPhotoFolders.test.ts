import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The automatic photo folder (Ofer, 2026-10-18): the quality days picked on the
 * weekly plan get a Drive folder at 20:00 the evening before; the next morning,
 * once photos are in it, the card goes up by itself. Drive, the plan, the album
 * fetch and the push are stubbed; the schedule and the "never twice" are real.
 */
const h = vi.hoisted(() => ({
  ensureDayFolder: vi.fn(async (_d: unknown, date: string) => ({ id: `folder-${date}`, link: `https://drive.google.com/drive/folders/folder-${date}` })),
  qualityDays: new Set<string>(),
  photos: 0,
  notify: vi.fn(async () => ({ subscriptions: 1, delivered: 1 })),
  settings: {} as Record<string, string>,
  cards: [] as Array<{ id: string; payload: Record<string, unknown>; media: unknown[] | null }>,
}));

vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => ({}), ensureDayFolder: h.ensureDayFolder }));
vi.mock('@/lib/quality-session/server', () => ({
  loadQualityWorkout: async (_s: unknown, date: string) => (h.qualityDays.has(date) ? { name: 'עליות', type: 'intervals' } : null),
}));
vi.mock('@/lib/quality-session/access', () => ({ storyEditorIds: async () => ['editor-1'], qualitySessionRecipientIds: async () => ['editor-1', 'super-1'] }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.notify }));
const staff = vi.hoisted(() => ({ notifyStaff: vi.fn(async (_o: unknown) => ({ recipients: 2, sent: 2 })) }));
vi.mock('@/lib/notifications/staff', () => staff);
// Since 10-20 the folder is read through the Drive API, subfolders included.
vi.mock('@/lib/photos/drive-browse', () => ({
  THUMB: 480,
  folderPhotosNow: async () => Array.from({ length: h.photos }, (_, i) => ({ id: `photo${i}`, w: 1, h: 1, at: null })),
  signedImageUrl: (id: string) => `/img/${id}`,
}));
vi.mock('@/lib/quality-session/album-fetch', () => ({
  pullDrivePhotos: async (_s: unknown, ids: string[], o: { max: number; skip?: number }) => (ids.length > (o.skip ?? 0)
    ? { ok: true, found: ids.length, media: ids.slice(o.skip ?? 0).slice(0, o.max).map((id) => ({ path: id, url: 'x', w: 1, h: 1 })) }
    : { ok: false, error: 'no-photos' }),
  albumPhotoUrls: async () => (h.photos ? { ok: true, urls: Array.from({ length: h.photos }, (_, i) => `u${i}`) } : { ok: false, error: 'no-photos' }),
  pullAlbumPhotos: async (_s: unknown, _l: string, o: { max: number; skip?: number }) => ({
    ok: true, found: h.photos,
    media: Array.from({ length: Math.min(o.max, h.photos - (o.skip ?? 0)) }, (_, i) => ({ path: `p${(o.skip ?? 0) + i}`, url: 'x', w: 1, h: 1 })),
  }),
}));

/** Just enough of supabase-js for app_settings, athletes, attendance and feed_items. */
function db() {
  const q = (table: string) => {
    const f: Record<string, unknown> = {};
    let insert: Record<string, unknown> | null = null;
    let update: Record<string, unknown> | null = null;
    const api: Record<string, unknown> = {
      select: () => api, is: () => api, limit: () => api, order: () => api, range: () => api,
      eq: (k: string, v: unknown) => { f[k] = v; return api; },
      upsert: async (row: { key: string; value: string }) => { h.settings[row.key] = row.value; return { error: null }; },
      insert: (row: Record<string, unknown>) => { insert = row; return api; },
      update: (row: Record<string, unknown>) => { update = row; return api; },
      single: async () => {
        const id = `card-${h.cards.length + 1}`;
        h.cards.push({ id, payload: insert!.payload as Record<string, unknown>, media: insert!.media as unknown[] });
        return { data: { id }, error: null };
      },
      maybeSingle: async () => {
        if (table === 'app_settings') return { data: h.settings[f.key as string] ? { value: h.settings[f.key as string] } : null };
        if (table === 'athletes') return { data: { id: 'super-1' } };
        if (table === 'feed_items') return { data: h.cards.find(c => c.payload.date === f['payload->>date']) ?? null };
        return { data: null };
      },
      then: (res: (v: unknown) => unknown) => {
        if (update && table === 'feed_items') {
          const c = h.cards.find(x => x.id === f.id)!; Object.assign(c, update);
        }
        return Promise.resolve({ data: table === 'athletes' ? [{ id: 'runner-1' }, { id: 'runner-2' }] : table === 'workout_attendance' ? [{ athlete_id: 'runner-1' }, { athlete_id: 'runner-2' }] : [], error: null }).then(res);
      },
    };
    return api;
  };
  return { from: q } as never;
}

const { runSessionPhotoFolders, folderName, FOLDER_LEDGER_KEY, publishSessionPhotos, approveSessionPhotos, SessionPhotosBusyError } = await import('@/lib/quality-session/photos-server');
const at = (iso: string) => new Date(iso); // Israel is UTC+3 in October

beforeEach(() => {
  h.ensureDayFolder.mockClear(); h.notify.mockClear();
  h.qualityDays = new Set(['2026-10-20']); h.photos = 0; h.settings = {}; h.cards = [];
});

describe('the evening before a quality day', () => {
  it('nothing before 20:00', async () => {
    expect(await runSessionPhotoFolders(db(), at('2026-10-19T16:30:00Z'))).toEqual([]); // 19:30
    expect(h.ensureDayFolder).not.toHaveBeenCalled();
  });

  it('at 20:00: one folder named for the day, and the editors are told — once', async () => {
    const s = db();
    expect(await runSessionPhotoFolders(s, at('2026-10-19T17:00:00Z'))).toEqual(['sessionFolder:2026-10-20']);
    expect(h.ensureDayFolder).toHaveBeenCalledWith(expect.anything(), '2026-10-20', 'אימון איכות · שלישי 20.10');
    expect(h.notify.mock.calls.map(c => (c as unknown as [{ athleteId: string }])[0].athleteId).sort()).toEqual(['editor-1', 'super-1']);
    await runSessionPhotoFolders(s, at('2026-10-19T17:05:00Z'));
    expect(h.ensureDayFolder).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(2);
  });

  it('a day that is not a quality day gets no folder', async () => {
    h.qualityDays = new Set();
    expect(await runSessionPhotoFolders(db(), at('2026-10-19T17:00:00Z'))).toEqual([]);
  });

  it('names the folder for the day and its date', () => {
    expect(folderName('2026-10-13')).toBe('אימון איכות · שלישי 13.10');
  });
});

describe('folders on their own time (folders-plan, 10-20)', () => {
  const ledger = (v: object) => { h.settings[FOLDER_LEDGER_KEY] = JSON.stringify(v); };

  it('a folder scheduled by hand is made when its time comes, not before', async () => {
    h.qualityDays = new Set();
    ledger({ '2026-10-24': { folderId: '', link: '', manual: true, name: 'מירוץ הלילה', createAt: '2026-10-22T09:30' } });
    expect(await runSessionPhotoFolders(db(), at('2026-10-22T06:00:00Z'))).toEqual([]); // 09:00
    expect(await runSessionPhotoFolders(db(), at('2026-10-22T06:30:00Z'))).toEqual(['sessionFolder:2026-10-24']);
    expect(h.ensureDayFolder).toHaveBeenCalledWith(expect.anything(), '2026-10-24', 'מירוץ הלילה');
  });

  it('a plan day moved to the morning of the session waits past 20:00 the evening before', async () => {
    ledger({ '2026-10-20': { folderId: '', link: '', createAt: '2026-10-20T06:00' } });
    expect(await runSessionPhotoFolders(db(), at('2026-10-19T17:00:00Z'))).toEqual([]);
    expect(await runSessionPhotoFolders(db(), at('2026-10-20T03:00:00Z'))).toEqual(['sessionFolder:2026-10-20']);
  });

  it('a race is made only once switched on (skipped: false)', async () => {
    h.qualityDays = new Set();
    ledger({ '2026-10-20': { folderId: '', link: '', name: 'מרתון תל אביב', skipped: false } });
    expect(await runSessionPhotoFolders(db(), at('2026-10-19T17:00:00Z'))).toEqual(['sessionFolder:2026-10-20']);
  });

  it('a scheduled folder with "tell the editors" off tells nobody', async () => {
    h.qualityDays = new Set();
    ledger({ '2026-10-20': { folderId: '', link: '', manual: true, name: 'x', notifyEditors: false, createAt: '2026-10-19T08:00' } });
    await runSessionPhotoFolders(db(), at('2026-10-19T06:00:00Z'));
    expect(h.ensureDayFolder).toHaveBeenCalledTimes(1);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('suggests #טסט from the workout name', async () => {
    const { suggestedTags } = await import('@/lib/quality-session/photos-server');
    expect(suggestedTags('טסט 5 ק"מ')).toEqual(['טסט']);
    expect(suggestedTags('חצי מרתון ירושלים')).toEqual(['חצי מרתון']);
    expect(suggestedTags('עליות')).toEqual([]);
  });
});

describe('the morning of the quality day', () => {
  const morning = async (auto = true) => {
    const s = db();
    await runSessionPhotoFolders(s, at('2026-10-19T17:00:00Z'));
    h.notify.mockClear();
    // These look at "לפרסם לבד" (publish by itself); approval, the default, has its own tests.
    if (auto) {
      const ledger = JSON.parse(h.settings[FOLDER_LEDGER_KEY]);
      ledger['2026-10-20'].autoPublish = true;
      h.settings[FOLDER_LEDGER_KEY] = JSON.stringify(ledger);
    }
    return s;
  };

  it('an empty folder publishes nothing', async () => {
    const s = await morning();
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:00:00Z'))).toEqual([]); // 08:00
    expect(h.cards).toHaveLength(0);
  });

  it('photos in the folder: the card goes up with the first six, and the club is told', async () => {
    const s = await morning();
    h.photos = 9;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:00:00Z'))).toEqual(['sessionPhotos:2026-10-20']);
    expect(h.cards).toHaveLength(1);
    expect(h.cards[0].media).toHaveLength(6);
    expect(h.cards[0].payload.link).toBe('https://drive.google.com/drive/folders/folder-2026-10-20');
    expect(h.notify).toHaveBeenCalledTimes(2); // runner-1, runner-2
  });

  it('photos that arrive later fill the card up to six, without another push', async () => {
    const s = await morning();
    h.photos = 2;
    await runSessionPhotoFolders(s, at('2026-10-20T05:00:00Z'));
    h.notify.mockClear(); h.photos = 8;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:30:00Z'))).toEqual(['sessionPhotosMore:2026-10-20']);
    expect(h.cards).toHaveLength(1);
    expect(h.cards[0].media).toHaveLength(6);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('after 08:30 looks at most every quarter of an hour', async () => {
    const s = await morning();
    await runSessionPhotoFolders(s, at('2026-10-20T06:00:00Z')); // 09:00
    h.photos = 3;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T06:10:00Z'))).toEqual([]); // 10 min later: not yet
    expect(await runSessionPhotoFolders(s, at('2026-10-20T06:16:00Z'))).toEqual(['sessionPhotos:2026-10-20']);
  });

  it('07:00–08:30 looks on every tick (five minutes), not before and not after', async () => {
    const s = await morning();
    expect(await runSessionPhotoFolders(s, at('2026-10-20T03:59:00Z'))).toEqual([]); // 06:59: the morning hasn't started
    expect(JSON.parse(h.settings[FOLDER_LEDGER_KEY])['2026-10-20'].checkedAt).toBeUndefined();
    await runSessionPhotoFolders(s, at('2026-10-20T04:00:00Z')); // 07:00: looked
    expect(JSON.parse(h.settings[FOLDER_LEDGER_KEY])['2026-10-20'].checkedAt).toBe('2026-10-20T04:00:00.000Z');
    h.photos = 2;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T04:02:00Z'))).toEqual([]); // a doubled tick: once
    expect(await runSessionPhotoFolders(s, at('2026-10-20T04:05:00Z'))).toEqual(['sessionPhotos:2026-10-20']); // the next tick
    await runSessionPhotoFolders(s, at('2026-10-20T05:25:00Z')); // 08:25
    h.photos = 4;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:30:00Z'))).toEqual(['sessionPhotosMore:2026-10-20']); // 08:30: still every tick
    h.photos = 6;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:35:00Z'))).toEqual([]); // 08:35: back to the quarter hour
  });

  it('the edges of the fast window', async () => {
    const { watchEveryMs } = await import('@/lib/quality-session/photos-server');
    expect(watchEveryMs(6 * 60 + 59, true)).toBe(14 * 60_000);
    expect(watchEveryMs(7 * 60, true)).toBe(4 * 60_000);
    expect(watchEveryMs(8 * 60 + 30, true)).toBe(4 * 60_000);
    expect(watchEveryMs(8 * 60 + 31, true)).toBe(14 * 60_000);
    expect(watchEveryMs(7 * 60 + 30, false)).toBe(14 * 60_000); // the day after: never fast
  });

  it('by default publishes nothing: the editors hear ONCE, on the first photos; later ones only move the count', async () => {
    const s = await morning(false);
    h.photos = 4;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T04:30:00Z'))).toEqual(['sessionPhotosFound:2026-10-20:4']); // 07:30
    expect(h.cards).toHaveLength(0);
    const told = h.notify.mock.calls.length;
    expect(told).toBe(2); // editor-1, super-1
    const first = h.notify.mock.calls[0] as unknown as [{ kind: string; copy: (l: 'he') => { title: string } }];
    expect(first[0].kind).toBe('session_folder');
    expect(first[0].copy('he').title).toBe('📸 התמונות של הבוקר מתחילות לעלות');
    // The same four, a tick later: nobody is told again.
    expect(await runSessionPhotoFolders(s, at('2026-10-20T04:35:00Z'))).toEqual([]);
    // Two more: the card's count moves, no push.
    h.photos = 6;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T04:40:00Z'))).toEqual([]);
    expect(h.notify.mock.calls.length).toBe(told);
    const ledger = JSON.parse(h.settings[FOLDER_LEDGER_KEY])['2026-10-20'];
    expect(ledger.found).toBe(6);
    expect(ledger.notifiedCount).toBe(6);
  });

  it('keeps looking until 15:00 the next day, then stops', async () => {
    const s = await morning();
    h.photos = 3;
    expect(await runSessionPhotoFolders(s, at('2026-10-21T13:00:00Z'))).toEqual([]); // 16:00 the day after
    expect(JSON.parse(h.settings[FOLDER_LEDGER_KEY])['2026-10-20'].publishedId).toBeUndefined();
    expect(await runSessionPhotoFolders(s, at('2026-10-21T09:00:00Z'))).toEqual(['sessionPhotos:2026-10-20']); // 12:00 the day after
  });

  it('a folder made with "to the feed by itself" off never publishes', async () => {
    const s = await morning();
    const ledger = JSON.parse(h.settings[FOLDER_LEDGER_KEY]);
    ledger['2026-10-20'].autoFeed = false;
    h.settings[FOLDER_LEDGER_KEY] = JSON.stringify(ledger);
    h.photos = 5;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:00:00Z'))).toEqual([]);
    expect(h.cards).toHaveLength(0);
  });

  it('a card someone published by hand with another link is left alone', async () => {
    const s = await morning();
    h.cards.push({ id: 'manual', payload: { kind: 'session_photos', date: '2026-10-20', link: 'https://photos.app.goo.gl/x', byAthleteId: 'a' }, media: [] });
    h.photos = 5;
    expect(await runSessionPhotoFolders(s, at('2026-10-20T05:00:00Z'))).toEqual([]);
    expect(h.cards[0].media).toEqual([]);
  });
});

describe('the push when the photos are up', () => {
  it('a quality morning names the workout; an event names its folder', async () => {
    const { sessionPhotosCopy } = await vi.importActual<typeof import('@/lib/notifications/copy')>('@/lib/notifications/copy');
    expect(sessionPhotosCopy('he', { workout: '15 × 200', event: 'אימון איכות · ראשון 18.10' }).title).toBe('📸 התמונות מאימון הבוקר עלו');
    const ev = sessionPhotosCopy('he', { workout: null, event: 'מרתון ולנסיה' });
    expect(ev.title).toBe('📸 התמונות עלו לאפליקציה');
    expect(ev.body).toBe('מרתון ולנסיה · לחיצה פותחת את כל התמונות');
  });
});

describe('the ledger keeps two weeks counted from the tick, not from the wall clock', () => {
  it('on 2026-11-17 keeps 11-03 and drops 11-02, even when the machine clock says otherwise', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-06-01T12:00:00Z')); // a wall clock far from the tick
    try {
      h.qualityDays = new Set(['2026-11-18']);
      h.settings[FOLDER_LEDGER_KEY] = JSON.stringify({
        '2026-11-02': { folderId: 'old', link: 'l' },
        '2026-11-03': { folderId: 'edge', link: 'l' },
      });
      // 20:00 in Jerusalem (UTC+2 in November): tomorrow's folder is made and the ledger written.
      expect(await runSessionPhotoFolders(db(), new Date('2026-11-17T18:00:00Z'))).toEqual(['sessionFolder:2026-11-18']);
      expect(Object.keys(JSON.parse(h.settings[FOLDER_LEDGER_KEY])).sort()).toEqual(['2026-11-03', '2026-11-18']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Drive refuses the folder (Q27-1)', () => {
  const denied = () => Object.assign(new Error('Insufficient permissions for the specified parent.'), { code: 403 });
  beforeEach(() => { staff.notifyStaff.mockClear(); });

  it('keeps trying after midnight on the day itself, alerts staff once a day after 3, and makes it once Drive allows', async () => {
    const s = db();
    h.ensureDayFolder.mockRejectedValue(denied());
    // The evening before: 20:00, 20:05, 20:10 fail → one alert on the third, none on the fourth.
    for (const t of ['17:00', '17:05', '17:10', '17:15']) {
      const out = await runSessionPhotoFolders(s, at(`2026-10-19T${t}:00Z`));
      expect(out).toContain('sessionFolderFailed:2026-10-20');
    }
    expect(staff.notifyStaff).toHaveBeenCalledTimes(1);
    const call = staff.notifyStaff.mock.calls[0][0] as { kind: string; copy: (l: string) => { body: string } };
    expect(call.kind).toBe('session_folder_failed');
    expect(call.copy('he').body).toContain('Editor');
    // After midnight (00:30 on the day): still due — the old code dropped it here — and a new day's alert.
    expect(await runSessionPhotoFolders(s, at('2026-10-19T21:30:00Z'))).toContain('sessionFolderFailedAlert:2026-10-20');
    expect(staff.notifyStaff).toHaveBeenCalledTimes(2);
    // The permission is fixed: the next tick (06:00 on the day) makes it.
    h.ensureDayFolder.mockImplementation(async (_d: unknown, date: string) => ({ id: `folder-${date}`, link: `https://drive.google.com/drive/folders/folder-${date}` }));
    expect(await runSessionPhotoFolders(s, at('2026-10-20T03:00:00Z'))).toEqual(['sessionFolder:2026-10-20']);
    const entry = JSON.parse(h.settings[FOLDER_LEDGER_KEY])['2026-10-20'];
    expect(entry.folderId).toBe('folder-2026-10-20');
    expect(entry.failures).toBeUndefined();
    expect(await runSessionPhotoFolders(s, at('2026-10-20T03:05:00Z'))).not.toContain('sessionFolder:2026-10-20');
  });

  it('a missing parent folder (404) warns once and with the alert, never as an error; the ledger and alert still work (Q-048)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const s = db();
      h.ensureDayFolder.mockRejectedValue(Object.assign(new Error('File not found: .'), { code: 404 }));
      for (const t of ['17:00', '17:05', '17:10', '17:15', '17:20']) {
        expect(await runSessionPhotoFolders(s, at(`2026-10-19T${t}:00Z`))).toContain('sessionFolderFailed:2026-10-20');
      }
      expect(error).not.toHaveBeenCalled();
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        '[session-folders] 2026-10-20: parent folder missing (attempt 1)',
        '[session-folders] 2026-10-20: parent folder missing (attempt 3)',
      ]);
      expect(JSON.parse(h.settings[FOLDER_LEDGER_KEY])['2026-10-20'].failures).toBe(5);
      expect(staff.notifyStaff).toHaveBeenCalledTimes(1);
      const { copy } = staff.notifyStaff.mock.calls[0][0] as { copy: (l: string) => { body: string } };
      expect(copy('he').body).toContain('לא נמצאה');
      expect(copy('en').body).toContain('not found');
    } finally { error.mockRestore(); warn.mockRestore(); }
  });

  it('an unexpected Drive failure is still logged as an error every time', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const s = db();
      h.ensureDayFolder.mockRejectedValue(Object.assign(new Error('Backend Error'), { code: 500 }));
      await runSessionPhotoFolders(s, at('2026-10-19T17:00:00Z'));
      await runSessionPhotoFolders(s, at('2026-10-19T17:05:00Z'));
      expect(error).toHaveBeenCalledTimes(2);
    } finally { error.mockRestore(); }
  });

  it('one failing day does not stop the others', async () => {
    h.qualityDays = new Set();
    h.settings[FOLDER_LEDGER_KEY] = JSON.stringify({
      '2026-10-22': { folderId: '', link: '', manual: true, name: 'a', createAt: '2026-10-21T08:00' },
      '2026-10-23': { folderId: '', link: '', manual: true, name: 'b', createAt: '2026-10-21T08:00' },
    });
    h.ensureDayFolder.mockImplementation(async (_d: unknown, date: string) => {
      if (date === '2026-10-22') throw denied();
      return { id: `folder-${date}`, link: 'l' };
    });
    const out = await runSessionPhotoFolders(db(), at('2026-10-21T06:00:00Z'));
    expect(out).toEqual(['sessionFolderFailed:2026-10-22', 'sessionFolder:2026-10-23']);
    h.ensureDayFolder.mockImplementation(async (_d: unknown, date: string) => ({ id: `folder-${date}`, link: `https://drive.google.com/drive/folders/folder-${date}` }));
  });
});

/** The same fake with migration 355's lease on it: one holder per name, released by the holder. */
function lockedDb() {
  const base = db() as unknown as { from: (t: string) => unknown };
  const leases = new Map<string, string>();
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const name = String(args.p_name);
    if (fn === 'cron_lock_acquire') {
      if (leases.has(name)) return { data: false, error: null };
      leases.set(name, String(args.p_holder));
      return { data: true, error: null };
    }
    if (leases.get(name) === args.p_holder) leases.delete(name);
    return { data: true, error: null };
  };
  return { db: { from: base.from, rpc } as never, leases };
}

describe('two publishes of the same day at once (Q-178)', () => {
  const pub = (d: never) => publishSessionPhotos(d, { date: '2026-10-20', link: 'https://x', media: [], byAthleteId: 'editor-1', notify: true });

  it('one card, the club told once; the loser is turned away, not a second card', async () => {
    const { db: d, leases } = lockedDb();
    const out = await Promise.allSettled([pub(d), pub(d)]);
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = out.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(SessionPhotosBusyError);
    expect(h.cards).toHaveLength(1);
    // runner-1 and runner-2, once each.
    expect(h.notify).toHaveBeenCalledTimes(2);
    expect(leases.size).toBe(0);
  });

  it('a publish after the first finished updates the card in place and tells nobody', async () => {
    const { db: d } = lockedDb();
    await pub(d);
    h.notify.mockClear();
    expect(await pub(d)).toMatchObject({ updated: true, told: 0 });
    expect(h.cards).toHaveLength(1);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('staff "לפרסם" twice at once: one card, one round of pushes', async () => {
    const { db: d } = lockedDb();
    h.photos = 3;
    h.settings[FOLDER_LEDGER_KEY] = JSON.stringify({ '2026-10-20': { folderId: 'folder-2026-10-20', link: 'https://drive.google.com/drive/folders/folder-2026-10-20' } });
    const tap = () => approveSessionPhotos(d, { date: '2026-10-20', notify: 'push', audience: 'all', circle: false, byAthleteId: 'editor-1' });
    const out = await Promise.allSettled([tap(), tap()]);
    expect(h.cards).toHaveLength(1);
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect((out.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(SessionPhotosBusyError);
    expect(h.notify).toHaveBeenCalledTimes(2);
  });

  it('without the lease (355 not applied) it fails open and still publishes', async () => {
    expect(await pub(db())).toMatchObject({ told: 2 });
    // S21: both senders (publish and approve) name the photos switch.
    for (const c of h.notify.mock.calls as unknown as Array<[{ kind: string; category?: string }]>) {
      if (c[0].kind === 'session_photos') expect(c[0].category).toBe('photos');
    }
    expect(h.cards).toHaveLength(1);
  });
});
