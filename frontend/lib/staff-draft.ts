import { toast } from '@/lib/toast';
import type { GuardFormData } from '@/lib/validation';

/**
 * An unfinished "Add staff" form, kept in this browser so closing the dialog (or the
 * tab) does not lose what was typed. Files cannot be kept, and secrets and ID numbers
 * are left out on purpose: they are quick to type again and should not sit in storage.
 */
export type StaffDraft = { values: Partial<GuardFormData>; step: number; savedAt: string };

const PREFIX = 'controlops:staff-draft:';

/** Never written to the draft. */
const SKIP: (keyof GuardFormData)[] = [
  'login_password',
  'bank_account_number',
  'bank_sort_code',
  'ni_number',
  'passport_number',
  'license_number',
];

/** Fields that, once filled in, make the form worth keeping as a draft. */
const MEANINGFUL: (keyof GuardFormData)[] = ['first_name', 'last_name', 'email', 'phone', 'job_title', 'postcode'];

export function hasDraftContent(values: Partial<GuardFormData> | null | undefined): boolean {
  if (!values) return false;
  return MEANINGFUL.some((k) => String(values[k] ?? '').trim() !== '');
}

export function readStaffDraft(key: string): StaffDraft | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const d = JSON.parse(raw) as StaffDraft;
    return d && typeof d === 'object' && hasDraftContent(d.values) ? d : null;
  } catch {
    return null;
  }
}

export function writeStaffDraft(key: string, values: Partial<GuardFormData>, step: number): void {
  if (typeof window === 'undefined') return;
  try {
    if (!hasDraftContent(values)) {
      window.localStorage.removeItem(PREFIX + key);
      return;
    }
    const kept: Partial<GuardFormData> = { ...values };
    for (const k of SKIP) delete kept[k];
    const draft: StaffDraft = { values: kept, step, savedAt: new Date().toISOString() };
    window.localStorage.setItem(PREFIX + key, JSON.stringify(draft));
  } catch {
    /* storage full or blocked: the form still works, it just is not kept */
  }
}

export function clearStaffDraft(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

/** Told on closing the dialog with something typed: it is kept, or can be thrown away. */
export function announceStaffDraft(key: string, onDiscard?: () => void): void {
  toast.info('Saved as a draft. Open Add staff again to carry on.', {
    duration: 8000,
    action: {
      label: 'Discard',
      onClick: () => {
        clearStaffDraft(key);
        onDiscard?.();
      },
    },
  });
}
