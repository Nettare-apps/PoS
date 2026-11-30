import { createContext, useContext } from 'react';
import type { PourEvent } from '../events/types';
import type { LibraryService, PubState } from '../library/service';
import type { LibraryData } from '../library/types';

export { STAFF, isManager, staffName } from '../register/staff';

export interface AppCtx {
  working: LibraryData;
  /** apply an edit to the working copy (autosaved on this device) */
  mutate: (fn: (d: LibraryData) => void) => void;
  service: LibraryService;
  pub: PubState;
  /** published-revision count bump, so history views refresh */
  historyVersion: number;
  user: string;
  setUser: (pin: string) => void;
  inv: Record<string, number>;
  setCount: (pid: string, count: number) => void;
  saveDraft: () => void;
  publish: () => void;
  discardEdits: () => void;
  revertToPublished: () => void;
  restoreRevision: (rev: number) => void;
  events: () => readonly PourEvent[];
}

export const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useApp outside provider');
  return ctx;
}
