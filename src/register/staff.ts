/** The prototype's test staff (SPEC §3). Real accounts land with the backend. */
export const STAFF = [
  { pin: '1111', name: 'Alex', role: 'Staff' },
  { pin: '2222', name: 'Morgan', role: 'Manager' },
  { pin: '3333', name: 'Jordan', role: 'Staff' },
  { pin: '4444', name: 'Riley', role: 'Staff' },
  { pin: '5555', name: 'Casey', role: 'Staff' },
] as const;

export const staffName = (pin: string | null): string =>
  STAFF.find((s) => s.pin === pin)?.name ?? 'Unassigned';

/**
 * Permissions are role-by-action (SPEC §3): staff need manager approval for
 * discounts, comps and voids; managers apply them themselves. Kept as a
 * predicate so per-role limits ("staff may discount up to N%") can come later.
 */
export const isManager = (pin: string | null): boolean =>
  STAFF.find((s) => s.pin === pin)?.role === 'Manager';
