/**
 * The device's larger store (IndexedDB) behind the same synchronous KV port.
 *
 * Why: localStorage caps a site at about 5 MB, and the library with its
 * publish history plus an every-button-press activity log outgrows that.
 * IndexedDB allows far more, so nothing has to be logged less.
 *
 * How: everything is read into memory once at startup, reads are served from
 * memory, and each write goes to the database straight away (batched per
 * tick, one transaction, committed explicitly so it does not wait on the
 * page staying open).
 *
 * Moving a device over is non-destructive: the first run copies its `pr1.*`
 * localStorage data across, reads it back to confirm it matches, and only
 * then treats the database as the source of truth. The localStorage copy is
 * left in place, untouched, as a backup.
 */
import { LocalStorageKV, MemoryKV, type KV } from './kv';

const DB_NAME = 'pour-register';
const STORE = 'kv';
/** set inside the database once it holds a complete, verified copy */
const READY = '~ready';
/** set in localStorage once this device has moved to the database */
export const STORE_MARKER = 'pr1.store';
const DATA_PREFIX = 'pr1.';

/** The slice of Storage this module uses (so tests can pass a stand-in). */
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Carries storage problems to the UI, including ones raised before it mounts. */
export class StorageNotices {
  private message = '';
  private subs = new Set<(message: string) => void>();
  get last(): string {
    return this.message;
  }
  report = (message: string): void => {
    this.message = message;
    this.subs.forEach((f) => f(message));
  };
  listen(f: (message: string) => void): () => void {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  }
}

function reason(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (e && typeof e === 'object' && 'name' in e) return String((e as { name: unknown }).name);
  return 'storage error';
}

export class IdbKV implements KV {
  private pending = new Map<string, string | null>();
  private scheduled = false;
  private inflight = new Set<Promise<void>>();

  constructor(
    private db: IDBDatabase,
    private cache: Map<string, string>,
    private onError: (message: string) => void = () => {},
  ) {
    // a later version of the app upgrading the database must not be blocked
    db.onversionchange = () => db.close();
  }

  get<T>(key: string, fallback: T): T {
    const v = this.cache.get(key);
    if (v == null) return fallback;
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }

  set(key: string, value: unknown): void {
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch (e) {
      this.onError(`This device could not save "${key}" (${reason(e)}).`);
      return;
    }
    if (json === undefined) {
      this.remove(key);
      return;
    }
    this.cache.set(key, json);
    this.queue(key, json);
  }

  remove(key: string): void {
    this.cache.delete(key);
    this.queue(key, null);
  }

  /** Resolves once every write made so far has been committed (or reported). */
  flushed(): Promise<void> {
    this.flush();
    return Promise.all([...this.inflight]).then(() => undefined);
  }

  close(): void {
    this.db.close();
  }

  private queue(key: string, json: string | null): void {
    this.pending.set(key, json);
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => this.flush());
  }

  private flush(): void {
    this.scheduled = false;
    if (!this.pending.size) return;
    const batch = [...this.pending];
    this.pending.clear();
    const keys = batch.map(([k]) => k).join(', ');
    const p = new Promise<void>((resolve) => {
      let reported = false;
      const fail = (e: unknown) => {
        if (!reported) {
          reported = true;
          this.onError(`This device could not save "${keys}" (${reason(e)}).`);
        }
        resolve();
      };
      try {
        const tx = this.db.transaction(STORE, 'readwrite');
        const os = tx.objectStore(STORE);
        for (const [k, v] of batch) {
          if (v == null) os.delete(k);
          else os.put(v, k);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);
        // don't wait for the page to hear back before committing
        if (typeof tx.commit === 'function') tx.commit();
      } catch (e) {
        fail(e);
      }
    });
    this.inflight.add(p);
    void p.then(() => this.inflight.delete(p));
  }
}

function openDb(idb: IDBFactory, timeoutMs: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('the database did not open'));
    }, timeoutMs);
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(DB_NAME, 1);
    } catch (e) {
      settled = true;
      clearTimeout(timer);
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(req.result);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(req.error ?? new Error('the database could not be opened'));
    };
  });
}

