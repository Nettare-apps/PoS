import { IDBFactory, IDBObjectStore as FDBObjectStore } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { IdbKV, openDeviceStore, STORE_MARKER, StorageNotices, type StorageLike } from './idb';
import { LocalStorageKV, MemoryKV } from './kv';

/** A localStorage stand-in. */
class FakeStorage implements StorageLike {
  map = new Map<string, string>();
  full = false;
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.full) throw new Error('QuotaExceededError');
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

function oldSave(): FakeStorage {
  const ls = new FakeStorage();
  ls.setItem('pr1.user', JSON.stringify('2222'));
  ls.setItem('pr1.events', JSON.stringify([{ type: 'publish', committed: true }]));
  ls.setItem('pr1.tabs', JSON.stringify({ tabs: [{ id: 't1', name: 'Jeff' }] }));
  ls.setItem('unrelated', 'leave me');
  return ls;
}

async function open(idb: IDBFactory | null, ls: StorageLike | null, errors: string[] = []) {
  return openDeviceStore({ idb, ls, onError: (m) => errors.push(m), timeoutMs: 200 });
}

describe('the device store (IndexedDB behind the KV port)', () => {
  it('a fresh device saves to the database and reads it back after a reload', async () => {
    const idb = new IDBFactory();
    const ls = new FakeStorage();
    const kv = (await open(idb, ls)) as IdbKV;
    expect(kv).toBeInstanceOf(IdbKV);
    expect(kv.get('pr1.user', '')).toBe('');
    kv.set('pr1.user', '1111');
    kv.set('pr1.tabs', { tabs: [1, 2, 3] });
    await kv.flushed();
    kv.close();

    const again = await open(idb, ls);
    expect(again.get('pr1.user', '')).toBe('1111');
    expect(again.get('pr1.tabs', null)).toEqual({ tabs: [1, 2, 3] });
    // nothing but the marker went to localStorage
    expect([...ls.map.keys()]).toEqual([STORE_MARKER]);
  });

  it('moves an older localStorage save across, and leaves that copy untouched as a backup', async () => {
    const idb = new IDBFactory();
    const ls = oldSave();
    const before = new Map(ls.map);
    const errors: string[] = [];
    const kv = (await open(idb, ls, errors)) as IdbKV;
    expect(kv).toBeInstanceOf(IdbKV);
    expect(kv.get('pr1.user', '')).toBe('2222');
    expect(kv.get<unknown[]>('pr1.events', [])).toHaveLength(1);
    expect(kv.get('pr1.tabs', null)).toEqual({ tabs: [{ id: 't1', name: 'Jeff' }] });
    expect(errors).toEqual([]);
    // the old copy is exactly as it was, plus the marker
    for (const [k, v] of before) expect(ls.getItem(k)).toBe(v);
    expect(ls.getItem(STORE_MARKER)).toBe('idb');
    kv.close();
  });

  it('once moved, the database is the source of truth; the old copy is never read again', async () => {
    const idb = new IDBFactory();
    const ls = oldSave();
    const kv = (await open(idb, ls)) as IdbKV;
    kv.set('pr1.user', '1111');
    await kv.flushed();
    kv.close();
    // the backup still says 2222 — it must not come back
    expect(ls.getItem('pr1.user')).toBe(JSON.stringify('2222'));
    const again = await open(idb, ls);
    expect(again.get('pr1.user', '')).toBe('1111');
    // and writes no longer touch localStorage at all
    again.set('pr1.user', '');
    await (again as IdbKV).flushed();
    expect(ls.getItem('pr1.user')).toBe(JSON.stringify('2222'));
  });

  it('keeps the last write per key, and removals, across a reload', async () => {
    const idb = new IDBFactory();
    const kv = (await open(idb, new FakeStorage())) as IdbKV;
    kv.set('a', 1);
    kv.set('b', 'gone');
    await Promise.resolve();
    kv.set('a', 2);
    kv.set('a', 3);
    kv.remove('b');
    kv.set('c', undefined);
    await kv.flushed();
    kv.close();
    const again = await open(idb, new FakeStorage());
    expect(again.get('a', 0)).toBe(3);
    expect(again.get('b', 'fallback')).toBe('fallback');
    expect(again.get('c', 'fallback')).toBe('fallback');
  });

  it('hands out independent copies, like the old store did', async () => {
    const kv = (await open(new IDBFactory(), new FakeStorage())) as IdbKV;
    const live = [{ n: 1 }];
    kv.set('list', live);
    live.push({ n: 2 }); // the caller keeps mutating its own array
    const got = kv.get<{ n: number }[]>('list', []);
    expect(got).toEqual([{ n: 1 }]);
    got.push({ n: 9 });
    expect(kv.get<unknown[]>('list', [])).toHaveLength(1);
  });

  it('holds far more than the old 5 MB cap', async () => {
    const idb = new IDBFactory();
    const kv = (await open(idb, new FakeStorage())) as IdbKV;
    const big = 'x'.repeat(12_000_000);
    kv.set('pr1.events', big);
    await kv.flushed();
    kv.close();
    const again = await open(idb, new FakeStorage());
    expect(again.get('pr1.events', '').length).toBe(12_000_000);
  });

  it('reports a write that cannot be saved instead of losing it silently', async () => {
    const errors: string[] = [];
    const kv = (await open(new IDBFactory(), new FakeStorage(), errors)) as IdbKV;
    kv.close(); // the database goes away underneath the app
    kv.set('pr1.tabs', { tabs: [] });
    await kv.flushed();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('could not save "pr1.tabs"');
    // the app still has the value for this session
    expect(kv.get('pr1.tabs', null)).toEqual({ tabs: [] });
  });

  it('a browser without IndexedDB carries on with localStorage, as before', async () => {
    const ls = oldSave();
    const kv = await open(null, ls);
    expect(kv).toBeInstanceOf(LocalStorageKV);
    expect(kv.get('pr1.user', '')).toBe('2222');
    kv.set('pr1.user', '1111');
    expect(ls.getItem('pr1.user')).toBe(JSON.stringify('1111'));
    expect(ls.getItem(STORE_MARKER)).toBeNull();
  });

  it('a database that will not open: a device that never moved carries on with localStorage', async () => {
    const hangs = { open: () => ({}) } as unknown as IDBFactory; // never answers
    const throws = {
      open: () => {
        throw new Error('blocked');
      },
    } as unknown as IDBFactory;
    for (const idb of [hangs, throws]) {
      const errors: string[] = [];
      const kv = await open(idb, oldSave(), errors);
      expect(kv).toBeInstanceOf(LocalStorageKV);
      expect(kv.get('pr1.user', '')).toBe('2222');
      expect(errors).toEqual([]);
    }
  });

  it('a database that will not open: a device that already moved says so and does not use the stale copy', async () => {
    const idb = new IDBFactory();
    const ls = oldSave();
    ((await open(idb, ls)) as IdbKV).close();
    const errors: string[] = [];
    const broken = {
      open: () => {
        throw new Error('blocked');
      },
    } as unknown as IDBFactory;
    const kv = await open(broken, ls, errors);
    expect(kv).toBeInstanceOf(MemoryKV);
    expect(kv.get('pr1.user', '')).toBe(''); // not the stale 2222
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('could not be opened');
    // nothing was written over the backup
    expect(ls.getItem('pr1.user')).toBe(JSON.stringify('2222'));
  });

  it('a copy that does not read back identically is not trusted: the device stays on localStorage', async () => {
    const idb = new IDBFactory();
    const ls = oldSave();
    const proto = FDBObjectStore.prototype as unknown as { put: (v: unknown, k?: unknown) => unknown };
    const realPut = proto.put;
    proto.put = function (this: unknown, v: unknown, k?: unknown) {
      return realPut.call(this, k === 'pr1.events' ? '"damaged"' : v, k);
    };
    let kv;
    try {
      kv = await open(idb, ls);
    } finally {
      proto.put = realPut;
    }
    expect(kv).toBeInstanceOf(LocalStorageKV);
    expect(kv.get<unknown[]>('pr1.events', [])).toHaveLength(1);
    expect(ls.getItem(STORE_MARKER)).toBeNull();
    // with the fault gone, the next start moves the device properly
    const next = await open(idb, ls);
    expect(next).toBeInstanceOf(IdbKV);
    expect(next.get<unknown[]>('pr1.events', [])).toHaveLength(1);
    expect(next.get('pr1.user', '')).toBe('2222');
  });

  it('if the database is emptied after the move, the backup copy is restored and the app says so', async () => {
    const ls = oldSave();
    ((await open(new IDBFactory(), ls)) as IdbKV).close();
    const errors: string[] = [];
    const kv = await open(new IDBFactory(), ls, errors); // a brand-new, empty database
    expect(kv).toBeInstanceOf(IdbKV);
    expect(kv.get('pr1.user', '')).toBe('2222');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('restored');
  });

  it('a localStorage too full to hold the marker does not stop the move', async () => {
    const idb = new IDBFactory();
    const ls = oldSave();
    ls.full = true;
    const kv = (await open(idb, ls)) as IdbKV;
    expect(kv).toBeInstanceOf(IdbKV);
    expect(kv.get('pr1.user', '')).toBe('2222');
    kv.set('pr1.user', '1111');
    await kv.flushed();
    kv.close();
    expect((await open(idb, ls)).get('pr1.user', '')).toBe('1111');
  });

  it('no storage of any kind: the app runs and says nothing will be kept', async () => {
    const errors: string[] = [];
    const kv = await open(null, null, errors);
    expect(kv).toBeInstanceOf(MemoryKV);
    expect(errors[0]).toContain('cannot save');
  });
});

describe('StorageNotices', () => {
  it('keeps a message raised before anyone listens, and delivers later ones', () => {
    const n = new StorageNotices();
    n.report('early');
    expect(n.last).toBe('early');
    const seen: string[] = [];
    const stop = n.listen((m) => seen.push(m));
    n.report('later');
    stop();
    n.report('unheard');
    expect(seen).toEqual(['later']);
    expect(n.last).toBe('unheard');
  });
});
