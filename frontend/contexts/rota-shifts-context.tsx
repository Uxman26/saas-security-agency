'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { guardsToEmployees } from '@/lib/rota-guards-pool';
import { applyRotaPeriod } from '@/lib/rota-period';
import { applyPlannerPayload, serializePlannerState } from '@/lib/rota-planner-persist';
import { buildDayRange, attKey, chargeableHoursForRota, countedHoursForAttendance, dateKey, normalizeSiteKey, parseDateKey, payableHoursForAttendance, shiftPayAmount } from '@/lib/rota-shifts-utils';
import type { AttendanceRec, EmployeeRec, PayType, RotaJsState, RotaViewMode, ShiftRec } from '@/lib/rota-shifts-types';
import { OPEN_EMP_ID, SHIFT_COLOR_OPTS, classifyShiftType, detachFromBooking } from '@/lib/rota-shifts-types';
import type { RotaPlanDetail, UpcomingBookingImportResult } from '@/lib/types';
import { addDays } from 'date-fns';

type InitPayload = {
  name: string;
  view: RotaViewMode;
  startDate: string;
  dayCount: number;
  budget: number;
  copySeed?: boolean;
  includeAllStaff?: boolean;
  staffIds?: string[];
};

export type PublishRotaResult = {
  created: number;
  skipped: number;
  errors: string[];
  published_guard_ids?: number[];
};

function emptyShifts() {
  return {} as RotaJsState['shifts'];
}

function seedSampleShifts(days: string[], pool: EmployeeRec[], siteNames: string[]): RotaJsState['shifts'] {
  const out = emptyShifts();
  if (pool.length < 3 || siteNames.length === 0) return out;
  const s0 = siteNames[0];
  const s1 = siteNames[1] ?? s0;
  const e0 = pool[0].id;
  const e1 = pool[1].id;
  const e2 = pool[2].id;
  if (days[0]) {
    out[e0] = { ...out[e0], [days[0]]: [mkShift('09:00', '17:00', s0, '#f59e0b')] };
  }
  if (days[2]) {
    out[e2] = { ...out[e2], [days[2]]: [mkShift('09:00', '17:00', s0, '#10b981')] };
  }
  if (days[4]) {
    out[e2] = {
      ...out[e2],
      [days[4]]: [...(out[e2]?.[days[4]] || []), mkShift('09:00', '17:00', s1, '#3b82f6')],
    };
  }
  if (days[1]) {
    out[e1] = { ...out[e1], [days[1]]: [mkShift('20:00', '08:00', s1, '#ec4899')] };
  }
  return out;
}

function mkShift(start: string, end: string, site: string, color: string): ShiftRec {
  return {
    start,
    end,
    site,
    notes: '',
    breakH: 0,
    breakM: 30,
    color,
    label: '',
    shiftRate: null,
  };
}

const defaultState = (): RotaJsState => ({
  rotaName: '',
  rotaView: 'table',
  days: [],
  employees: [],
  shifts: emptyShifts(),
  attendance: {},
  budget: 0,
  selectedColor: SHIFT_COLOR_OPTS[0],
  ctxShift: null,
  ctxEmp: null,
  copyShift: null,
  empModal_selected: new Set<string>(),
  orderDragIdx: null,
  inclBreaks: false,
});

type Ctx = {
  state: RotaJsState;
  rotaPlanId: number | null;
  pool: EmployeeRec[];
  poolLoading: boolean;
  initRota: (p: InitPayload) => void;
  loadRotaPlan: (plan: RotaPlanDetail, bootstrap?: InitPayload) => void;
  setRotaPlanId: (id: number | null) => void;
  saveRotaPlan: () => Promise<void>;
  resetRota: () => void;
  setRotaView: (v: RotaViewMode) => void;
  setRotaName: (name: string) => void;
  /** Change name, dates and length, saving at once. Rejects, changing nothing, if the save fails. */
  updateRotaDetails: (d: { name: string; startDate: string; dayCount: number; moveShifts: boolean }) => Promise<void>;
  setBudget: (n: number) => void;
  addDaysDelta: (delta: number) => void;
  setDayCount: (n: number, edge?: 'start' | 'end') => void;
  addEmployeesById: (ids: string[]) => void;
  /** Refresh staff pool from API; returns latest list. */
  refreshPool: () => Promise<EmployeeRec[]>;
  /** Add employee records to pool + rota (avoids stale pool after create). */
  addEmployeeRecords: (emps: EmployeeRec[]) => void;
  /** The row that holds shifts with nobody on them. */
  addOpenShiftsRow: () => void;
  removeEmployee: (id: string) => void;
  removeEmployees: (ids: string[]) => void;
  reorderEmployees: (ids: string[]) => void;
  setEmployeeRotaPending: (id: string, pending: boolean) => void;
  addShift: (empId: string, dk: string, s: ShiftRec) => void;
  updateShift: (empId: string, dk: string, idx: number, s: ShiftRec) => void;
  applyShiftChange: (
    edit: { empId: string; dk: string; idx: number } | null,
    assignees: string[],
    dk: string,
    s: ShiftRec,
    rates?: Record<string, number>
  ) => void;
  deleteShift: (empId: string, dk: string, idx: number) => void;
  copyShiftToDates: (empId: string, dk: string, idx: number, targets: string[]) => void;
  copyShiftToEmployee: (fromId: string, dk: string, idx: number, toId: string) => void;
  copyShiftToTargets: (fromId: string, dk: string, idx: number, empIds: string[], dates: string[]) => void;
  copyAllShiftsBetweenEmployees: (fromId: string, toId: string) => void;
  moveShiftToEmployee: (fromId: string, dk: string, idx: number, toId: string) => void;
  /** Hand a whole row (shifts and attendance) to someone else and take the old row off. */
  moveAllShiftsToEmployee: (fromId: string, toId: string) => void;
  moveShiftToDay: (empId: string, fromDk: string, idx: number, toDk: string, toEmpId?: string) => void;
  clearEmployeeShifts: (empId: string) => void;
  setAttendance: (key: string, a: AttendanceRec) => void;
  clearAttendance: (key: string) => void;
  beginUndoAction: (label: string) => void;
  undoLastAction: () => Promise<boolean>;
  canUndo: boolean;
  setCtxShift: (v: RotaJsState['ctxShift']) => void;
  setCtxEmp: (id: string | null) => void;
  setCopyShift: (v: RotaJsState['copyShift']) => void;
  setEmpModalSelected: (ids: string[]) => void;
  setOrderDragIdx: (n: number | null) => void;
  setSelectedColor: (c: string) => void;
  setInclBreaks: (v: boolean) => void;
  publishRota: (guardId?: number) => Promise<PublishRotaResult>;
  addBookingsToRota: (bookingIds: number[], onConflict?: 'vacant' | 'skip') => Promise<UpcomingBookingImportResult>;
  unpublishGuard: (guardId: number) => Promise<PublishRotaResult>;
  unpublishRota: () => Promise<PublishRotaResult>;
  publishedGuardIds: Set<string>;
  setPublishedGuardIds: (ids: number[] | string[]) => void;
  isEmployeePublished: (empId: string) => boolean;
  totalRotaHours: number;
  /** Hours columns show the full shift span (breaks not deducted). Display only. */
  showHoursWithoutBreak: boolean;
  setShowHoursWithoutBreak: (v: boolean) => void;
  empTotalHours: (empId: string) => number;
  dayTotalHours: (dk: string) => number;
  totalRotaPayable: number;
  empTotalPayable: (empId: string) => number;
  /** Payable hours (attendance-aware) behind the Payable £ figure. */
  empPayableHours: (empId: string) => number;
  /** Payable hours that resolved to no pay rate, so they add £0. */
  empUnratedPayableHours: (empId: string) => number;
  totalRotaChargeable: number;
  empTotalChargeable: (empId: string) => number;
  resolveShiftRate: (sh: { site?: string; shiftRate?: number | null }, empId?: string) => number;
  explainShiftRate: (sh: { site?: string; shiftRate?: number | null }, empId?: string) => RateExplanation;
  explainChargeRate: (sh: { site?: string; shiftRate?: number | null }, empId?: string) => RateExplanation;
  /** Hours columns deduct breaks unless this is true (display toggle or rota setting). */
  hoursInclBreaks: boolean;
  resolveShiftPayType: (sh: { payType?: PayType | null }, empId?: string) => PayType;
};

