import { toast as sonner, type ExternalToast } from 'sonner';
import { confirmStore } from '@/lib/confirm-store';

/** Quick feedback — short-lived */
const SNACK_DURATION_MS = 1800;
/** Errors and warnings stay readable a little longer */
const ERROR_DURATION_MS = 4000;
const WARNING_DURATION_MS = 3500;

type ConfirmOpts = {
  description?: string;
  label?: string;
  duration?: number;
};

export const toast = {
  success: (message: string, opts?: ExternalToast) =>
    sonner.success(message, { duration: SNACK_DURATION_MS, ...opts }),
  error: (message: string, opts?: ExternalToast) =>
    sonner.error(message, { duration: ERROR_DURATION_MS, ...opts }),
  warning: (message: string, opts?: ExternalToast) =>
    sonner.warning(message, { duration: WARNING_DURATION_MS, ...opts }),
  info: (message: string, opts?: ExternalToast) =>
    sonner.info(message, { duration: SNACK_DURATION_MS, ...opts }),
  loading: (message: string, opts?: ExternalToast) => sonner.loading(message, opts),
  dismiss: (id?: string | number) => sonner.dismiss(id),
  promise: sonner.promise,
  /** Quick feedback with a Dismiss action. Use for rota actions — not confirmations/errors. */
  snack: (message: string, opts?: ExternalToast) => {
    const id = sonner(message, {
      duration: opts?.duration ?? SNACK_DURATION_MS,
      ...opts,
      action: opts?.action ?? {
        label: 'Dismiss',
        onClick: () => sonner.dismiss(id),
      },
    });
    return id;
  },
  /**
   * Centred modal confirmation (page behind is blocked). Only one at a time: calling it
   * again while one is open just pulses the open one. `duration` is ignored.
   */
  confirm: (message: string, onConfirm: () => void | Promise<void>, opts?: ConfirmOpts) =>
    confirmStore.open({
      message,
      description: opts?.description,
      label: opts?.label ?? 'Confirm',
      onConfirm,
    }),
};

export function toastMutationError(err: unknown, fallback = 'Something went wrong') {
  const msg = err instanceof Error ? err.message : fallback;
  toast.error(msg || fallback);
}