function readAll(db: IDBDatabase): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const os = tx.objectStore(STORE);
    const keys = os.getAllKeys();
    const values = os.getAll();
    tx.oncomplete = () => {
      const out = new Map<string, string>();
      keys.result.forEach((k, i) => {
        const v: unknown = values.result[i];
        if (typeof k === 'string' && typeof v === 'string') out.set(k, v);
      });
      resolve(out);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function strictWrite(db: IDBDatabase): IDBTransaction {
  try {
    // ask for the data to be on disk before the step is called done
    return db.transaction(STORE, 'readwrite', { durability: 'strict' });
  } catch {
    return db.transaction(STORE, 'readwrite');
  }
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Replace the store's contents with `entries` in one all-or-nothing step. */
function writeAll(db: IDBDatabase, entries: Map<string, string>): Promise<void> {
  const tx = strictWrite(db);
  const os = tx.objectStore(STORE);
  os.clear();
  entries.forEach((v, k) => os.put(v, k));
  return done(tx);
}

function markReady(db: IDBDatabase): Promise<void> {
  const tx = strictWrite(db);
  tx.objectStore(STORE).put('1', READY);
  return done(tx);
}

/** This device's `pr1.*` data still held in localStorage (the marker aside). */
function legacyData(ls: StorageLike): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (!k || !k.startsWith(DATA_PREFIX) || k === STORE_MARKER) continue;
    const v = ls.getItem(k);
    if (v != null) out.set(k, v);
  }
  return out;
}

function sameEntries(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

export interface DeviceStoreOptions {
  /** storage problems, shown in the app's banner */
  onError?: (message: string) => void;
  /** defaults to the browser's; pass null to simulate a browser without it */
  idb?: IDBFactory | null;
  /** defaults to the browser's; pass null to simulate a browser without it */
  ls?: StorageLike | null;
  timeoutMs?: number;
}

function browserIdb(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB;
  } catch {
    return null;
  }
}

function browserLs(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Open this device's store. Always resolves with something usable:
 * the database when it works, otherwise what the device had before.
 */
export async function openDeviceStore(opts: DeviceStoreOptions = {}): Promise<KV> {
  const onError = opts.onError ?? (() => {});
  const idb = opts.idb === undefined ? browserIdb() : opts.idb;
  const ls = opts.ls === undefined ? browserLs() : opts.ls;
  const oldStore = (): KV => {
    if (ls) return new LocalStorageKV(onError, ls);
    onError('This device cannot save data. Changes will not survive a reload.');
    return new MemoryKV();
  };

  let moved = false;
  try {
    moved = ls?.getItem(STORE_MARKER) != null;
  } catch {
    /* unreadable localStorage: treat as never moved */
  }

  if (!idb) return oldStore();

  let db: IDBDatabase;
  let cache: Map<string, string>;
  try {
    db = await openDb(idb, opts.timeoutMs ?? 5000);
    cache = await readAll(db);
  } catch (e) {
    if (!moved) return oldStore();
    // the data lives in the database and it won't open: don't fall back to
    // the stale localStorage copy and don't pretend changes will be kept
    onError(
      `This device's saved data could not be opened (${reason(e)}). Reload to try again; changes made now will not be kept.`,
    );
    return new MemoryKV();
  }

  if (!cache.has(READY)) {
    let legacy = new Map<string, string>();
    try {
      if (ls) legacy = legacyData(ls);
    } catch {
      /* unreadable localStorage: nothing to bring over */
    }
    try {
      // copy, read back, compare — and only then call the database the
      // source of truth, in a step of its own
      await writeAll(db, legacy);
      if (!sameEntries(await readAll(db), legacy)) throw new Error('the copy did not match');
      await markReady(db);
    } catch {
      // the move did not hold: carry on exactly as before, on the old store
      db.close();
      return oldStore();
    }
    cache = new Map(legacy);
    if (moved && legacy.size) {
      onError("This device's saved data was missing, so the copy from before the storage move was restored.");
    }
  }

  try {
    ls?.setItem(STORE_MARKER, 'idb');
  } catch {
    /* a full or blocked localStorage can't hold the marker; the database still works */
  }
  cache.delete(READY);
  const kv = new IdbKV(db, cache, onError);
  db.onclose = () =>
    onError("This device's storage closed unexpectedly. Reload the page; changes made now may not be kept.");
  return kv;
}
