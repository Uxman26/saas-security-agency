/**
 * Global store behind toast.confirm(): one centred, modal confirmation at a time.
 *
 * While a confirmation is open, further requests do not stack up — the open one is
 * "nudged" (pulsed) so the user sees it, and the new request is dropped.
 */

export type ConfirmRequest = {
  id: number;
  message: string;
  description?: string;
  label: string;
  onConfirm: () => void | Promise<void>;
};

type State = { current: ConfirmRequest | null; nudge: number };

let state: State = { current: null, nudge: 0 };
let nextId = 1;
const listeners = new Set<() => void>();

function emit(next: State) {
  state = next;
  listeners.forEach((l) => l());
}

export const confirmStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: () => state,
  open(req: Omit<ConfirmRequest, 'id'>): number {
    if (state.current) {
      emit({ ...state, nudge: state.nudge + 1 });
      return state.current.id;
    }
    const id = nextId++;
    emit({ current: { ...req, id }, nudge: state.nudge });
    return id;
  },
  /** Pulse the open confirmation (e.g. on a click outside it). */
  nudge() {
    if (state.current) emit({ ...state, nudge: state.nudge + 1 });
  },
  close(id?: number) {
    if (!state.current) return;
    if (id !== undefined && state.current.id !== id) return;
    emit({ ...state, current: null });
  },
};
