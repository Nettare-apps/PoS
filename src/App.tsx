/**
 * Milestone 2 app: PIN sign-in (SPEC §3), the Floor and Register over the
 * published library, plus the milestone-1 Library and Activity views.
 * There is no Register nav button — the register is reached only from the
 * Floor (SPEC §8). Storage stays on-device until the backend decision.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LibraryService } from './library/service';
import { applyToastImport, TOAST_MARKER } from './library/toastImport';
import type { LibraryData } from './library/types';
import { RegisterService } from './register/service';
import type { StorageNotices } from './storage/idb';
import type { KV } from './storage/kv';
import {
  LocalEventLog,
  LocalLibraryStore,
  loadInventory,
  loadUser,
  loadWorking,
  saveInventory,
  saveUser,
  saveWorking,
} from './storage/local';
import { isManager } from './register/staff';
import { ActivityPage } from './ui/ActivityPage';
import { Ctx, STAFF, staffName, type AppCtx } from './ui/ctx';
import { ApprovalsModal } from './ui/register/Approvals';
import { HHTab } from './ui/HHTab';
import { ModsTab } from './ui/ModsTab';
import { ProductsTab } from './ui/ProductsTab';
import { PublishBar } from './ui/PublishBar';
import { RegContext, type RegCtx } from './ui/register/ctx';
import { FloorPage } from './ui/register/FloorPage';
import { Lock } from './ui/register/Lock';
import { RegisterPage } from './ui/register/RegisterPage';

type View = 'home' | 'floor' | 'register' | 'library' | 'activity';
type LibTab = 'products' | 'mods' | 'hh';

export function App({ kv, notices }: { kv: KV; notices: StorageNotices }) {
  // storage problems are shown, never swallowed (they can be raised before this mounts)
  const [storageError, setStorageError] = useState(notices.last);
  useEffect(() => {
    setStorageError(notices.last);
    return notices.listen(setStorageError);
  }, [notices]);
  const { service, log } = useMemo(() => {
    const store = new LocalLibraryStore(kv);
    const eventLog = new LocalEventLog(kv);
    const svc = new LibraryService(store, eventLog);
    // one-time menu sync: the Toast import publishes as a normal revision,
    // so it shows in History and can be restored past like any publish
    const published = svc.published();
    if (published.settings.importMarker !== TOAST_MARKER) {
      svc.publish(applyToastImport(published), { user: null });
      saveWorking(kv, svc.draft());
    }
    return { service: svc, log: eventLog };
  }, [kv]);

  const [working, setWorkingState] = useState<LibraryData>(() => loadWorking(kv) ?? service.draft());
  const [user, setUserState] = useState<string | null>(() => loadUser(kv) || null);
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<View>('floor');
  const [tab, setTab] = useState<LibTab>('products');
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [pendingLeave, setPendingLeave] = useState<null | (() => void)>(null);
  const [approvalsOpen, setApprovalsOpen] = useState(false);

  const workingRef = useRef(working);
  const setWorking = (d: LibraryData) => {
    workingRef.current = d;
    setWorkingState(d);
    saveWorking(kv, d);
  };

  // the register reads the published library; refresh the snapshot per publish
  const published = useMemo(() => service.published(), [service, version]);
  const publishedRef = useRef(published);
  publishedRef.current = published;

  const reg = useMemo(
    () =>
      new RegisterService({
        published: () => publishedRef.current,
        log,
        loadTabs: () => kv.get('pr1.tabs', null),
        saveTabs: (s) => kv.set('pr1.tabs', s),
        loadInv: () => loadInventory(kv),
        saveInv: (i) => saveInventory(kv, i),
      }),
    [kv, log],
  );

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const signIn = (pin: string) => {
    setUserState(pin);
    saveUser(kv, pin);
    log.append('login', { user: pin });
    const clock = kv.get<Record<string, string>>('pr1.clockin', {});
    if (!clock[pin]) {
      clock[pin] = new Date().toISOString();
      kv.set('pr1.clockin', clock);
      log.append('clock_in', { user: pin });
    }
    setView('floor');
    // the queue opens automatically for a manager when anything is waiting (SPEC §10)
    if (isManager(pin) && reg.requests.length) {
      log.append('approvals_open', { user: pin }, { waiting: reg.requests.length });
      setApprovalsOpen(true);
    }
  };

  const lock = () => {
    log.append('lock', { user });
    setUserState(null);
    saveUser(kv, '');
  };

  /** The pending lock (SPEC §8): leaving a check with new, uncoursed items asks first. */
  const tryLeave = (next: () => void) => {
    if (view === 'register' && activeTab && reg.pendingLines(activeTab).length) {
      log.append('pending_prompt', { user, tab: activeTab }, { items: reg.pendingLines(activeTab).length });
      setPendingLeave(() => next);
    } else next();
  };

  const regCtx: RegCtx = {
    svc: reg,
    user: user ?? '',
    bump,
    version,
    activeTab,
    openRegister: (id) => {
      setActiveTab(id);
      setView('register');
      bump();
    },
    toFloor: () =>
      tryLeave(() => {
        setActiveTab(null);
        setView('floor');
      }),
  };

  const ctxValue: AppCtx = {
    working,
    mutate: useCallback((fn) => {
      const next = structuredClone(workingRef.current);
      fn(next);
      setWorking(next);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
    service,
    pub: useMemo(() => service.pubState(working), [service, working, version]),
    historyVersion: version,
    user: user ?? '',
    setUser: () => {},
    inv: useMemo(() => loadInventory(kv), [kv, version]),
    setCount: (pid, count) => {
      const inv = loadInventory(kv);
      const from = inv[pid] ?? 0;
      inv[pid] = count;
      saveInventory(kv, inv);
      log.append('count_set', { user }, { pid, from, to: count });
      bump();
    },
    saveDraft: () => {
      service.saveDraft(workingRef.current, { user });
      setWorking(service.draft());
      bump();
    },
    publish: () => {
      service.publish(workingRef.current, { user });
      setWorking(service.draft());
      bump();
    },
    discardEdits: () => {
      setWorking(service.draft());
      bump();
    },
    revertToPublished: () => {
      setWorking(service.revertToPublished({ user }));
      bump();
    },
    restoreRevision: (rev) => {
      service.revertToRevision(rev, { user });
      setWorking(service.draft());
      bump();
    },
    events: () => log.all(),
  };

  if (!user) return <Lock onSignIn={signIn} />;

  const onTap = (e: React.MouseEvent) => {
    const btn = (e.target as HTMLElement).closest('button');
    if (!btn) return;
    const label = (btn.getAttribute('aria-label') || btn.textContent || '').trim().slice(0, 40);
    log.tap('tap', { user, tab: activeTab }, { label, view });
  };

  const nav = (v: View) => tryLeave(() => setView(v));

  return (
    <Ctx.Provider value={ctxValue}>
      <RegContext.Provider value={regCtx}>
        <div className="appwrap" onClickCapture={onTap}>
          <header className="mast">
            <h1>Pour Register</h1>
            <nav className="seg" aria-label="Sections">
              <button aria-pressed={view === 'floor' || view === 'register'} onClick={() => nav('floor')}>
                Floor
              </button>
              <button aria-pressed={view === 'library'} onClick={() => nav('library')}>
                Library
              </button>
              <button aria-pressed={view === 'activity'} onClick={() => nav('activity')}>
                Activity
              </button>
            </nav>
            <span className="who muted">
              {staffName(user)} ({STAFF.find((s) => s.pin === user)?.role})
            </span>
            {isManager(user) && reg.requests.length ? (
              <button className="btn sm" onClick={() => setApprovalsOpen(true)}>
                Approvals {reg.requests.length}
              </button>
            ) : null}
            <button className="btn sm" onClick={lock}>
              Lock
            </button>
          </header>
          {storageError ? (
            <p className="note err" role="alert">
              {storageError}
            </p>
          ) : null}
          <main>
            {view === 'register' && activeTab && reg.tab(activeTab) ? (
              <RegisterPage key={activeTab} />
            ) : view === 'library' ? (
              <>
                <PublishBar />
                <nav className="seg libtabs" aria-label="Library section">
                  <button aria-pressed={tab === 'products'} onClick={() => setTab('products')}>
                    Products
                  </button>
                  <button aria-pressed={tab === 'mods'} onClick={() => setTab('mods')}>
                    Modifiers
                  </button>
                  <button aria-pressed={tab === 'hh'} onClick={() => setTab('hh')}>
                    Happy hour
                  </button>
                </nav>
                {tab === 'products' ? <ProductsTab /> : tab === 'mods' ? <ModsTab /> : <HHTab />}
              </>
            ) : view === 'activity' ? (
              <ActivityPage />
            ) : (
              <FloorPage key={version} />
            )}
          </main>
          {approvalsOpen ? <ApprovalsModal onClose={() => setApprovalsOpen(false)} /> : null}
          {pendingLeave ? (
            <div className="modalbg">
              <div className="modal" role="dialog" aria-modal="true">
                <h2>Pending items</h2>
                <p className="muted">
                  {reg.pendingLines(activeTab!).reduce((a, l) => a + l.qty, 0)} item(s) have been rung in but not
                  sent, held or coursed.
                </p>
                <div className="row-btns">
                  <button
                    className="btn"
                    onClick={() => {
                      reg.discardPending(activeTab!, user);
                      const go = pendingLeave;
                      setPendingLeave(null);
                      bump();
                      go();
                    }}
                  >
                    Discard items
                  </button>
                  <button
                    className="btn pub"
                    onClick={() => {
                      log.append('pending_stay', { user, tab: activeTab });
                      setPendingLeave(null);
                    }}
                  >
                    Stay on this check
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </RegContext.Provider>
    </Ctx.Provider>
  );
}
