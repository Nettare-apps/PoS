import { createContext, useContext } from 'react';
import type { RegisterService } from '../../register/service';

export interface RegCtx {
  svc: RegisterService;
  /** the signed-in staff PIN */
  user: string;
  /** bump after any service mutation so React re-reads */
  bump: () => void;
  version: number;
  activeTab: string | null;
  openRegister: (tabId: string) => void;
  /** leave the register (pending lock is enforced by the caller) */
  toFloor: () => void;
}

export const RegContext = createContext<RegCtx | null>(null);

export function useReg(): RegCtx {
  const ctx = useContext(RegContext);
  if (!ctx) throw new Error('useReg outside provider');
  return ctx;
}