export type RateExplanation = {
  rate: number;
  /** shift / staff / site = pay rate source; site_bill / pay_fallback = charge rate source. */
  source: 'shift' | 'staff' | 'site' | 'site_bill' | 'pay_fallback' | 'none';
};

/** Booking shifts of the staff just published (everyone when no id) stop being held back. */
function markPublished(shifts: RotaJsState['shifts'], guardId?: string): RotaJsState['shifts'] {
  let changed = false;
  const out: RotaJsState['shifts'] = {};
  for (const [empId, byDay] of Object.entries(shifts)) {
    if (empId === OPEN_EMP_ID || (guardId && empId !== guardId)) {
      out[empId] = byDay;
      continue;
    }
    out[empId] = Object.fromEntries(
      Object.entries(byDay || {}).map(([dk, list]) => [
        dk,
        (list || []).map((sh) => {
          if (!sh.awaitingPublish) return sh;
          changed = true;
          return { ...sh, awaitingPublish: undefined };
        }),
      ])
    );
  }
  return changed ? out : shifts;
}

const RotaCtx = createContext<Ctx | null>(null);

export function RotaShiftsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<RotaJsState>(defaultState);
  const [rotaPlanId, setRotaPlanId] = useState<number | null>(null);
  const [publishedGuardIds, setPublishedGuardIdsState] = useState<Set<string>>(() => new Set());
  const [pool, setPool] = useState<EmployeeRec[]>([]);
  const [poolLoading, setPoolLoading] = useState(true);
  const [siteNames, setSiteNames] = useState<string[]>([]);
  const [siteRateByName, setSiteRateByName] = useState<Record<string, number>>({});
  const [guardRateById, setGuardRateById] = useState<Record<string, number>>({});
  const [siteBillRateByName, setSiteBillRateByName] = useState<Record<string, number>>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const poolRef = useRef(pool);
  poolRef.current = pool;
  const siteNamesRef = useRef(siteNames);
  siteNamesRef.current = siteNames;
  const lastSavedPayloadRef = useRef<string | null>(null);
  const saveGenRef = useRef(0);
  const rotaPlanIdRef = useRef<number | null>(null);
  /** Bumped after a failed autosave so the save effect runs again. */
  const [saveRetryTick, setSaveRetryTick] = useState(0);
  const saveFailedRef = useRef(false);
  const undoStackRef = useRef<
    {
      label: string;
      shifts: RotaJsState['shifts'];
      attendance: RotaJsState['attendance'];
      /** Only set when the action changed the rota's dates, so undo restores those too. */
      days?: string[];
    }[]
  >([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const pendingUndoLabelRef = useRef<string | null>(null);

  const pushUndoSnapshot = useCallback((label: string) => {
    const s = stateRef.current;
    undoStackRef.current = [
      ...undoStackRef.current.slice(-19),
      {
        label,
        shifts: structuredClone(s.shifts),
        attendance: structuredClone(s.attendance),
      },
    ];
    setUndoDepth(undoStackRef.current.length);
  }, []);

  const setPublishedGuardIds = useCallback((ids: number[] | string[]) => {
    setPublishedGuardIdsState(new Set(ids.map(String)));
  }, []);

  const undoLastAction = useCallback(async () => {
    const entry = undoStackRef.current.pop();
    setUndoDepth(undoStackRef.current.length);
    if (!entry) return false;
    pendingUndoLabelRef.current = entry.label;
    const next = {
      ...stateRef.current,
      shifts: entry.shifts,
      attendance: entry.attendance,
      ...(entry.days ? { days: entry.days } : {}),
    };
    stateRef.current = next;
    setState(next);
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const planId = rotaPlanId;
    if (!planId || next.days.length === 0) return true;
    const undoOf = pendingUndoLabelRef.current;
    pendingUndoLabelRef.current = null;
    try {
      const updated = await api.rotaPlans.update(planId, {
        name: next.rotaName,
        view_mode: next.rotaView,
        budget: next.budget,
        day_count: next.days.length,
        start_date: next.days[0],
        planner_data: serializePlannerState(next),
        is_undo: true,
        undo_of: undoOf || undefined,
      });
      if (updated.published_guard_ids) {
        setPublishedGuardIds(updated.published_guard_ids);
      }
    } catch {
      pendingUndoLabelRef.current = undoOf;
    }
    return true;
  }, [rotaPlanId, setPublishedGuardIds]);

  const beginUndoAction = useCallback((label: string) => {
    pushUndoSnapshot(label);
  }, [pushUndoSnapshot]);

  const isEmployeePublished = useCallback(
    (empId: string) => publishedGuardIds.has(String(empId)),
    [publishedGuardIds]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setPoolLoading(true);
      try {
        const [guards, sites] = await Promise.all([
          queryClient.fetchQuery({
            queryKey: ['guards', '', '', '', 'active'],
            queryFn: () => api.guards.list(),
            staleTime: 5 * 60 * 1000,
          }),
          queryClient.fetchQuery({
            queryKey: ['sites', 'list', 'active'],
            queryFn: () => api.sites.list({ view: 'active' }),
            staleTime: 5 * 60 * 1000,
          }),
        ]);
        if (cancelled) return;
        const freshPool = guardsToEmployees(guards);
        setPool(freshPool);
        setSiteNames(sites.map((s) => s.name));
        const rates: Record<string, number> = {};
        const billRates: Record<string, number> = {};
        for (const s of sites) {
          const staff = s.staff_hourly_rate != null && !Number.isNaN(Number(s.staff_hourly_rate)) ? Number(s.staff_hourly_rate) : null;
          const siteRate = s.default_hourly_rate != null && !Number.isNaN(Number(s.default_hourly_rate)) ? Number(s.default_hourly_rate) : null;
          if (siteRate != null && siteRate > 0) billRates[s.name.trim().toLowerCase()] = siteRate;
          const pay = staff != null && staff > 0 ? staff : siteRate;
          if (pay != null && pay > 0) {
            rates[s.name.trim().toLowerCase()] = pay;
          }
        }
        setSiteRateByName(rates);
        setSiteBillRateByName(billRates);

        if (cancelled) return;
        const gRates: Record<string, number> = {};
        for (const e of freshPool) {
          if (e.hourlyRate) gRates[e.id] = e.hourlyRate;
        }
        setGuardRateById(gRates);
        const poolWithRates = freshPool.map((e) =>
          gRates[e.id] != null ? { ...e, hourlyRate: gRates[e.id] } : e
        );
        setPool(poolWithRates);
        const byId = new Map(poolWithRates.map((e) => [e.id, e]));
        setState((prev) => {
          const next = {
            ...prev,
            employees: prev.employees.map((e) => {
              const live = byId.get(e.id);
              if (!live) return gRates[e.id] != null ? { ...e, hourlyRate: gRates[e.id] } : e;
              return {
                ...e,
                name: live.name || e.name,
                role: live.role || e.role,
                photoUrl: live.photoUrl ?? e.photoUrl,
                phone: live.phone ?? e.phone,
                hourlyRate: gRates[e.id] ?? e.hourlyRate ?? live.hourlyRate,
                payType: live.payType ?? e.payType,
                ratesByType: live.ratesByType ?? e.ratesByType,
              };
            }),
          };
          if (prev.days.length > 0) {
            lastSavedPayloadRef.current = serializePlannerState(next);
          }
          return next;
        });
      } catch {
        if (!cancelled) {
          setPool([]);
          setSiteNames([]);
          setSiteRateByName({});
          setSiteBillRateByName({});
          setGuardRateById({});
        }
      } finally {
        if (!cancelled) setPoolLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  /** The pay rate a shift resolves to and where it came from: shift → staff → site. */
  const explainShiftRate = useCallback(
    (sh: { site?: string; shiftRate?: number | null }, empId?: string): RateExplanation => {
      if (sh.shiftRate != null && !Number.isNaN(Number(sh.shiftRate)) && Number(sh.shiftRate) > 0) {
        return { rate: Number(sh.shiftRate), source: 'shift' };
      }
      if (empId && guardRateById[empId] != null && guardRateById[empId] > 0) {
        return { rate: guardRateById[empId], source: 'staff' };
      }
      const key = (sh.site || '').trim().toLowerCase();
      if (key && siteRateByName[key] != null && siteRateByName[key] > 0) {
        return { rate: siteRateByName[key], source: 'site' };
      }
      return { rate: 0, source: 'none' };
    },
    [siteRateByName, guardRateById]
  );

  const resolveShiftRate = useCallback(
    (sh: { site?: string; shiftRate?: number | null }, empId?: string) => explainShiftRate(sh, empId).rate,
    [explainShiftRate]
  );

  /** What the client is billed per hour: the site's client rate, else the pay rate, as invoices do. */
  const explainChargeRate = useCallback(
    (sh: { site?: string; shiftRate?: number | null }, empId?: string): RateExplanation => {
      const bill = siteBillRateByName[(sh.site || '').trim().toLowerCase()];
      if (bill != null) return { rate: bill, source: bill > 0 ? 'site_bill' : 'none' };
      const pay = explainShiftRate(sh, empId);
      return pay.rate > 0 ? { rate: pay.rate, source: 'pay_fallback' } : { rate: 0, source: 'none' };
    },
    [siteBillRateByName, explainShiftRate]
  );

  /** Profile job type for a staff member; legacy employees without one are hourly. */
  const employeePayType = useCallback(
    (s: RotaJsState, empId: string): PayType =>
      s.employees.find((e) => e.id === empId)?.payType ?? poolRef.current.find((e) => e.id === empId)?.payType ?? 'hourly',
    []
  );

  /** The staff member's profile rate for a job type, or null when none is set. */
  const profileRateFor = useCallback(
    (s: RotaJsState, empId: string, payType: PayType): number | null => {
      const emp = s.employees.find((e) => e.id === empId) ?? poolRef.current.find((e) => e.id === empId);
      const own = emp?.payType ?? 'hourly';
      const r = payType === own ? guardRateById[empId] ?? emp?.hourlyRate : emp?.ratesByType?.[payType];
      return r != null && Number(r) > 0 ? Number(r) : null;
    },
    [guardRateById]
  );

  /** A shift's job type: its own, else the staff profile's (shifts saved before job types). */
  const employeesNow = state.employees;
  const resolveShiftPayType = useCallback(
    (sh: { payType?: PayType | null }, empId?: string): PayType =>
      sh.payType ??
      (empId
        ? employeesNow.find((e) => e.id === empId)?.payType ?? poolRef.current.find((e) => e.id === empId)?.payType ?? 'hourly'
        : 'hourly'),
    [employeesNow]
  );

  const initRota = useCallback(
    (p: InitPayload) => {
      const days = buildDayRange(p.startDate, p.dayCount);
      let employees: EmployeeRec[] = [];
      let shifts = emptyShifts();
      if (p.copySeed && pool.length > 0) {
        employees = pool.slice(0, Math.min(5, pool.length));
        shifts = seedSampleShifts(days, pool, siteNames);
      } else if (p.staffIds?.length && pool.length > 0) {
        const idSet = new Set(p.staffIds);
        employees = pool.filter((e) => idSet.has(e.id));
      } else if (p.includeAllStaff && pool.length > 0) {
        employees = [...pool];
      }
      setState({
        ...defaultState(),
        rotaName: p.name,
        rotaView: p.view,
        days,
        budget: p.budget,
        employees,
        shifts,
        selectedColor: SHIFT_COLOR_OPTS[0],
      });
    },
    [pool, siteNames]
  );

  const resetRota = useCallback(() => {
    flushPendingSave();
    rotaPlanIdRef.current = null;
    setRotaPlanId(null);
    setPublishedGuardIdsState(new Set());
    setState(defaultState());
  }, []);

  const saveRotaPlan = useCallback(async () => {
    const s = stateRef.current;
    if (!rotaPlanId || s.days.length === 0) return;
    const undoOf = pendingUndoLabelRef.current;
    pendingUndoLabelRef.current = null;
    const payload = serializePlannerState(s);
    saveGenRef.current += 1;
    const updated = await api.rotaPlans.update(rotaPlanId, {
      name: s.rotaName,
      view_mode: s.rotaView,
      budget: s.budget,
      day_count: s.days.length,
      start_date: s.days[0],
      planner_data: payload,
      ...(undoOf ? { is_undo: true, undo_of: undoOf } : {}),
    });
    lastSavedPayloadRef.current = payload;
    if (updated.published_guard_ids) {
      setPublishedGuardIds(updated.published_guard_ids);
    }
  }, [rotaPlanId, setPublishedGuardIds]);

  useEffect(() => {
    if (!rotaPlanId || state.days.length === 0) return;
    const payload = serializePlannerState(state);
    if (payload === lastSavedPayloadRef.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const gen = ++saveGenRef.current;
    saveTimer.current = setTimeout(() => {
      const s = stateRef.current;
      const nextPayload = serializePlannerState(s);
      if (nextPayload === lastSavedPayloadRef.current) return;
      const undoOf = pendingUndoLabelRef.current;
      pendingUndoLabelRef.current = null;
      void api.rotaPlans
        .update(rotaPlanId, {
          name: s.rotaName,
          view_mode: s.rotaView,
          budget: s.budget,
          day_count: s.days.length,
          start_date: s.days[0],
          planner_data: nextPayload,
          ...(undoOf ? { is_undo: true, undo_of: undoOf } : {}),
        })
        .then((updated) => {
          if (saveFailedRef.current) {
            saveFailedRef.current = false;
            toast.success('Rota changes saved');
          }
          if (gen !== saveGenRef.current) return;
          lastSavedPayloadRef.current = nextPayload;
          if (updated.published_guard_ids) {
            setPublishedGuardIds(updated.published_guard_ids);
          }
        })
        .catch(() => {
          // Used to be swallowed: the change stayed on screen but never reached the
          // server, so it vanished on the next open. Say so and keep retrying.
          if (undoOf && !pendingUndoLabelRef.current) pendingUndoLabelRef.current = undoOf;
          if (!saveFailedRef.current) {
            saveFailedRef.current = true;
            toast.error('Rota changes could not be saved — retrying. Do not close this page.');
          }
          setTimeout(() => setSaveRetryTick((t) => t + 1), 5000);
        });
    }, 1500);
  }, [rotaPlanId, state, setPublishedGuardIds, saveRetryTick]);

  rotaPlanIdRef.current = rotaPlanId;

  /**
   * Send a debounced save now instead of dropping it. Leaving the rota, or switching to
   * another rota, inside the 1.5 s debounce used to cancel the save, so a rate entered
   * just before was lost.
   */
  const flushPendingSave = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const planId = rotaPlanIdRef.current;
    const s = stateRef.current;
    if (!planId || s.days.length === 0) return;
    const payload = serializePlannerState(s);
    if (payload === lastSavedPayloadRef.current) return;
    const undoOf = pendingUndoLabelRef.current;
    pendingUndoLabelRef.current = null;
    lastSavedPayloadRef.current = payload;
    void api.rotaPlans
      .update(planId, {
        name: s.rotaName,
        view_mode: s.rotaView,
        budget: s.budget,
        day_count: s.days.length,
        start_date: s.days[0],
        planner_data: payload,
        ...(undoOf ? { is_undo: true, undo_of: undoOf } : {}),
      })
      .catch(() => toast.error(`Your last change to "${s.rotaName || 'the rota'}" could not be saved. Open it and check.`));
  }, []);

  // Leaving the rota screens: save what is pending rather than drop it.
  useEffect(() => () => flushPendingSave(), [flushPendingSave]);

  // Closing or reloading the tab with unsaved changes: save now and ask the browser to confirm.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const planId = rotaPlanIdRef.current;
      if (!planId || stateRef.current.days.length === 0) return;
      if (serializePlannerState(stateRef.current) === lastSavedPayloadRef.current) return;
      flushPendingSave();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [flushPendingSave]);

  const loadRotaPlan = useCallback(
    (plan: RotaPlanDetail, bootstrap?: InitPayload) => {
      // Switching rota: the previous one's pending change is sent, not thrown away.
      if (rotaPlanIdRef.current !== plan.id) flushPendingSave();
      saveGenRef.current += 1;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const poolNow = poolRef.current;
      const siteNamesNow = siteNamesRef.current;
      setRotaPlanId(plan.id);
      setPublishedGuardIds(plan.published_guard_ids || []);
      const syncFromPool = (employees: EmployeeRec[]): EmployeeRec[] => {
        if (!poolNow.length) return employees;
        const byId = new Map(poolNow.map((e) => [e.id, e]));
        return employees.map((e) => {
          const live = byId.get(e.id);
          if (!live) return e;
          return {
            ...e,
            name: live.name || e.name,
            role: live.role || e.role,
            photoUrl: live.photoUrl ?? e.photoUrl,
            phone: live.phone ?? e.phone,
            hourlyRate: live.hourlyRate ?? e.hourlyRate,
            payType: live.payType ?? e.payType,
            ratesByType: live.ratesByType ?? e.ratesByType,
          };
        });
      };
      const commit = (next: RotaJsState) => {
        lastSavedPayloadRef.current = serializePlannerState(next);
        setState(next);
      };
      if (plan.planner_data) {
        setState((s) => {
          const next = applyPlannerPayload(s, plan.planner_data, plan.name);
          const synced = { ...next, employees: syncFromPool(next.employees) };
          lastSavedPayloadRef.current = serializePlannerState(synced);
          return synced;
        });
        return;
      }
      if (bootstrap) {
        const days = buildDayRange(bootstrap.startDate, bootstrap.dayCount);
        let employees: EmployeeRec[] = [];
        let shifts = emptyShifts();
        if (bootstrap.copySeed && poolNow.length > 0) {
          employees = poolNow.slice(0, Math.min(5, poolNow.length));
          shifts = seedSampleShifts(days, poolNow, siteNamesNow);
        } else if (bootstrap.staffIds?.length && poolNow.length > 0) {
          const idSet = new Set(bootstrap.staffIds);
          employees = poolNow.filter((e) => idSet.has(e.id));
        } else if (bootstrap.includeAllStaff && poolNow.length > 0) {
          employees = [...poolNow];
        }
        commit({
          ...defaultState(),
          rotaName: plan.name,
          rotaView: (plan.view_mode === 'dnd' ? 'table' : plan.view_mode as RotaViewMode) || bootstrap.view,
          days,
          budget: plan.budget ?? bootstrap.budget,
          employees: syncFromPool(employees),
          shifts,
          selectedColor: SHIFT_COLOR_OPTS[0],
        });
      } else {
        setState((s) => {
          const next = {
            ...applyPlannerPayload(s, null, plan.name),
            rotaView: (plan.view_mode === 'dnd' ? 'table' : plan.view_mode as RotaViewMode) || 'table',
            days: buildDayRange(plan.start_date, plan.day_count),
            budget: plan.budget ?? 0,
          };
          lastSavedPayloadRef.current = serializePlannerState(next);
          return next;
        });
      }
    },
    [setPublishedGuardIds]
  );

  const setRotaView = useCallback((rotaView: RotaViewMode) => {
    setState((s) => ({ ...s, rotaView }));
  }, []);

  const setRotaName = useCallback((rotaName: string) => {
    setState((s) => ({ ...s, rotaName }));
  }, []);

  const updateRotaDetails = useCallback(
    async (d: { name: string; startDate: string; dayCount: number; moveShifts: boolean }) => {
      const s = stateRef.current;
      if (!rotaPlanId || s.days.length === 0) throw new Error('Rota is not loaded yet');
      const samePeriod = d.startDate === s.days[0] && d.dayCount === s.days.length;
      const apply = (cur: RotaJsState): RotaJsState => ({
        ...(samePeriod ? cur : applyRotaPeriod(cur, d.startDate, d.dayCount, d.moveShifts)),
        rotaName: d.name,
      });
      const next = apply(s);
      const payload = serializePlannerState(next);
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      saveGenRef.current += 1;
      try {
        // The name is not part of the planner payload, so autosave alone would miss a rename.
        const updated = await api.rotaPlans.update(rotaPlanId, {
          name: next.rotaName,
          view_mode: next.rotaView,
          budget: next.budget,
          day_count: next.days.length,
          start_date: next.days[0],
          planner_data: payload,
        });
        if (rotaPlanIdRef.current !== rotaPlanId) return;
        if (!samePeriod) {
          pushUndoSnapshot('Change rota dates');
          undoStackRef.current[undoStackRef.current.length - 1].days = [...s.days];
        }
        lastSavedPayloadRef.current = payload;
        setState(apply);
        if (updated.published_guard_ids) setPublishedGuardIds(updated.published_guard_ids);
      } catch (e) {
        // Any earlier edit whose autosave was cancelled above still has to go out.
        setSaveRetryTick((t) => t + 1);
        throw e;
      }
    },
    [rotaPlanId, pushUndoSnapshot, setPublishedGuardIds]
  );

  const setBudget = useCallback((budget: number) => {
    setState((s) => ({ ...s, budget }));
  }, []);

  const addDaysDelta = useCallback((delta: number) => {
    setState((s) => {
      if (s.days.length === 0) return s;
      const start = s.days[0];
      const n = Math.max(1, s.days.length + delta);
      const days = buildDayRange(start, n);
      const keep = new Set(days);
      if (days.length >= s.days.length) {
        return { ...s, days };
      }
      // Prune shifts and attendance for removed days
      const shifts: RotaJsState['shifts'] = {};
      for (const [empId, byDay] of Object.entries(s.shifts)) {
        const nextByDay: Record<string, ShiftRec[]> = {};
        for (const [dk, list] of Object.entries(byDay || {})) {
          if (keep.has(dk) && list?.length) nextByDay[dk] = list;
        }
        shifts[empId] = nextByDay;
      }
      const attendance: RotaJsState['attendance'] = {};
      for (const [key, rec] of Object.entries(s.attendance)) {
        const dk = key.split(':')[1];
        if (dk && keep.has(dk)) attendance[key] = rec;
      }
      return { ...s, days, shifts, attendance };
    });
  }, []);

  const setDayCount = useCallback((n: number, edge: 'start' | 'end' = 'end') => {
    setState((s) => {
      if (s.days.length === 0) return s;
      const count = Math.max(1, Math.min(90, Math.floor(n)));
      if (count === s.days.length) return s;

      const pruneToDays = (days: string[]) => {
        const keep = new Set(days);
        const shifts: RotaJsState['shifts'] = {};
        for (const [empId, byDay] of Object.entries(s.shifts)) {
          const nextByDay: Record<string, ShiftRec[]> = {};
          for (const [dk, list] of Object.entries(byDay || {})) {
            if (keep.has(dk) && list?.length) nextByDay[dk] = list;
          }
          shifts[empId] = nextByDay;
        }
        const attendance: RotaJsState['attendance'] = {};
        for (const [key, rec] of Object.entries(s.attendance)) {
          const dk = key.split(':')[1];
          if (dk && keep.has(dk)) attendance[key] = rec;
        }
        return { ...s, days, shifts, attendance };
      };

      if (edge === 'start') {
        if (count > s.days.length) {
          const add = count - s.days.length;
          const newStart = dateKey(addDays(parseDateKey(s.days[0]), -add));
          return { ...s, days: buildDayRange(newStart, count) };
        }
        const remove = s.days.length - count;
        return pruneToDays(s.days.slice(remove));
      }

      const days = buildDayRange(s.days[0], count);
      if (count >= s.days.length) {
        return { ...s, days };
      }
      return pruneToDays(days);
    });
  }, []);

  const addEmployeesById = useCallback(
    (ids: string[]) => {
      setState((s) => {
        const have = new Set(s.employees.map((e) => e.id));
        const add = ids
          .map((id) => pool.find((e) => e.id === id))
          .filter((e): e is EmployeeRec => !!e && !have.has(e.id));
        return { ...s, employees: [...s.employees, ...add] };
      });
    },
    [pool]
  );

  const refreshPool = useCallback(async () => {
    const guards = await queryClient.fetchQuery({
      queryKey: ['guards', '', '', '', 'active'],
      queryFn: () => api.guards.list(),
      staleTime: 0,
    });
    const fresh = guardsToEmployees(guards).map((e) =>
      e.hourlyRate == null && guardRateById[e.id] != null ? { ...e, hourlyRate: guardRateById[e.id] } : e
    );
    setPool(fresh);
    return fresh;
  }, [guardRateById, queryClient]);

  const addEmployeeRecords = useCallback((emps: EmployeeRec[]) => {
    if (!emps.length) return;
    setPool((prev) => {
      const have = new Set(prev.map((e) => e.id));
      const add = emps.filter((e) => !have.has(e.id));
      return add.length ? [...prev, ...add] : prev;
    });
    setState((s) => {
      const have = new Set(s.employees.map((e) => e.id));
      const add = emps.filter((e) => !have.has(e.id));
      return add.length ? { ...s, employees: [...s.employees, ...add] } : s;
    });
  }, []);

  const addOpenShiftsRow = useCallback(() => {
    setState((s) =>
      s.employees.some((e) => e.id === OPEN_EMP_ID)
        ? s
        : {
            ...s,
            // Matches OPEN_EMP on the server.
            employees: [...s.employees, { id: OPEN_EMP_ID, name: 'Open shifts', role: 'Unassigned', avatarColor: '#94a3b8' }],
          }
    );
  }, []);

  const removeEmployee = useCallback((id: string) => {
    setState((s) => {
      const shifts = { ...s.shifts };
      delete shifts[id];
      const attendance = { ...s.attendance };
      for (const k of Object.keys(attendance)) {
        if (k.startsWith(`${id}:`)) delete attendance[k];
      }
      return {
        ...s,
        employees: s.employees.filter((e) => e.id !== id),
        shifts,
        attendance,
      };
    });
  }, []);

  const removeEmployees = useCallback((ids: string[]) => {
    const idSet = new Set(ids.filter(Boolean));
    if (!idSet.size) return;
    setState((s) => {
      const shifts = { ...s.shifts };
      const attendance = { ...s.attendance };
      for (const id of idSet) {
        delete shifts[id];
        for (const k of Object.keys(attendance)) {
          if (k.startsWith(`${id}:`)) delete attendance[k];
        }
      }
      return {
        ...s,
        employees: s.employees.filter((e) => !idSet.has(e.id)),
        shifts,
        attendance,
      };
    });
  }, []);

  const reorderEmployees = useCallback((ids: string[]) => {
    setState((s) => {
      const map = new Map(s.employees.map((e) => [e.id, e]));
      const employees = ids.map((id) => map.get(id)).filter(Boolean) as EmployeeRec[];
      const rest = s.employees.filter((e) => !ids.includes(e.id));
      return { ...s, employees: [...employees, ...rest] };
    });
  }, []);

  const setEmployeeRotaPending = useCallback((id: string, pending: boolean) => {
    setState((s) => ({
      ...s,
      employees: s.employees.map((e) =>
        e.id === id ? { ...e, rotaPending: pending ? true : undefined } : e
      ),
    }));
  }, []);

  const addShift = useCallback((empId: string, dk: string, sh: ShiftRec) => {
    setState((s) => {
      const emp = { ...s.shifts[empId] } as Record<string, ShiftRec[]>;
      const list = [...(emp[dk] || []), sh];
      emp[dk] = list;
      return { ...s, shifts: { ...s.shifts, [empId]: emp } };
    });
  }, []);

  const updateShift = useCallback((empId: string, dk: string, idx: number, sh: ShiftRec) => {
    setState((s) => {
      const emp = { ...s.shifts[empId] } as Record<string, ShiftRec[]>;
      const list = [...(emp[dk] || [])];
      list[idx] = sh;
      emp[dk] = list;
      return { ...s, shifts: { ...s.shifts, [empId]: emp } };
    });
  }, []);

  /** Edit/create shifts in one state update so attendance indexes are not lost mid-save. */
  const applyShiftChange = useCallback(
    (
      edit: { empId: string; dk: string; idx: number } | null,
      assignees: string[],
      dk: string,
      sh: ShiftRec,
      rates?: Record<string, number>
    ) => {
      const ids = assignees.filter(Boolean);
      if (!ids.length || !dk) return;
      pushUndoSnapshot('Assign / edit shift');
      setState((s) => {
        let shifts = { ...s.shifts };
        const attendance = { ...s.attendance };
        let preserved: AttendanceRec | undefined;

        const empRate = (empId: string, payType: PayType): number | null => profileRateFor(s, empId, payType);

        const deleteAt = (empId: string, day: string, idx: number) => {
          const empShifts = { ...(shifts[empId] || {}) } as Record<string, ShiftRec[]>;
          const list = [...(empShifts[day] || [])];
          const oldLen = list.length;
          if (idx < 0 || idx >= oldLen) return;
          const key = attKey(empId, day, idx);
          if (!preserved && attendance[key]) preserved = { ...attendance[key] };
          list.splice(idx, 1);
          empShifts[day] = list;
          shifts = { ...shifts, [empId]: empShifts };
          for (let i = idx; i < oldLen - 1; i++) {
            const fromKey = attKey(empId, day, i + 1);
            const toKey = attKey(empId, day, i);
            if (attendance[fromKey]) {
              attendance[toKey] = { ...attendance[fromKey], si: i };
              delete attendance[fromKey];
            } else {
              delete attendance[toKey];
            }
          }
          delete attendance[attKey(empId, day, oldLen - 1)];
        };

        const addAt = (empId: string, day: string, shift: ShiftRec, withAtt?: AttendanceRec) => {
          const empShifts = { ...(shifts[empId] || {}) } as Record<string, ShiftRec[]>;
          const list = [...(empShifts[day] || []), shift];
          const newIdx = list.length - 1;
          empShifts[day] = list;
          shifts = { ...shifts, [empId]: empShifts };
          if (withAtt) {
            attendance[attKey(empId, day, newIdx)] = {
              ...withAtt,
              empId,
              dk: day,
              si: newIdx,
            };
          }
        };

        if (edit && ids.length === 1 && ids[0] === edit.empId && dk === edit.dk) {
          const empShifts = { ...(shifts[edit.empId] || {}) } as Record<string, ShiftRec[]>;
          const list = [...(empShifts[edit.dk] || [])];
          if (!list[edit.idx]) return s;
          list[edit.idx] = { ...sh };
          empShifts[edit.dk] = list;
          return { ...s, shifts: { ...shifts, [edit.empId]: empShifts }, attendance };
        }

        if (edit) {
          deleteAt(edit.empId, edit.dk, edit.idx);
        }

        ids.forEach((id, i) => {
          const reassigned = !edit || id !== edit.empId;
          const payType = sh.payType ?? employeePayType(s, id);
          let shiftRate: number | null;
          if (rates && Object.prototype.hasOwnProperty.call(rates, id)) {
            const r = Number(rates[id]);
            shiftRate = r > 0 ? r : null;
          } else if (reassigned) {
            shiftRate = empRate(id, payType);
          } else {
            shiftRate =
              sh.shiftRate != null && !Number.isNaN(Number(sh.shiftRate)) && Number(sh.shiftRate) > 0
                ? Number(sh.shiftRate)
                : null;
          }
          addAt(id, dk, { ...(i === 0 ? sh : detachFromBooking(sh)), shiftRate, payType }, i === 0 ? preserved : undefined);
        });

        return { ...s, shifts, attendance };
      });
    },
    [profileRateFor, employeePayType, pushUndoSnapshot]
  );

  const deleteShift = useCallback((empId: string, dk: string, idx: number) => {
    pushUndoSnapshot('Delete shift');
    setState((s) => {
      const emp = { ...s.shifts[empId] } as Record<string, ShiftRec[]>;
      const list = [...(emp[dk] || [])];
      const oldLen = list.length;
      list.splice(idx, 1);
      emp[dk] = list;
      const shifts = { ...s.shifts, [empId]: emp };
      const attendance = { ...s.attendance };
      for (let i = idx; i < oldLen - 1; i++) {
        const fromKey = attKey(empId, dk, i + 1);
        const toKey = attKey(empId, dk, i);
        if (attendance[fromKey]) {
          attendance[toKey] = { ...attendance[fromKey], si: i };
          delete attendance[fromKey];
        } else {
          delete attendance[toKey];
        }
      }
      delete attendance[attKey(empId, dk, oldLen - 1)];
      return { ...s, shifts, attendance };
    });
  }, [pushUndoSnapshot]);

  /** A shift handed to someone else takes their own terms: job type and rate. */
  const withStaffRate = useCallback(
    (s: RotaJsState, sh: ShiftRec, empId: string): ShiftRec => {
      const payType = employeePayType(s, empId);
      const shiftRate = profileRateFor(s, empId, payType);
      // No profile rate to take: keep what the shift already pays rather than blanking it.
      return shiftRate != null ? { ...sh, payType, shiftRate } : { ...sh };
    },
    [employeePayType, profileRateFor]
  );

  const copyShiftToDates = useCallback((empId: string, dk: string, idx: number, targets: string[]) => {
    pushUndoSnapshot('Copy shift');
    setState((s) => {
      const src = s.shifts[empId]?.[dk]?.[idx];
      if (!src) return s;
      const emp = { ...s.shifts[empId] } as Record<string, ShiftRec[]>;
      for (const t of targets) {
        if (!s.days.includes(t)) continue;
        // Same person, so the shift keeps the rate it already has.
        emp[t] = [...(emp[t] || []), { ...detachFromBooking(src) }];
      }
      return { ...s, shifts: { ...s.shifts, [empId]: emp } };
    });
  }, [withStaffRate, pushUndoSnapshot]);

  const copyShiftToTargets = useCallback(
    (fromId: string, dk: string, idx: number, empIds: string[], dates: string[]) => {
      pushUndoSnapshot('Copy shift');
      setState((s) => {
        const booked = s.shifts[fromId]?.[dk]?.[idx];
        if (!booked) return s;
        const src = detachFromBooking(booked);
        const targetEmps = empIds.length ? empIds : [fromId];
        const targetDays = (dates.length ? dates : [dk]).filter((d) => s.days.includes(d));
        if (!targetDays.length) return s;

        const shifts = { ...s.shifts };
        for (const empId of targetEmps) {
          const byDay = { ...(shifts[empId] || {}) } as Record<string, ShiftRec[]>;
          for (const day of targetDays) {
            if (empId === fromId && day === dk) continue;
            byDay[day] = [...(byDay[day] || []), empId === fromId ? { ...src } : withStaffRate(s, src, empId)];
          }
          shifts[empId] = byDay;
        }
        return { ...s, shifts };
      });
    },
    [withStaffRate, pushUndoSnapshot]
  );

  const copyShiftToEmployee = useCallback((fromId: string, dk: string, idx: number, toId: string) => {
    if (fromId === toId) return;
    pushUndoSnapshot('Copy shift');
    setState((s) => {
      const src = s.shifts[fromId]?.[dk]?.[idx];
      if (!src) return s;
      const toEmp = { ...(s.shifts[toId] || {}) } as Record<string, ShiftRec[]>;
      toEmp[dk] = [...(toEmp[dk] || []), withStaffRate(s, detachFromBooking(src), toId)];
      return { ...s, shifts: { ...s.shifts, [toId]: toEmp } };
    });
  }, [withStaffRate, pushUndoSnapshot]);

  const copyAllShiftsBetweenEmployees = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return;
    pushUndoSnapshot('Copy shifts');
    setState((s) => {
      const from = s.shifts[fromId];
      if (!from) return s;
      const toEmp = { ...(s.shifts[toId] || {}) } as Record<string, ShiftRec[]>;
      for (const dk of Object.keys(from)) {
        const blocks = from[dk] || [];
        toEmp[dk] = [...(toEmp[dk] || []), ...blocks.map((b) => withStaffRate(s, detachFromBooking(b), toId))];
      }
      return { ...s, shifts: { ...s.shifts, [toId]: toEmp } };
    });
  }, [withStaffRate, pushUndoSnapshot]);

  const moveShiftToEmployee = useCallback((fromId: string, dk: string, idx: number, toId: string) => {
    if (fromId === toId) return;
    pushUndoSnapshot('Move shift');
    setState((s) => {
      const fromEmp = s.shifts[fromId];
      const srcList = fromEmp?.[dk];
      if (!srcList?.[idx]) return s;
      const shift = withStaffRate(s, srcList[idx], toId);

      const fromCopy = { ...fromEmp } as Record<string, ShiftRec[]>;
      const fromList = [...(fromCopy[dk] || [])];
      const oldLen = fromList.length;
      fromList.splice(idx, 1);
      fromCopy[dk] = fromList;

      const toEmp = { ...(s.shifts[toId] || {}) } as Record<string, ShiftRec[]>;
      const toList = [...(toEmp[dk] || []), shift];
      toEmp[dk] = toList;
      const newIdx = toList.length - 1;

      const attendance = { ...s.attendance };
      const srcAttKey = attKey(fromId, dk, idx);
      if (attendance[srcAttKey]) {
        attendance[attKey(toId, dk, newIdx)] = { ...attendance[srcAttKey], si: newIdx };
        delete attendance[srcAttKey];
      }
      for (let i = idx; i < oldLen - 1; i++) {
        const fromKey = attKey(fromId, dk, i + 1);
        const toKey = attKey(fromId, dk, i);
        if (attendance[fromKey]) {
          attendance[toKey] = { ...attendance[fromKey], si: i };
          delete attendance[fromKey];
        } else {
          delete attendance[toKey];
        }
      }
      delete attendance[attKey(fromId, dk, oldLen - 1)];

      return {
        ...s,
        shifts: { ...s.shifts, [fromId]: fromCopy, [toId]: toEmp },
        attendance,
      };
    });
  }, [withStaffRate, pushUndoSnapshot]);

  const moveAllShiftsToEmployee = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return;
    pushUndoSnapshot('Move all shifts');
    setState((s) => {
      const target = s.employees.find((e) => e.id === toId) ?? pool.find((e) => e.id === toId);
      if (!target) return s;
      const toEmp = { ...(s.shifts[toId] || {}) } as Record<string, ShiftRec[]>;
      const attendance = { ...s.attendance };
      for (const [dk, blocks] of Object.entries(s.shifts[fromId] || {})) {
        const list = [...(toEmp[dk] || [])];
        (blocks || []).forEach((b, idx) => {
          const rec = s.attendance[attKey(fromId, dk, idx)];
          if (rec) attendance[attKey(toId, dk, list.length)] = { ...rec, empId: toId, si: list.length };
          list.push(withStaffRate(s, b, toId));
        });
        toEmp[dk] = list;
      }
      for (const k of Object.keys(attendance)) if (k.startsWith(`${fromId}:`)) delete attendance[k];
      const shifts = { ...s.shifts, [toId]: toEmp };
      delete shifts[fromId];
      const onRota = s.employees.some((e) => e.id === toId);
      const employees = onRota
        ? s.employees.filter((e) => e.id !== fromId)
        : s.employees.map((e) => (e.id === fromId ? target : e));
      return { ...s, employees, shifts, attendance };
    });
  }, [pool, withStaffRate, pushUndoSnapshot]);

  const moveShiftToDay = useCallback((empId: string, fromDk: string, idx: number, toDk: string, toEmpId?: string) => {
    const destEmp = toEmpId || empId;
    if (empId === destEmp && fromDk === toDk) return;
    pushUndoSnapshot('Move shift');
    setState((s) => {
      const fromEmp = s.shifts[empId];
      const srcList = fromEmp?.[fromDk];
      if (!srcList?.[idx]) return s;
      const shift = empId === destEmp ? { ...srcList[idx] } : withStaffRate(s, srcList[idx], destEmp);

      const fromCopy = { ...(fromEmp || {}) } as Record<string, ShiftRec[]>;
      const fromList = [...(fromCopy[fromDk] || [])];
      const oldLen = fromList.length;
      fromList.splice(idx, 1);
      fromCopy[fromDk] = fromList;

      const toEmp = empId === destEmp ? fromCopy : ({ ...(s.shifts[destEmp] || {}) } as Record<string, ShiftRec[]>);
      const toList = [...(toEmp[toDk] || []), shift];
      toEmp[toDk] = toList;
      const newIdx = toList.length - 1;

      const attendance = { ...s.attendance };
      const srcAttKey = attKey(empId, fromDk, idx);
      if (attendance[srcAttKey]) {
        attendance[attKey(destEmp, toDk, newIdx)] = {
          ...attendance[srcAttKey],
          empId: destEmp,
          dk: toDk,
          si: newIdx,
        };
        delete attendance[srcAttKey];
      }
      for (let i = idx; i < oldLen - 1; i++) {
        const fromKey = attKey(empId, fromDk, i + 1);
        const toKey = attKey(empId, fromDk, i);
        if (attendance[fromKey]) {
          attendance[toKey] = { ...attendance[fromKey], si: i };
          delete attendance[fromKey];
        } else {
          delete attendance[toKey];
        }
      }
      delete attendance[attKey(empId, fromDk, oldLen - 1)];

      const shifts = { ...s.shifts, [empId]: fromCopy };
      if (empId !== destEmp) shifts[destEmp] = toEmp;

      return { ...s, shifts, attendance };
    });
  }, [withStaffRate, pushUndoSnapshot]);

  const clearEmployeeShifts = useCallback((empId: string) => {
    pushUndoSnapshot('Clear shifts');
    setState((s) => {
      const shifts = { ...s.shifts };
      shifts[empId] = {};
      const attendance = { ...s.attendance };
      for (const k of Object.keys(attendance)) {
        if (k.startsWith(`${empId}:`)) delete attendance[k];
      }
      return { ...s, shifts, attendance };
    });
  }, [pushUndoSnapshot]);

  const setAttendance = useCallback((key: string, a: AttendanceRec) => {
    setState((s) => ({ ...s, attendance: { ...s.attendance, [key]: a } }));
  }, []);

  const clearAttendance = useCallback((key: string) => {
    setState((s) => {
      if (!s.attendance[key]) return s;
      const attendance = { ...s.attendance };
      delete attendance[key];
      return { ...s, attendance };
    });
  }, []);

  const setCtxShift = useCallback((ctxShift: RotaJsState['ctxShift']) => {
    setState((s) => ({ ...s, ctxShift }));
  }, []);

  const setCtxEmp = useCallback((ctxEmp: string | null) => {
    setState((s) => ({ ...s, ctxEmp }));
  }, []);

  const setCopyShift = useCallback((copyShift: RotaJsState['copyShift']) => {
    setState((s) => ({ ...s, copyShift }));
  }, []);

  const setEmpModalSelected = useCallback((ids: string[]) => {
    setState((s) => ({ ...s, empModal_selected: new Set(ids) }));
  }, []);

  const setOrderDragIdx = useCallback((orderDragIdx: number | null) => {
    setState((s) => ({ ...s, orderDragIdx }));
  }, []);

  const setSelectedColor = useCallback((selectedColor: string) => {
    setState((s) => ({ ...s, selectedColor }));
  }, []);

  /**
   * Kept as a no-op: hours are always net of breaks. An unpaid break subtracts from a
   * shift and can never add to it, so there is nothing left to toggle — the field
   * survives only so plans saved by older builds still load.
   */
  const setInclBreaks = useCallback((_inclBreaks: boolean) => {
    setState((s) => (s.inclBreaks ? { ...s, inclBreaks: false } : s));
  }, []);

  const publishRota = useCallback(
    async (guardId?: number): Promise<PublishRotaResult> => {
      if (rotaPlanId) {
        await saveRotaPlan();
        const result = await api.rotaPlans.publish(rotaPlanId, guardId);
        // The server has published these now. Keeping the mark here would have the next
        // save ask for them to be held back again.
        const only = guardId != null ? String(guardId) : undefined;
        undoStackRef.current = undoStackRef.current.map((u) => ({ ...u, shifts: markPublished(u.shifts, only) }));
        setState((s) => {
          const shifts = markPublished(s.shifts, only);
          if (shifts === s.shifts) return s;
          const next = { ...s, shifts };
          if (serializePlannerState(s) === lastSavedPayloadRef.current) {
            lastSavedPayloadRef.current = serializePlannerState(next);
          }
          return next;
        });
        if (result.published_guard_ids) {
          setPublishedGuardIds(result.published_guard_ids);
        } else if (guardId != null) {
          setPublishedGuardIdsState((prev) => {
            const next = new Set(prev);
            next.add(String(guardId));
            return next;
          });
        }
        return result;
      }
      const sites = await api.sites.list();
      const siteByName = new Map(sites.map((s) => [normalizeSiteKey(s.name), s.id]));
      let created = 0;
      let skipped = 0;
      const errors: string[] = [];
      const empKeys =
        guardId != null ? [String(guardId)] : Object.keys(state.shifts);
      for (const empId of empKeys) {
        const gid = parseInt(empId, 10);
        if (!gid) continue;
        const byD = state.shifts[empId] || {};
        for (const dk of Object.keys(byD)) {
          for (const sh of byD[dk] || []) {
            const siteKey = normalizeSiteKey(sh.site);
            const siteId = siteByName.get(siteKey);
            if (!siteId) {
              skipped++;
              errors.push(
                siteKey
                  ? `No site named "${sh.site}" (${dk})`
                  : `One-off shift on ${dk} (no site — skipped on publish)`
              );
              continue;
            }
            await api.assignments.create({
              guard_id: gid,
              site_id: siteId,
              date: dk,
              shift_start: sh.start,
              shift_end: sh.end,
              break_minutes: (sh.breakH || 0) * 60 + (sh.breakM || 0),
              shift_type: sh.shiftType || classifyShiftType(sh.start, sh.end) || 'morning',
              ...(sh.shiftRate != null && !Number.isNaN(Number(sh.shiftRate))
                ? { shift_rate: Number(sh.shiftRate) }
                : {}),
              pay_type: resolveShiftPayType(sh, empId),
            });
            created++;
          }
        }
      }
      if (guardId != null) {
        setPublishedGuardIdsState((prev) => {
          const next = new Set(prev);
          next.add(String(guardId));
          return next;
        });
      }
      return { created, skipped, errors };
    },
    [rotaPlanId, saveRotaPlan, state.shifts, setPublishedGuardIds, resolveShiftPayType]
  );

  /** Save, put the chosen bookings on this rota, then show it with their shifts. */
  const addBookingsToRota = useCallback(
    async (bookingIds: number[], onConflict?: 'vacant' | 'skip'): Promise<UpcomingBookingImportResult> => {
      if (!rotaPlanId) throw new Error('Save the rota before adding bookings.');
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      await saveRotaPlan();
      const result = await api.upcomingBookings.addToRota({
        rota_plan_id: rotaPlanId,
        booking_ids: bookingIds,
        ...(onConflict ? { on_conflict: onConflict } : {}),
      });
      if (result.added > 0) {
        const plan = await api.rotaPlans.get(rotaPlanId);
        pushUndoSnapshot('Add bookings');
        loadRotaPlan(plan);
      }
      return result;
    },
    [rotaPlanId, saveRotaPlan, loadRotaPlan, pushUndoSnapshot]
  );

  const unpublishGuard = useCallback(
    async (guardId: number): Promise<PublishRotaResult> => {
      if (!rotaPlanId) {
        setPublishedGuardIdsState((prev) => {
          const next = new Set(prev);
          next.delete(String(guardId));
          return next;
        });
        return { created: 0, skipped: 0, errors: [] };
      }
      const result = await api.rotaPlans.unpublishGuard(rotaPlanId, guardId);
      if (result.published_guard_ids) {
        setPublishedGuardIds(result.published_guard_ids);
      } else {
        setPublishedGuardIdsState((prev) => {
          const next = new Set(prev);
          next.delete(String(guardId));
          return next;
        });
      }
      return result;
    },
    [rotaPlanId, setPublishedGuardIds]
  );

  const unpublishRota = useCallback(async (): Promise<PublishRotaResult> => {
    if (!rotaPlanId) {
      setPublishedGuardIdsState(new Set());
      return { created: 0, skipped: 0, errors: [] };
    }
    const result = await api.rotaPlans.unpublish(rotaPlanId);
    setPublishedGuardIds(result.published_guard_ids || []);
    return result;
  }, [rotaPlanId, setPublishedGuardIds]);

  // Display only: the hours columns can show the full shift span (breaks not taken
  // off). Pay, saved hours and invoices keep using state.inclBreaks.
  const [showHoursWithoutBreak, setShowHoursWithoutBreak] = useState(false);
  const hoursInclBreaks = state.inclBreaks || showHoursWithoutBreak;

  const totalRotaHours = useMemo(() => {
    let t = 0;
    for (const empId of Object.keys(state.shifts)) {
      const byD = state.shifts[empId];
      for (const dk of Object.keys(byD)) {
        (byD[dk] || []).forEach((sh, idx) => {
          const att = state.attendance[attKey(empId, dk, idx)];
          t += countedHoursForAttendance(sh, att, hoursInclBreaks);
        });
      }
    }
    return t;
  }, [state.shifts, state.attendance, hoursInclBreaks]);

  const empHoursById = useMemo(() => {
    const m: Record<string, number> = {};
    for (const empId of Object.keys(state.shifts)) {
      const byD = state.shifts[empId];
      let t = 0;
      for (const dk of Object.keys(byD || {})) {
        (byD[dk] || []).forEach((sh, idx) => {
          t += countedHoursForAttendance(sh, state.attendance[attKey(empId, dk, idx)], hoursInclBreaks);
        });
      }
      m[empId] = t;
    }
    return m;
  }, [state.shifts, state.attendance, hoursInclBreaks]);

  const empTotalHours = useCallback((empId: string) => empHoursById[empId] || 0, [empHoursById]);

  const dayHoursByKey = useMemo(() => {
    const m: Record<string, number> = {};
    for (const empId of Object.keys(state.shifts)) {
      const byD = state.shifts[empId];
      for (const dk of Object.keys(byD || {})) {
        let t = m[dk] || 0;
        (byD[dk] || []).forEach((sh, idx) => {
          t += countedHoursForAttendance(sh, state.attendance[attKey(empId, dk, idx)], hoursInclBreaks);
        });
        m[dk] = t;
      }
    }
    return m;
  }, [state.shifts, state.attendance, hoursInclBreaks]);

  const dayTotalHours = useCallback((dk: string) => dayHoursByKey[dk] || 0, [dayHoursByKey]);

  const totalRotaPayable = useMemo(() => {
    let t = 0;
    for (const empId of Object.keys(state.shifts)) {
      const byD = state.shifts[empId];
      for (const dk of Object.keys(byD)) {
        (byD[dk] || []).forEach((sh, idx) => {
          const att = state.attendance[attKey(empId, dk, idx)];
          const hrs = payableHoursForAttendance(sh, att, state.inclBreaks);
          if (hrs <= 0) return;
          t += shiftPayAmount(hrs, resolveShiftRate(sh, empId), resolveShiftPayType(sh, empId));
        });
      }
    }
    return t;
  }, [state.shifts, state.attendance, state.inclBreaks, resolveShiftRate, resolveShiftPayType]);

  const { empPayableById, empPayableHoursById, empUnratedHoursById } = useMemo(() => {
    const m: Record<string, number> = {};
    const hm: Record<string, number> = {};
    const um: Record<string, number> = {};
    for (const empId of Object.keys(state.shifts)) {
      const byD = state.shifts[empId];
      let t = 0;
      let h = 0;
      let u = 0;
      for (const dk of Object.keys(byD || {})) {
        (byD[dk] || []).forEach((sh, idx) => {
          const hrs = payableHoursForAttendance(sh, state.attendance[attKey(empId, dk, idx)], state.inclBreaks);
          if (hrs <= 0) return;
          const rate = resolveShiftRate(sh, empId);
          h += hrs;
          // Payable hours with no pay rate on the shift, staff profile or site pay £0.
          if (rate <= 0) u += hrs;
          t += shiftPayAmount(hrs, rate, resolveShiftPayType(sh, empId));
        });
      }
      m[empId] = t;
      hm[empId] = h;
      um[empId] = u;
    }
    return { empPayableById: m, empPayableHoursById: hm, empUnratedHoursById: um };
  }, [state.shifts, state.attendance, state.inclBreaks, resolveShiftRate, resolveShiftPayType]);

  const empTotalPayable = useCallback((empId: string) => empPayableById[empId] || 0, [empPayableById]);
  const empPayableHours = useCallback((empId: string) => empPayableHoursById[empId] || 0, [empPayableHoursById]);
  const empUnratedPayableHours = useCallback((empId: string) => empUnratedHoursById[empId] || 0, [empUnratedHoursById]);

  /** What the client is billed per staff member: site billing rate, else the pay rate, as invoices do. */
  const empChargeableById = useMemo(() => {
    const m: Record<string, number> = {};
    for (const empId of Object.keys(state.shifts)) {
      const byD = state.shifts[empId];
      let t = 0;
      for (const dk of Object.keys(byD || {})) {
        (byD[dk] || []).forEach((sh, idx) => {
          const hrs = chargeableHoursForRota(sh, state.attendance[attKey(empId, dk, idx)]);
          if (hrs <= 0) return;
          t += hrs * explainChargeRate(sh, empId).rate;
        });
      }
      m[empId] = t;
    }
    return m;
  }, [state.shifts, state.attendance, explainChargeRate]);

  const empTotalChargeable = useCallback((empId: string) => empChargeableById[empId] || 0, [empChargeableById]);
  const totalRotaChargeable = useMemo(
    () => Object.values(empChargeableById).reduce((sum, v) => sum + v, 0),
    [empChargeableById]
  );

  const value = useMemo(
    () => ({
      state,
      rotaPlanId,
      pool,
      poolLoading,
      initRota,
      loadRotaPlan,
      setRotaPlanId,
      saveRotaPlan,
      resetRota,
      setRotaView,
      setRotaName,
      updateRotaDetails,
      setBudget,
      addDaysDelta,
      setDayCount,
      addEmployeesById,
      refreshPool,
      addEmployeeRecords,
      addOpenShiftsRow,
      removeEmployee,
      removeEmployees,
      reorderEmployees,
      setEmployeeRotaPending,
      addShift,
      updateShift,
      applyShiftChange,
      deleteShift,
      copyShiftToDates,
      copyShiftToEmployee,
      copyShiftToTargets,
      copyAllShiftsBetweenEmployees,
      moveShiftToEmployee,
      moveAllShiftsToEmployee,
      moveShiftToDay,
      clearEmployeeShifts,
      setAttendance,
      clearAttendance,
      beginUndoAction,
      undoLastAction,
      canUndo: undoDepth > 0,
      setCtxShift,
      setCtxEmp,
      setCopyShift,
      setEmpModalSelected,
      setOrderDragIdx,
      setSelectedColor,
      setInclBreaks,
      publishRota,
      addBookingsToRota,
      unpublishGuard,
      unpublishRota,
      publishedGuardIds,
      setPublishedGuardIds,
      isEmployeePublished,
      totalRotaHours,
      showHoursWithoutBreak,
      setShowHoursWithoutBreak,
      empTotalHours,
      dayTotalHours,
      totalRotaPayable,
      empTotalPayable,
      empPayableHours,
      empUnratedPayableHours,
      totalRotaChargeable,
      empTotalChargeable,
      resolveShiftRate,
      explainShiftRate,
      explainChargeRate,
      hoursInclBreaks,
      resolveShiftPayType,
    }),
    [
      state,
      rotaPlanId,
      pool,
      poolLoading,
      initRota,
      loadRotaPlan,
      saveRotaPlan,
      resetRota,
      setRotaView,
      setRotaName,
      updateRotaDetails,
      setBudget,
      addDaysDelta,
      setDayCount,
      addEmployeesById,
      refreshPool,
      addEmployeeRecords,
      addOpenShiftsRow,
      removeEmployee,
      removeEmployees,
      reorderEmployees,
      setEmployeeRotaPending,
      addShift,
      updateShift,
      applyShiftChange,
      deleteShift,
      copyShiftToDates,
      copyShiftToEmployee,
      copyShiftToTargets,
      copyAllShiftsBetweenEmployees,
      moveShiftToEmployee,
      moveAllShiftsToEmployee,
      moveShiftToDay,
      clearEmployeeShifts,
      setAttendance,
      clearAttendance,
      beginUndoAction,
      undoLastAction,
      undoDepth,
      setCtxShift,
      setCtxEmp,
      setCopyShift,
      setEmpModalSelected,
      setOrderDragIdx,
      setSelectedColor,
      setInclBreaks,
      publishRota,
      addBookingsToRota,
      unpublishGuard,
      unpublishRota,
      publishedGuardIds,
      setPublishedGuardIds,
      isEmployeePublished,
      totalRotaHours,
      showHoursWithoutBreak,
      setShowHoursWithoutBreak,
      empTotalHours,
      dayTotalHours,
      totalRotaPayable,
      empTotalPayable,
      empPayableHours,
      empUnratedPayableHours,
      totalRotaChargeable,
      empTotalChargeable,
      resolveShiftRate,
      explainShiftRate,
      explainChargeRate,
      hoursInclBreaks,
      resolveShiftPayType,
    ]
  );

  return <RotaCtx.Provider value={value}>{children}</RotaCtx.Provider>;
}

export function useRotaShifts() {
  const x = useContext(RotaCtx);
  if (!x) throw new Error('useRotaShifts requires provider');
  return x;
}
