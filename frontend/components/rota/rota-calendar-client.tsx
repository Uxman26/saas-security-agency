'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal, flushSync } from 'react-dom';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TimeHmField, DurationHmField } from '@/components/ui/time-hm-field';
import { useRotaShifts } from '@/contexts/rota-shifts-context';
import { attKey, addMinutesToTime, attendanceStatusLine, attStatusLabel, buildDayRange, buildSiteIndex, buildShiftConflictMap, calcHours, clientChargeableHours, countedHoursForAttendance, dateKey, elapsedFromStart, fmtRotaDayParts, fmtShortDate, formatHoursDecimal, formatMoney, initials, isAttendanceMarked, latestShiftAdjustment, minutesBetweenTimes, normalizeAttStatus, orderDaysTodayFirst, parseDateKey, payableHoursForAttendance, payTypeRateSuffix, shiftConflictKey, shiftSiteLine, shiftsInTimeOrder, timeMins } from '@/lib/rota-shifts-utils';
import { downloadPlannerRotaCsv, downloadPlannerRotaPdf } from '@/lib/rota-planner-export';
import { renderShiftPreviewPng } from '@/lib/shift-preview-image';
import { downloadBlob } from '@/lib/download-blob';
import type { AttStatus, AttendanceRec, EmployeeRec, RotaViewMode, ShiftAdjustment, ShiftRec, ShiftType } from '@/lib/rota-shifts-types';
import { CANCEL_REASON_OPTS, OPEN_EMP_ID, SHIFT_COLOR_OPTS, SHIFT_TYPE_OPTS, SHIFT_URGENT_COLOR, classifyShiftType, hasAgreedHours, isCancelledStatus, normalizeCancelReason, normalizeShiftType, shiftSiteBarColor } from '@/lib/rota-shifts-types';
import type { OvertimeRequest, RotaPlanListItem } from '@/lib/types';
import { OvertimeReviewDialog } from '@/components/overtime/overtime-parts';
import { AddBookingsDialog } from '@/components/rota/add-bookings-dialog';
import { isWaitingForRota, useRefreshUpcomingBookings, useUpcomingBookings } from '@/hooks/use-upcoming-bookings';
import { ShiftDialog } from '@/components/rota/shift-dialog';
import { DeleteShiftsDialog } from '@/components/rota/delete-shifts-dialog';
import { ShiftPreviewDialog, buildShiftImageData } from '@/components/rota/shift-preview-dialog';
import { RatePreviewDialog } from '@/components/rota/rate-preview-dialog';
import { HoursBreakdownDialog, type BreakdownFocus } from '@/components/rota/hours-breakdown-dialog';
import { ShiftRotaSections, ShiftTypeBadge } from '@/components/rota/shift-rota-sections';
import { GuardFormWizard } from '@/app/guards/guard-form-wizard';
import { announceStaffDraft, clearStaffDraft, hasDraftContent } from '@/lib/staff-draft';
import { useCreateGuard } from '@/hooks/use-guards';
import { useDirectoryContractorsList } from '@/hooks/use-directory-contractors';
import { useMainContractors } from '@/hooks/use-main-contractors';
import { useSubContractors } from '@/hooks/use-sub-contractors';
import { useGuards } from '@/hooks/use-guards';
import { useSites } from '@/hooks/use-sites';
import { contractorMatcher } from '@/lib/contractor-match';
import { guardFormDefaults, formToGuardPayload } from '@/lib/guard-form-map';
import { guardCreateSchema, type GuardFormData } from '@/lib/validation';
import { useAuth } from '@/contexts/auth-context';
import { canModule, isPortalRole } from '@/lib/permissions';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpDown,
  Ban,
  CalendarDays,
  Copy,
  FileText,
  Flag,
  FlagTriangleRight,
  LogIn,
  LogOut,
  SquarePlus,
  CalendarPlus,
  CalendarClock,
  ClipboardList,
  ListChecks,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  GripVertical,
  MoreHorizontal,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Undo2,
  UserPlus,
  Sparkles,
  SlidersHorizontal,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { addDays } from 'date-fns';
import { guardsToEmployees } from '@/lib/rota-guards-pool';
import { RotaDetailsDialog } from '@/components/rota/rota-details-dialog';
import { MoveAllShiftsDialog } from '@/components/rota/move-all-shifts-dialog';
import { RotaAiAssistant, type RotaAiApplyRow, type RotaAiOptions } from '@/components/rota/rota-ai-assistant';

/* Rough rendered heights, used only to decide whether a menu opens down or up.
   Keep these close to reality: overestimating makes menus flip away from the
   cursor when there was actually room below. */
const SHIFT_MENU_H = 520;
const EMP_MENU_H = 390;
/* Desktop grid column widths. The same numbers are mirrored as CSS custom properties
   on `.rota-grid-table` in globals.css, which narrows them below `sm` so a phone can
   reach every column in fewer swipes. These constants stay the desktop values and are
   only used for scroll maths, which is a no-op on mobile where nothing is frozen. */
const ROTA_PAY_COL_W = 62;
const ROTA_CHARGE_COL_W = 68;
const ROTA_HOURS_COL_W = 66;
const ROTA_PUBLISH_COL_W = 96;
const ROTA_EMP_COL_W = 184;
const ROTA_DAY_COL_W = 158;
/** Column widths as CSS vars so the media query in globals.css can override them. */
const COL_VAR = {
  emp: 'var(--rota-emp-w)',
  day: 'var(--rota-day-w)',
  hours: 'var(--rota-hours-w)',
  pay: 'var(--rota-pay-w)',
  charge: 'var(--rota-charge-w)',
  publish: 'var(--rota-publish-w)',
} as const;
/** Timeline: px per hour — wide enough that the day is horizontally scrollable */
const TIMELINE_PX_PER_HOUR = 72;
const TIMELINE_WIDTH_PX = TIMELINE_PX_PER_HOUR * 24;

/** Alternating soft tints so consecutive date sections are visually distinct */
const TIMELINE_DAY_TONES = [
  {
    shell: 'border-sky-200/70 bg-sky-50/70 dark:border-sky-800/50 dark:bg-sky-950/35',
    header: 'border-sky-200/70 bg-sky-100/80 dark:border-sky-800/50 dark:bg-sky-900/50',
    accent: '#0ea5e9',
  },
  {
    shell: 'border-violet-200/70 bg-violet-50/70 dark:border-violet-800/50 dark:bg-violet-950/35',
    header: 'border-violet-200/70 bg-violet-100/80 dark:border-violet-800/50 dark:bg-violet-900/50',
    accent: '#8b5cf6',
  },
  {
    shell: 'border-emerald-200/70 bg-emerald-50/70 dark:border-emerald-800/50 dark:bg-emerald-950/35',
    header: 'border-emerald-200/70 bg-emerald-100/80 dark:border-emerald-800/50 dark:bg-emerald-900/50',
    accent: '#10b981',
  },
  {
    shell: 'border-amber-200/70 bg-amber-50/70 dark:border-amber-800/50 dark:bg-amber-950/35',
    header: 'border-amber-200/70 bg-amber-100/80 dark:border-amber-800/50 dark:bg-amber-900/50',
    accent: '#f59e0b',
  },
  {
    shell: 'border-rose-200/70 bg-rose-50/70 dark:border-rose-800/50 dark:bg-rose-950/35',
    header: 'border-rose-200/70 bg-rose-100/80 dark:border-rose-800/50 dark:bg-rose-900/50',
    accent: '#f43f5e',
  },
  {
    shell: 'border-cyan-200/70 bg-cyan-50/70 dark:border-cyan-800/50 dark:bg-cyan-950/35',
    header: 'border-cyan-200/70 bg-cyan-100/80 dark:border-cyan-800/50 dark:bg-cyan-900/50',
    accent: '#06b6d4',
  },
  {
    shell: 'border-orange-200/70 bg-orange-50/70 dark:border-orange-800/50 dark:bg-orange-950/35',
    header: 'border-orange-200/70 bg-orange-100/80 dark:border-orange-800/50 dark:bg-orange-900/50',
    accent: '#f97316',
  },
] as const;

/** Solid fills so scrolled shift tiles cannot bleed through sticky columns. */
const ROTA_STICKY_EMP_BG = {
  backgroundColor: 'var(--rota-emp-bg)',
  backgroundClip: 'padding-box',
  isolation: 'isolate',
} as const;
const ROTA_STICKY_HOURS_BG = {
  backgroundColor: 'var(--rota-hours-bg)',
  backgroundClip: 'padding-box',
  isolation: 'isolate',
} as const;
const ROTA_STICKY_PAY_BG = {
  backgroundColor: 'var(--rota-pay-bg)',
  backgroundClip: 'padding-box',
  isolation: 'isolate',
} as const;
const ROTA_STICKY_PUBLISH_BG = {
  backgroundColor: 'var(--rota-publish-bg)',
  backgroundClip: 'padding-box',
  isolation: 'isolate',
} as const;

/** Toolbar filters shrink together so they stay on one line. */
const filterCls =
  'h-8 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-1.5 text-xs max-sm:h-9 max-sm:w-full sm:max-w-[190px]';
/** Marks a filter dropdown that is narrowing the grid, so a leftover filter is easy to spot. */
const FILTER_ACTIVE_CLS = 'border-primary bg-primary/10 font-semibold text-primary';

// "Others" appears once in the Status list. What happened, and whether it was paid, are
// asked underneath: the paid and unpaid ones behave differently in payroll, so the planner
// stores them as separate statuses (cancelled / cancelled_paid).
const ATT_STATUS_OPTIONS: { value: AttStatus; label: string }[] = [
  { value: 'on_time', label: 'On time' },
  { value: 'late', label: 'Late' },
  { value: 'absent', label: 'Absent' },
  { value: 'no_show', label: 'No show' },
  { value: 'cancelled', label: 'Others' },
  // Booked at short notice and already on site (counts as present): staff and client hours
  // are entered separately, and the arrival time is the book-on.
  { value: 'last_min_cover', label: 'Last-Minute Booking' },
];

const ATT_PAYMENT_OPTIONS: { value: AttStatus; label: string }[] = [
  { value: 'cancelled', label: 'Not Paid' },
  { value: 'cancelled_paid', label: 'Paid' },
];

/** What the Status select shows: paid and unpaid cancellations sit under the one "Others" entry. */
function attStatusChoice(status: AttStatus | string): AttStatus {
  return isCancelledStatus(status) ? 'cancelled' : (status as AttStatus);
}

function EmployeeAvatar({ emp, className }: { emp: EmployeeRec; className?: string }) {
  // Initials only on the rota — staff photos belong on the staff profile / add form.
  return (
    <span
      className={cn('rounded-full shrink-0 flex items-center justify-center text-white font-semibold', className)}
      style={{ backgroundColor: emp.avatarColor }}
    >
      {initials(emp.name)}
    </span>
  );
}

/** Per-staff publish state + actions. Independent of the whole-rota toolbar buttons. */
function EmployeePublishCell({
  missing,
  onMoveShifts,
  published,
  busy,
  disabled,
  name,
  canPublish,
  canUnpublish,
  onPublish,
  onUnpublish,
}: {
  /** Deleted from Staff: nothing here can be published until the shifts move to someone else. */
  missing?: boolean;
  onMoveShifts?: () => void;
  published: boolean;
  busy: boolean;
  disabled: boolean;
  name: string;
  /** Publishing and unpublishing one guard are separate grants, so gate them apart.
   *  With neither, the cell degrades to the status badge alone. */
  canPublish?: boolean;
  canUnpublish?: boolean;
  onPublish: () => void;
  onUnpublish: () => void;
}) {
  const pill = cn(
    'flex w-full items-center justify-center gap-1 rounded-md px-1 py-1.5 text-[10px] font-semibold leading-none whitespace-nowrap',
    busy
      ? 'bg-muted text-muted-foreground'
      : published
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
        : 'bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200'
  );
  const label = (
    <>
      {busy ? (
        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
      ) : published ? (
        <Check className="size-3 shrink-0" aria-hidden />
      ) : (
        <Clock className="size-3 shrink-0" aria-hidden />
      )}
      {busy ? 'Saving…' : published ? 'Published' : 'Draft'}
    </>
  );
  if (missing) {
    return (
      <button
        type="button"
        disabled={!onMoveShifts || disabled}
        onClick={onMoveShifts}
        className="flex w-full flex-col items-center gap-1 rounded-md bg-rose-100 px-1 py-1.5 text-[10px] leading-none font-semibold text-rose-800 hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:bg-rose-950 dark:text-rose-200"
        title={`${name} has been deleted from Staff, so these shifts cannot be published. Move them to someone else.`}
      >
        <span className="flex items-center gap-1 whitespace-nowrap">
          <AlertTriangle className="size-3 shrink-0" aria-hidden />
          Not in Staff
        </span>
        {onMoveShifts ? <span className="underline">Move shifts</span> : null}
      </button>
    );
  }
  // Only offer what this user may do from the current state; otherwise it is just a badge.
  if (published ? !canUnpublish : !canPublish) return <span className={pill}>{label}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            pill,
            'transition-[filter] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 dark:hover:brightness-125'
          )}
          aria-label={`${name}: ${published ? 'published' : 'draft'}. Change status`}
          title={published ? `Unpublish ${name} only` : `Publish ${name} only`}
        >
          {label}
          <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {published ? (
          <DropdownMenuItem onSelect={onUnpublish}>
            <Undo2 /> Unpublish
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={onPublish}>
            <Check /> Publish
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** sm:max-w-md, plus size estimates for the first paint before the panel is measured. */
const DAYS_PANEL_EST_W = 448;
const DAYS_PANEL_EST_H = 400;

type AnchorBox = { bottom: number; left: number };

/** Drop the days panel just under the button that opened it, kept inside the viewport. */
function placeDaysPanel(anchor: AnchorBox, panelW: number, panelH: number) {
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - margin - panelW);
  const maxTop = Math.max(margin, window.innerHeight - margin - panelH);
  return {
    left: Math.min(Math.max(margin, anchor.left), maxLeft),
    top: Math.min(Math.max(margin, anchor.bottom + 8), maxTop),
  };
}

/**
 * A zero-size rect at the mouse position, so menus open next to the cursor.
 * Keyboard-activated clicks report clientX/Y of 0 — fall back to the element.
 */
function pointerRect(e: { clientX: number; clientY: number }, fallback: Element): DOMRect {
  if (!e.clientX && !e.clientY) return fallback.getBoundingClientRect();
  return new DOMRect(e.clientX, e.clientY, 0, 0);
}

/**
 * Places a menu next to `rect` (a zero-size rect at the cursor for click-opened
 * menus). It opens down-and-right of the anchor like a native context menu, and
 * only flips when that side genuinely lacks room — flipping eagerly used to throw
 * the menu hundreds of pixels away from where the user clicked.
 */
function placeMenu(rect: DOMRect, w: number, menuH: number, _preferUp?: boolean) {
  const GAP = 4;
  const M = 8; // viewport margin
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const width = Math.min(Math.max(w, 160), vw - M * 2);
  // Right of the anchor; flip left only if it would overflow, then clamp.
  let x = rect.right + GAP;
  if (x + width > vw - M) x = rect.left - width - GAP;
  x = Math.min(Math.max(M, x), Math.max(M, vw - width - M));

  // Height is an estimate, so cap it to whichever side we open into and let the
  // menu scroll internally rather than run off-screen. maxH must always describe
  // the space actually available from the chosen y, or the menu overflows.
  const below = vh - M - (rect.bottom + GAP);
  const above = rect.top - GAP - M;
  const wanted = Math.min(menuH, vh - M * 2);

  let y: number;
  let maxH: number;
  if (wanted <= below || below >= above) {
    // Open downward from the anchor — the common case, and it stays at the cursor.
    y = rect.bottom + GAP;
    maxH = Math.max(160, below);
  } else {
    // Not enough room below and more room above: bottom-align just above the anchor.
    const h = Math.min(wanted, Math.max(160, above));
    y = Math.max(M, rect.top - GAP - h);
    maxH = rect.top - GAP - y;
  }
  return { x, y, w: width, maxH };
}

export function RotaCalendarClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const planIdParam = searchParams.get('id');
  const { user } = useAuth();
  /** One unfinished Add staff draft per signed-in user on this browser (shared with Staff). */
  const staffDraftKey = `user-${user?.id ?? 'anon'}`;
  const portal = isPortalRole(user);
  /**
   * Portal logins reach this screen read-only: the API serves them a copy of the rota
   * rebuilt from their own sites' assignments and refuses every write. Hiding the
   * editing controls keeps the screen honest rather than offering buttons that 403.
   * Staff may hold rota.edit for mobile OT/early-finish without unlocking the planner.
   */
  const canEditRota = !portal && canModule(user, 'rota', 'edit');
  const canCreateShift = !portal && canModule(user, 'rota', 'create');
  const canDeleteShift = !portal && canModule(user, 'rota', 'delete');

  /** Staff overtime requests waiting on a decision: this rota's, and everyone's count. */
  const [otReqPending, setOtReqPending] = useState<OvertimeRequest[]>([]);
  const [otReqCount, setOtReqCount] = useState(0);
  const [otReqOpen, setOtReqOpen] = useState<OvertimeRequest | null>(null);
  const loadOtRequests = useCallback(async () => {
    const id = parseInt(planIdParam || '', 10);
    if (!canEditRota || !id) return;
    try {
      const [list, counts] = await Promise.all([
        api.overtimeRequests.list({ rota_plan_id: id, status: 'pending' }),
        api.overtimeRequests.counts(),
      ]);
      setOtReqPending(list);
      setOtReqCount(counts.pending);
    } catch {
      // The rota works without them; the Overtime Requests page shows any error.
    }
  }, [planIdParam, canEditRota]);
  useEffect(() => {
    void loadOtRequests();
  }, [loadOtRequests]);
  const otReqByShift = useMemo(() => {
    const m = new Map<string, OvertimeRequest>();
    for (const r of otReqPending) m.set(`${r.guard_id}:${r.shift_date}:${r.shift_start}`, r);
    return m;
  }, [otReqPending]);
  const canPublishRota = !portal && canModule(user, 'rota', 'publish');
  const canAddBookings = canEditRota && canModule(user, 'upcoming_bookings', 'view');
  const canUnpublishRota = !portal && canModule(user, 'rota', 'unpublish');
  const canUnpublishGuard = !portal && canModule(user, 'rota', 'unpublish_guard');
  const canExportRota = canModule(user, 'rota', 'export');
  const canLogOvertime = !portal && canEditRota && canModule(user, 'rota', 'log_overtime');
  const canLogEarlyFinish = !portal && canEditRota && canModule(user, 'rota', 'log_early_finish');
  const canCreateStaff = !portal && canModule(user, 'guards', 'create');
  const canViewStaff = canModule(user, 'guards', 'view');
  const [showAi, setShowAi] = useState(false);
  const [aiOpened, setAiOpened] = useState(false);
  const createdStaffRef = useRef(new Map<string, EmployeeRec>());
  const queryClient = useQueryClient();
  /** Payable money is a separate permission — the column collapses entirely without it. */
  const showPayable = canModule(user, 'rota_payable', 'view');
  const payColW = showPayable ? ROTA_PAY_COL_W + ROTA_CHARGE_COL_W : 0;
  const stickyRightW = ROTA_HOURS_COL_W + payColW + ROTA_PUBLISH_COL_W;
  const createGuard = useCreateGuard();
  const { data: dirRows = [] } = useDirectoryContractorsList({ is_active: true });
  const mains = useMemo(
    () => dirRows.filter((c) => c.type === 'main').map((c) => ({ id: c.id, name: c.name })),
    [dirRows]
  );
  const subs = useMemo(
    () => dirRows.filter((c) => c.type === 'sub').map((c) => ({ id: c.id, name: c.name })),
    [dirRows]
  );
  // Contractor links live on the staff and site records, not in the planner JSON, so the
  // contractor filters below read them from here. Legacy rows carry the pre-directory
  // integer ids; a company without the sub-contractors feature simply gets none.
  const { data: legacyMains = [] } = useMainContractors();
  const { data: legacySubs = [] } = useSubContractors();
  const { data: allGuards = [] } = useGuards();
  const { data: allSites = [] } = useSites();
  const guardById = useMemo(() => new Map(allGuards.map((g) => [String(g.id), g])), [allGuards]);
  const siteByName = useMemo(
    () => new Map(allSites.map((s) => [(s.name || '').trim().toLowerCase(), s])),
    [allSites]
  );
  // Keyed the way the Shift preview looks sites up, for the per-employee rota PDF.
  const shiftPreviewSites = useMemo(() => buildSiteIndex(allSites), [allSites]);
  const addStaffForm = useForm<GuardFormData>({
    resolver: zodResolver(guardCreateSchema) as Resolver<GuardFormData>,
    defaultValues: guardFormDefaults,
  });
  const [planLoading, setPlanLoading] = useState(!!planIdParam);
  const {
    state,
    pool,
    poolLoading,
    rotaPlanId,
    addShift,
    loadRotaPlan,
    setRotaView,
    updateRotaDetails,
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
    resolveShiftPayType,
    deleteShift,
    updateShift,
    applyShiftChange,
    copyShiftToTargets,
    addEmployeesById,
    moveAllShiftsToEmployee,
    addEmployeeRecords,
    addOpenShiftsRow,
    refreshPool,
    removeEmployee,
    removeEmployees,
    reorderEmployees,
    setEmployeeRotaPending,
    copyAllShiftsBetweenEmployees,
    moveShiftToEmployee,
    moveShiftToDay,
    clearEmployeeShifts,
    setDayCount,
    setAttendance,
    clearAttendance,
    beginUndoAction,
    undoLastAction,
    canUndo,
    publishRota,
    unpublishGuard,
    unpublishRota,
    publishedGuardIds,
    isEmployeePublished,
    setPublishedGuardIds,
    saveRotaPlan,
    addBookingsToRota,
  } = useRotaShifts();

  /** Save this rota first: approving writes the shift's new end into it on the server. */
  const openOtRequest = async (r: OvertimeRequest) => {
    try {
      await saveRotaPlan();
    } catch {
      toast.error('Could not save this rota. Try again before reviewing the overtime.');
      return;
    }
    setOtReqOpen(r);
  };
  const onOtRequestDone = async (r: OvertimeRequest) => {
    setOtReqOpen(null);
    if (r.status === 'approved' && r.rota_plan_id) {
      try {
        loadRotaPlan(await api.rotaPlans.get(r.rota_plan_id));
      } catch {
        toast.warning('Overtime approved. Reload the rota to see the new end time.');
      }
    }
    void loadOtRequests();
  };

  const [publishing, setPublishing] = useState(false);
  const [publishingEmpId, setPublishingEmpId] = useState<string | null>(null);
  const [unpublishing, setUnpublishing] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** The app bar's title area (see app-shell); the rota name sits there on wide screens. */
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setHeaderSlot(document.getElementById('app-header-slot')), []);
  const [exporting, setExporting] = useState(false);
  const bootstrappedRef = useRef(false);
  const loadRotaPlanRef = useRef(loadRotaPlan);
  loadRotaPlanRef.current = loadRotaPlan;
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const routerRef = useRef(router);
  routerRef.current = router;
  const planLoadSeqRef = useRef(0);
  const [siblingPlans, setSiblingPlans] = useState<RotaPlanListItem[]>([]);
  const [switchingPlan, setSwitchingPlan] = useState<'prev' | 'next' | null>(null);
  const [previewEmpId, setPreviewEmpId] = useState<string | null>(null);
  const [missingStaffIds, setMissingStaffIds] = useState<Set<string>>(new Set());
  const [moveAllFrom, setMoveAllFrom] = useState<string | null>(null);
  const [ratePreviewEmpId, setRatePreviewEmpId] = useState<string | null>(null);
  const [breakdown, setBreakdown] = useState<{ empId: string; focus: BreakdownFocus | null } | null>(null);
  const previewEmployee = useMemo(() => {
    if (!previewEmpId) return null;
    const emp = state.employees.find((e) => e.id === previewEmpId);
    if (!emp) return null;
    const fromPool = pool.find((p) => p.id === previewEmpId);
    return fromPool ? { ...emp, phone: emp.phone || fromPool.phone } : emp;
  }, [previewEmpId, state.employees, pool]);
  const ratePreviewEmployee = useMemo(() => {
    if (!ratePreviewEmpId) return null;
    const emp = state.employees.find((e) => e.id === ratePreviewEmpId);
    if (!emp) return null;
    const fromPool = pool.find((p) => p.id === ratePreviewEmpId);
    return fromPool
      ? { ...emp, phone: emp.phone || fromPool.phone, hourlyRate: emp.hourlyRate ?? fromPool.hourlyRate }
      : emp;
  }, [ratePreviewEmpId, state.employees, pool]);

  useEffect(() => {
    if (!planIdParam) {
      setPlanLoading(false);
      return;
    }
    const id = parseInt(planIdParam, 10);
    if (!id) {
      setPlanLoading(false);
      return;
    }
    let cancelled = false;
    const seq = ++planLoadSeqRef.current;
    const params = searchParamsRef.current;
    setPlanLoading(true);
    void api.rotaPlans
      .get(id)
      .then((plan) => {
        if (cancelled || seq !== planLoadSeqRef.current) return;
        setPublishedGuardIds(plan.published_guard_ids || []);
        setMissingStaffIds(new Set((plan.missing_staff_ids || []).map(String)));
        const bootstrap = params.get('bootstrap') === '1';
        if (bootstrap && !bootstrappedRef.current) {
          bootstrappedRef.current = true;
          const staffParam = params.get('staffIds');
          const staffIds = staffParam ? staffParam.split(',').filter(Boolean) : undefined;
          const rawView = plan.view_mode === 'dnd' ? 'table' : plan.view_mode;
          loadRotaPlanRef.current(plan, {
            name: plan.name,
            view: (rawView as RotaViewMode) || 'table',
            startDate: plan.start_date,
            dayCount: plan.day_count,
            budget: plan.budget,
            copySeed: params.get('copy') === '1',
            includeAllStaff: params.get('allStaff') === '1',
            staffIds,
          });
          routerRef.current.replace(`/rota/calendar?id=${id}`, { scroll: false });
        } else if (!bootstrap) {
          loadRotaPlanRef.current(plan);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled && seq === planLoadSeqRef.current) setPlanLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [planIdParam, setPublishedGuardIds]);

  // "Edit name & dates" on the rota list opens the rota with this window already up.
  const editParam = searchParams.get('edit') === '1';
  useEffect(() => {
    if (!editParam || planLoading || !planIdParam || rotaPlanId !== parseInt(planIdParam, 10)) return;
    setDetailsOpen(true);
    routerRef.current.replace(`/rota/calendar?id=${planIdParam}`, { scroll: false });
  }, [editParam, planLoading, planIdParam, rotaPlanId]);

  useEffect(() => {
    let cancelled = false;
    void api.rotaPlans
      .list({ compact: true })
      .then((plans) => {
        if (!cancelled) setSiblingPlans(plans);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Neighbours in date order, which is how rotas are read — "previous" is the
   * earlier period, not the previously created record.
   */
  const { prevPlan, nextPlan } = useMemo(() => {
    const currentId = parseInt(planIdParam || '', 10);
    if (!currentId || siblingPlans.length < 2) return { prevPlan: null, nextPlan: null };
    const ordered = [...siblingPlans].sort(
      (a, b) => a.start_date.localeCompare(b.start_date) || a.id - b.id
    );
    const idx = ordered.findIndex((p) => p.id === currentId);
    if (idx === -1) return { prevPlan: null, nextPlan: null };
    return {
      prevPlan: idx > 0 ? ordered[idx - 1] : null,
      nextPlan: idx < ordered.length - 1 ? ordered[idx + 1] : null,
    };
  }, [planIdParam, siblingPlans]);

  const planRangeLabel = (plan: RotaPlanListItem) =>
    `${plan.name} · ${fmtShortDate(plan.start_date)} – ${fmtShortDate(plan.end_date)}`;

  /** Flushes the debounced autosave first so switching rotas cannot drop recent edits. */
  const goToPlan = async (plan: RotaPlanListItem | null, dir: 'prev' | 'next') => {
    if (!plan || switchingPlan) return;
    setSwitchingPlan(dir);
    try {
      await saveRotaPlan();
    } catch {
      toast.error('Could not save this rota — staying here so your changes are not lost');
      setSwitchingPlan(null);
      return;
    }
    router.push(`/rota/calendar?id=${plan.id}`);
    setSwitchingPlan(null);
  };

  /**
   * Upcoming bookings not wholly on a rota yet, from this rota's first day to a month ahead
   * (or its last day, if the rota is longer). Adding one after the last day extends the rota.
   */
  const [bookingsOpen, setBookingsOpen] = useState(false);
  const bookingsUntil = useMemo(() => {
    if (!state.days.length) return '';
    const last = state.days[state.days.length - 1];
    const [y, m, d] = state.days[0].split('-').map(Number);
    const ahead = new Date(Date.UTC(y, m - 1, d + 30)).toISOString().slice(0, 10);
    return ahead > last ? ahead : last;
  }, [state.days]);
  const { data: periodBookings = [], isFetching: bookingsLoading, refetch: refetchBookings } = useUpcomingBookings(
    { start_date: state.days[0], end_date: bookingsUntil },
    canAddBookings && state.days.length > 0
  );
  const refreshBookings = useRefreshUpcomingBookings();
  const waitingBookings = useMemo(
    () => periodBookings.filter((b) => isWaitingForRota(b) && b.date >= state.days[0] && b.date <= bookingsUntil),
    [periodBookings, state.days, bookingsUntil]
  );
  // Deleting a booked shift (or undoing that) changes what is waiting, once it has saved.
  const bookedShiftCount = useMemo(
    () =>
      Object.values(state.shifts).reduce(
        (n, byDay) => n + Object.values(byDay || {}).reduce((m, l) => m + (l || []).filter((s) => s.bookingSlot).length, 0),
        0
      ),
    [state.shifts]
  );
  const seenBookedRef = useRef(bookedShiftCount);
  useEffect(() => {
    if (!canAddBookings || seenBookedRef.current === bookedShiftCount) return;
    seenBookedRef.current = bookedShiftCount;
    const t = setTimeout(() => void refetchBookings(), 3000);
    return () => clearTimeout(t);
  }, [bookedShiftCount, canAddBookings, refetchBookings]);

  const shiftCount = useMemo(() => {
    let n = 0;
    for (const empId of Object.keys(state.shifts)) {
      for (const dk of Object.keys(state.shifts[empId] || {})) {
        n += (state.shifts[empId][dk] || []).length;
      }
    }
    return n;
  }, [state.shifts]);

  const [empFilter, setEmpFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | AttStatus>('all');
  const [jobTitleFilter, setJobTitleFilter] = useState('all');
  const [siteFilter, setSiteFilter] = useState('all');
  const [contractorFilter, setContractorFilter] = useState('all');
  const [subContractorFilter, setSubContractorFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ShiftType>('all');
  const [shiftOpen, setShiftOpen] = useState(false);
  const [shiftPref, setShiftPref] = useState<{ dk: string; empId: string }>({ dk: '', empId: '' });
  const [shiftEdit, setShiftEdit] = useState<{ empId: string; dk: string; idx: number; shift: ShiftRec } | null>(null);
  const [descCtx, setDescCtx] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [copyCtx, setCopyCtx] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyTargets, setCopyTargets] = useState<Set<string>>(new Set());
  const [copyToEmployeeIds, setCopyToEmployeeIds] = useState<Set<string>>(() => new Set());
  const [copyEmpSearch, setCopyEmpSearch] = useState('');
  const [xferOpen, setXferOpen] = useState(false);
  const [xferFrom, setXferFrom] = useState<string | null>(null);
  const [xferSearch, setXferSearch] = useState('');
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveCtx, setMoveCtx] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [moveEmpSearch, setMoveEmpSearch] = useState('');
  const [moveTargetDate, setMoveTargetDate] = useState('');
  const [moveToEmployeeId, setMoveToEmployeeId] = useState<string | null>(null);
  const [viewShiftsOpen, setViewShiftsOpen] = useState(false);
  const [viewShiftsEmpId, setViewShiftsEmpId] = useState<string | null>(null);
  // Set when the shift dialog was opened from the employee's shift list, so closing it
  // drops the user back on that list to edit the next shift instead of the bare rota.
  const [shiftReturnEmpId, setShiftReturnEmpId] = useState<string | null>(null);
  const [deleteShiftsOpen, setDeleteShiftsOpen] = useState(false);
  const [deleteShiftsEmpId, setDeleteShiftsEmpId] = useState<string | null>(null);
  const [deleteShiftsDayKey, setDeleteShiftsDayKey] = useState<string | null>(null);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [orderDraft, setOrderDraft] = useState<string[]>([]);
  const [daysOpen, setDaysOpen] = useState(false);
  const [daysBaselineCount, setDaysBaselineCount] = useState(0);
  const [pendingDayCount, setPendingDayCount] = useState(0);
  const [daysEditEdge, setDaysEditEdge] = useState<'start' | 'end'>('end');
  /** Where the Add days button sat when clicked, so the panel opens against it. */
  const [daysAnchor, setDaysAnchor] = useState<AnchorBox | null>(null);
  const [daysPanelPos, setDaysPanelPos] = useState<{ top: number; left: number } | null>(null);
  const daysPanelRef = useRef<HTMLDivElement>(null);
  /** After Done adds days, scroll this column index into view once the table commits. */
  const scrollDayAfterApplyRef = useRef<number | null>(null);
  const timelineDayScrollRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const timelineScrolledFor = useRef<string | null>(null);
  const [nowMins, setNowMins] = useState(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });
  const [pickOpen, setPickOpen] = useState(false);
  const [pickSel, setPickSel] = useState<Set<string>>(new Set());
  const [pickSearch, setPickSearch] = useState('');
  const [addStaffOpen, setAddStaffOpen] = useState(false);
  const [addStaffPhoto, setAddStaffPhoto] = useState<File | null>(null);
  const [attOpen, setAttOpen] = useState(false);
  const [attRec, setAttRec] = useState<AttendanceRec | null>(null);
  const [attCtx, setAttCtx] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [otOpen, setOtOpen] = useState(false);
  const [otCtx, setOtCtx] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [otEnd, setOtEnd] = useState('');
  const [otReason, setOtReason] = useState('');
  const [efOpen, setEfOpen] = useState(false);
  const [efCtx, setEfCtx] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [efEnd, setEfEnd] = useState('');
  const [efReason, setEfReason] = useState('');
  const [efPayable, setEfPayable] = useState('');
  const [efChargeable, setEfChargeable] = useState('');
  const [adjSaving, setAdjSaving] = useState(false);
  const [attSaving, setAttSaving] = useState(false);
  /** Late / edit clock out dialog for one shift. */
  const [coCtx, setCoCtx] = useState<{ empId: string; dk: string; idx: number; mode: 'late' | 'edit' } | null>(null);
  const [coTime, setCoTime] = useState('');
  const [coSaving, setCoSaving] = useState(false);
  const [shiftMenu, setShiftMenu] = useState<{ empId: string; dk: string; idx: number } | null>(null);
  const [shiftMenuAnchor, setShiftMenuAnchor] = useState<{ x: number; y: number; w: number; maxH: number } | null>(null);
  const [empMenu, setEmpMenu] = useState<string | null>(null);
  const [empMenuAnchor, setEmpMenuAnchor] = useState<{ x: number; y: number; w: number; maxH: number } | null>(null);
  const [selectedEmpIds, setSelectedEmpIds] = useState<Set<string>>(() => new Set());
  const [employeeSelectMode, setEmployeeSelectMode] = useState(false);
  /** Phones only: the filter dropdowns fold away behind a toggle so the grid gets the screen. */
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const shiftMenuPortalRef = useRef<HTMLDivElement>(null);
  const empMenuPortalRef = useRef<HTMLDivElement>(null);

  const closeShiftMenu = () => {
    setShiftMenu(null);
    setShiftMenuAnchor(null);
  };

  const closeEmpMenu = () => {
    setEmpMenu(null);
    setEmpMenuAnchor(null);
  };

  useEffect(() => {
    const fn = (e: MouseEvent) => {
      const t = e.target as Node;
      if (shiftMenuPortalRef.current?.contains(t) || empMenuPortalRef.current?.contains(t)) return;
      if (menuRef.current?.contains(t)) return;
      closeShiftMenu();
      closeEmpMenu();
    };
    document.addEventListener('mousedown', fn);
    return () => document.removeEventListener('mousedown', fn);
  }, []);

  useEffect(() => {
    const fn = (e?: Event) => {
      // Scrolling inside an open menu must not dismiss it.
      const t = e?.target as Node | undefined;
      if (t && (shiftMenuPortalRef.current?.contains(t) || empMenuPortalRef.current?.contains(t))) return;
      closeShiftMenu();
      closeEmpMenu();
    };
    window.addEventListener('scroll', fn, true);
    window.addEventListener('resize', fn);
    return () => {
      window.removeEventListener('scroll', fn, true);
      window.removeEventListener('resize', fn);
    };
  }, []);

  useEffect(() => {
    if (!shiftMenu && !empMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeShiftMenu();
        closeEmpMenu();
        return;
      }
      // Delete/Backspace removes the selected shift. Ignored while typing so it
      // never eats a character out of an input, textarea or contenteditable.
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (!shiftMenu) return;
      const t = e.target as HTMLElement | null;
      if (t?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t?.tagName || '')) return;
      e.preventDefault();
      const { empId, dk, idx } = shiftMenu;
      closeShiftMenu();
      deleteShift(empId, dk, idx);
      toast.snack('1 shift deleted');
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [shiftMenu, empMenu, deleteShift]);

  /** Every planner filter in one value, so the same predicate can be re-run with one of them cleared. */
  type PlannerFilters = {
    status: 'all' | AttStatus;
    jobTitle: string;
    site: string;
    contractor: string;
    subContractor: string;
    type: 'all' | ShiftType;
    search: string;
  };
  const filters = useMemo<PlannerFilters>(
    () => ({
      status: statusFilter,
      jobTitle: jobTitleFilter,
      site: siteFilter,
      contractor: contractorFilter,
      subContractor: subContractorFilter,
      type: typeFilter,
      search: empFilter.trim().toLowerCase(),
    }),
    [statusFilter, jobTitleFilter, siteFilter, contractorFilter, subContractorFilter, typeFilter, empFilter]
  );

  /** Filters that narrow which *shifts* show, as opposed to which employees. */
  const hasShiftFilters = (f: PlannerFilters) =>
    f.status !== 'all' || f.site !== 'all' || f.type !== 'all' || f.contractor !== 'all' || f.subContractor !== 'all';
  const shiftFiltersActive = hasShiftFilters(filters);

  /** One matcher per selected contractor, built once rather than per shift. */
  const contractorMatcherFor = useMemo(() => {
    const cache = new Map<string, ReturnType<typeof contractorMatcher>>();
    return (selected: string, kind: 'main' | 'sub') => {
      const key = `${kind}:${selected}`;
      let m = cache.get(key);
      if (!m) {
        m = kind === 'main'
          ? contractorMatcher(selected, 'main', mains, legacyMains)
          : contractorMatcher(selected, 'sub', subs, legacySubs);
        cache.set(key, m);
      }
      return m;
    };
  }, [mains, subs, legacyMains, legacySubs]);

  /**
   * A contractor owns the staff member, the site, or both, so a shift counts as theirs
   * when *either* side is linked to them — the rule the backend applies to Payroll,
   * Invoices and the rota list. In practice: pick a contractor and you keep everything
   * their people did anywhere, plus everything anyone did on their sites.
   */
  const shiftPasses = useCallback(
    (f: PlannerFilters, empId: string, dk: string, idx: number, sh: ShiftRec) => {
      if (f.status !== 'all') {
        const a = state.attendance[attKey(empId, dk, idx)];
        if (!a || attStatusChoice(normalizeAttStatus(a.status) ?? '') !== f.status) return false;
      }
      if (f.site !== 'all' && (sh.site || '').trim().toLowerCase() !== f.site.toLowerCase()) return false;
      if (f.type !== 'all' && normalizeShiftType(sh.shiftType) !== f.type) return false;
      if (f.contractor !== 'all' || f.subContractor !== 'all') {
        const guard = guardById.get(empId);
        const site = siteByName.get((sh.site || '').trim().toLowerCase());
        for (const [selected, kind] of [[f.contractor, 'main'], [f.subContractor, 'sub']] as const) {
          if (selected === 'all') continue;
          const matches = contractorMatcherFor(selected, kind);
          if (!matches(guard) && !matches(site)) return false;
        }
      }
      return true;
    },
    [state.attendance, guardById, siteByName, contractorMatcherFor]
  );

  /** Job title and name search: the filters that look at the person, not their shifts. */
  const empPersonPasses = (f: PlannerFilters, e: { name: string; role: string }) => {
    if (f.jobTitle !== 'all' && (e.role || '').trim().toLowerCase() !== f.jobTitle.toLowerCase()) return false;
    if (f.search && !e.name.toLowerCase().includes(f.search) && !(e.role || '').toLowerCase().includes(f.search)) {
      return false;
    }
    return true;
  };

  /** Calls `visit` for every shift that survives `f`, on staff who survive it too. */
  const forEachPassingShift = useCallback(
    (
      f: PlannerFilters,
      visit: (e: (typeof state.employees)[number], dk: string, idx: number, sh: ShiftRec) => void
    ) => {
      for (const e of state.employees) {
        if (!empPersonPasses(f, e)) continue;
        for (const dk of state.days) {
          const list = state.shifts[e.id]?.[dk] || [];
          for (let idx = 0; idx < list.length; idx++) {
            if (shiftPasses(f, e.id, dk, idx, list[idx])) visit(e, dk, idx, list[idx]);
          }
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.employees, state.days, state.shifts, shiftPasses]
  );

  const shiftMatchesFilters = useCallback(
    (empId: string, dk: string, idx: number, sh: ShiftRec) => shiftPasses(filters, empId, dk, idx, sh),
    [filters, shiftPasses]
  );

  /** An employee stays on the grid while at least one of their shifts survives the filters. */
  const empMatchesShiftFilters = useCallback(
    (empId: string) => {
      if (!shiftFiltersActive) return true;
      for (const dk of state.days) {
        const list = state.shifts[empId]?.[dk] || [];
        for (let idx = 0; idx < list.length; idx++) {
          if (shiftMatchesFilters(empId, dk, idx, list[idx])) return true;
        }
      }
      return false;
    },
    [state.days, state.shifts, shiftFiltersActive, shiftMatchesFilters]
  );

  // Each dropdown offers only the values that still leave someone on the grid once the
  // *other* active filters are applied (faceted filtering). Without this, picking e.g. a
  // site and then a contractor who has nothing on that site silently empties the grid.
  // The value currently selected is always kept so the control can show it.
  const without = (key: keyof PlannerFilters): PlannerFilters => ({ ...filters, [key]: key === 'search' ? '' : 'all' });
  const keepSelected = (list: string[], selected: string) =>
    selected !== 'all' && !list.some((v) => v.toLowerCase() === selected.toLowerCase()) ? [...list, selected] : list;

  const jobTitleOptions = useMemo(() => {
    const f = without('jobTitle');
    const seen = new Map<string, string>();
    for (const e of state.employees) {
      const role = (e.role || '').trim();
      if (!role || seen.has(role.toLowerCase()) || !empPersonPasses(f, e)) continue;
      if (hasShiftFilters(f)) {
        let any = false;
        for (const dk of state.days) {
          const list = state.shifts[e.id]?.[dk] || [];
          if (list.some((sh, idx) => shiftPasses(f, e.id, dk, idx, sh))) { any = true; break; }
        }
        if (!any) continue;
      }
      seen.set(role.toLowerCase(), role);
    }
    return keepSelected([...seen.values()].sort((a, b) => a.localeCompare(b)), jobTitleFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, state.employees, state.days, state.shifts, shiftPasses]);

  const siteOptions = useMemo(() => {
    const seen = new Map<string, string>();
    forEachPassingShift(without('site'), (_e, _dk, _idx, sh) => {
      const site = (sh.site || '').trim();
      if (site && !seen.has(site.toLowerCase())) seen.set(site.toLowerCase(), site);
    });
    return keepSelected([...seen.values()].sort((a, b) => a.localeCompare(b)), siteFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, forEachPassingShift]);

  /** Contractors linked to the staff member or the site of at least one shift still in view. */
  const contractorOptionsFor = (kind: 'main' | 'sub') => {
    const key = kind === 'main' ? 'contractor' : 'subContractor';
    const selected = kind === 'main' ? contractorFilter : subContractorFilter;
    const directory = kind === 'main' ? mains : subs;
    const rowsInView: ({ contractor_id?: string | null; main_contractor_id?: number | null; sub_contractor_id?: number | null } | undefined)[] = [];
    forEachPassingShift(without(key), (e, _dk, _idx, sh) => {
      rowsInView.push(guardById.get(e.id));
      rowsInView.push(siteByName.get((sh.site || '').trim().toLowerCase()));
    });
    return directory.filter((c) => {
      if (c.id === selected) return true;
      const matches = contractorMatcherFor(c.id, kind);
      return rowsInView.some((r) => matches(r));
    });
  };
  const contractorOptions = useMemo(
    () => contractorOptionsFor('main'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters, forEachPassingShift, mains, guardById, siteByName, contractorMatcherFor]
  );
  const subContractorOptions = useMemo(
    () => contractorOptionsFor('sub'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters, forEachPassingShift, subs, guardById, siteByName, contractorMatcherFor]
  );

  const typeOptions = useMemo(() => {
    const present = new Set<string>();
    forEachPassingShift(without('type'), (_e, _dk, _idx, sh) => {
      const t = normalizeShiftType(sh.shiftType);
      if (t) present.add(t);
    });
    if (typeFilter !== 'all') present.add(typeFilter);
    return SHIFT_TYPE_OPTS.filter((o) => present.has(o.value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, forEachPassingShift]);

  const statusOptions = useMemo(() => {
    const present = new Set<string>();
    forEachPassingShift(without('status'), (e, dk, idx) => {
      const a = state.attendance[attKey(e.id, dk, idx)];
      const st = a ? normalizeAttStatus(a.status) : null;
      if (st) present.add(attStatusChoice(st));
    });
    if (statusFilter !== 'all') present.add(statusFilter);
    return ATT_STATUS_OPTIONS.filter((o) => present.has(o.value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, forEachPassingShift, state.attendance]);

  const poolById = useMemo(() => new Map(pool.map((p) => [p.id, p])), [pool]);

  const rows = useMemo(() => {
    const list = state.employees.filter((e) => empPersonPasses(filters, e) && empMatchesShiftFilters(e.id));
    return list.map((e) => {
      const fromPool = poolById.get(e.id);
      return fromPool?.photoUrl ? { ...e, photoUrl: fromPool.photoUrl } : e;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.employees, filters, empMatchesShiftFilters, poolById]);

  /** With a filter on, how many of the staff shown are booked on each day (shifts that match). */
  const bookedByDay = useMemo(() => {
    const m: Record<string, number> = {};
    for (const dk of state.days) {
      let n = 0;
      for (const e of rows) {
        const list = state.shifts[e.id]?.[dk] || [];
        if (list.some((sh, idx) => shiftMatchesFilters(e.id, dk, idx, sh))) n += 1;
      }
      m[dk] = n;
    }
    return m;
  }, [state.days, state.shifts, rows, shiftMatchesFilters]);

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) +
    (jobTitleFilter !== 'all' ? 1 : 0) +
    (siteFilter !== 'all' ? 1 : 0) +
    (contractorFilter !== 'all' ? 1 : 0) +
    (subContractorFilter !== 'all' ? 1 : 0) +
    (typeFilter !== 'all' ? 1 : 0) +
    (empFilter.trim() ? 1 : 0);

  const clearFilters = useCallback(() => {
    setStatusFilter('all');
    setJobTitleFilter('all');
    setSiteFilter('all');
    setContractorFilter('all');
    setSubContractorFilter('all');
    setTypeFilter('all');
    setEmpFilter('');
  }, []);

  /** Published count for the rows actually on screen — filters change the denominator. */
  const publishedRowCount = useMemo(
    () => rows.reduce((n, e) => n + (isEmployeePublished(e.id) ? 1 : 0), 0),
    [rows, isEmployeePublished]
  );

  useEffect(() => {
    const alive = new Set(state.employees.map((e) => e.id));
    setSelectedEmpIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (alive.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [state.employees]);

  const todayKey = dateKey(new Date());
  /** Timeline / list day order: today first, then remaining days chronologically. */
  const timelineDays = useMemo(
    () => orderDaysTodayFirst(state.days, todayKey),
    [state.days, todayKey]
  );

  // A shift whose start time has passed with no attendance recorded is flagged in the
  // grid, so a missed mark is visible without opening every card. Ticks each minute so a
  // shift starting while the rota is open lights up on its own.
  const [nowTs, setNowTs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const shiftStartTs = useCallback((dk: string, start: string) => {
    const d = parseDateKey(dk);
    d.setHours(0, 0, 0, 0);
    return d.getTime() + timeMins(start || '00:00') * 60_000;
  }, []);

  /** Started (or should have), and nobody has marked it on time / late / absent / no show. */
  const isAttendanceMissing = useCallback(
    (dk: string, sh: { start?: string }, att: { status?: string } | undefined) => {
      if (isAttendanceMarked(att?.status)) return false;
      if (!sh.start) return false;
      return shiftStartTs(dk, sh.start) <= nowTs;
    },
    [nowTs, shiftStartTs]
  );

  // Keep "now" marker fresh while timeline is open
  useEffect(() => {
    if (state.rotaView !== 'timeline') {
      timelineScrolledFor.current = null;
      return;
    }
    const tick = () => {
      const n = new Date();
      setNowMins(n.getHours() * 60 + n.getMinutes());
    };
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, [state.rotaView]);

  // Auto-scroll each day's time axis to current time (today), or to morning for other days
  useEffect(() => {
    if (state.rotaView !== 'timeline' || !state.days.length) return;
    const stamp = `${state.rotaView}:${state.days.join(',')}`;
    if (timelineScrolledFor.current === stamp) return;
    const timer = window.setTimeout(() => {
      // Re-read "now" at scroll time so we don't depend on the ticking state
      const n = new Date();
      const mins = n.getHours() * 60 + n.getMinutes();
      const today = dateKey(n);
      timelineScrolledFor.current = stamp;
      for (const dk of state.days) {
        const el = timelineDayScrollRefs.current.get(dk);
        if (!el) continue;
        const targetMins = dk === today ? mins : 8 * 60;
        const px = (targetMins / (24 * 60)) * TIMELINE_WIDTH_PX;
        const left = Math.max(0, px - el.clientWidth * 0.25);
        el.scrollTo({ left, behavior: 'smooth' });
      }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [state.rotaView, state.days]);

  const meta = useMemo(() => {
    if (!state.days.length) return '';
    let days: string[];
    if (daysOpen) {
      if (daysEditEdge === 'start') {
        if (pendingDayCount >= daysBaselineCount) {
          const add = pendingDayCount - daysBaselineCount;
          const newStart = dateKey(addDays(parseDateKey(state.days[0]), -add));
          days = buildDayRange(newStart, pendingDayCount);
        } else {
          const remove = daysBaselineCount - pendingDayCount;
          days = state.days.slice(remove);
        }
      } else {
        days = buildDayRange(state.days[0], Math.max(1, pendingDayCount));
      }
    } else {
      days = state.days;
    }
    const a = fmtShortDate(days[0]);
    const b = fmtShortDate(days[days.length - 1]);
    const preview = daysOpen && pendingDayCount !== daysBaselineCount ? ' (preview)' : '';
    return `${a} – ${b} | ${days.length} days${preview} | ${state.employees.length} employees`;
  }, [state.days, state.employees.length, daysOpen, pendingDayCount, daysBaselineCount, daysEditEdge]);

  /** Days shown in the table — includes preview columns while editing length. */
  const tableDays = useMemo(() => {
    if (!state.days.length) return [] as string[];
    if (!daysOpen) return state.days;
    if (daysEditEdge === 'start') {
      if (pendingDayCount >= daysBaselineCount) {
        const add = pendingDayCount - daysBaselineCount;
        const newStart = dateKey(addDays(parseDateKey(state.days[0]), -add));
        return buildDayRange(newStart, Math.max(1, pendingDayCount));
      }
      // Removing from start — keep full baseline so leading days can show as red
      return state.days;
    }
    const len = Math.max(daysBaselineCount, pendingDayCount, 1);
    return buildDayRange(state.days[0], len);
  }, [state.days, daysOpen, daysBaselineCount, pendingDayCount, daysEditEdge]);

  const dayEditMark = useCallback(
    (index: number): 'adding' | 'removing' | null => {
      if (!daysOpen) return null;
      if (daysEditEdge === 'start') {
        if (pendingDayCount > daysBaselineCount) {
          const add = pendingDayCount - daysBaselineCount;
          return index < add ? 'adding' : null;
        }
        if (pendingDayCount < daysBaselineCount) {
          const remove = daysBaselineCount - pendingDayCount;
          return index < remove ? 'removing' : null;
        }
        return null;
      }
      if (index >= pendingDayCount) return 'removing';
      if (index >= daysBaselineCount) return 'adding';
      return null;
    },
    [daysOpen, pendingDayCount, daysBaselineCount, daysEditEdge]
  );

  /** Keep the latest preview / target day visible beside sticky Total hours / Payable cols. */
  const scrollDayColumnIntoView = useCallback((dayIndex: number) => {
    const scroller = menuRef.current;
    if (!scroller || dayIndex < 0) return;

    const cell = scroller.querySelector(`[data-rota-day-idx="${dayIndex}"]`) as HTMLElement | null;

    if (cell) {
      const scRect = scroller.getBoundingClientRect();
      const cellRect = cell.getBoundingClientRect();
      const visibleRight = scRect.right - stickyRightW;
      const visibleLeft = scRect.left + ROTA_EMP_COL_W;
      if (cellRect.right > visibleRight - 4) {
        scroller.scrollBy({ left: cellRect.right - visibleRight + 12, behavior: 'smooth' });
      } else if (cellRect.left < visibleLeft + 4) {
        scroller.scrollBy({ left: cellRect.left - visibleLeft - 12, behavior: 'smooth' });
      }
      return;
    }

    // Fallback before paint finds the cell (new columns just added)
    const targetLeft = ROTA_EMP_COL_W + dayIndex * ROTA_DAY_COL_W;
    const scrollLeft = targetLeft + ROTA_DAY_COL_W - (scroller.clientWidth - stickyRightW);
    scroller.scrollTo({ left: Math.max(0, scrollLeft), behavior: 'smooth' });
  }, [stickyRightW]);

  // Table view keeps calendar column order; scroll today's column into view on open.
  useEffect(() => {
    if (state.rotaView !== 'table') return;
    const idx = tableDays.indexOf(todayKey);
    if (idx < 0) return;
    const timer = window.setTimeout(() => scrollDayColumnIntoView(idx), 120);
    return () => window.clearTimeout(timer);
  }, [state.rotaView, tableDays, todayKey, scrollDayColumnIntoView]);

  const openDaysEditor = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const anchor: AnchorBox = { bottom: r.bottom, left: r.left };
    setDaysAnchor(anchor);
    setDaysPanelPos(placeDaysPanel(anchor, DAYS_PANEL_EST_W, DAYS_PANEL_EST_H));
    const n = state.days.length;
    setDaysBaselineCount(n);
    setPendingDayCount(n);
    setDaysEditEdge('end');
    setDaysOpen(true);
  };

  /** Re-clamp against the panel's real size once rendered, on resize, and as it grows. */
  useEffect(() => {
    if (!daysOpen || !daysAnchor) return;
    const reposition = () => {
      const el = daysPanelRef.current;
      setDaysPanelPos(
        placeDaysPanel(
          daysAnchor,
          el?.offsetWidth || DAYS_PANEL_EST_W,
          el?.offsetHeight || DAYS_PANEL_EST_H
        )
      );
    };
    reposition();
    window.addEventListener('resize', reposition);
    return () => window.removeEventListener('resize', reposition);
  }, [daysOpen, daysAnchor, pendingDayCount, daysEditEdge]);

  const adjustPendingDays = (delta: number) => {
    setPendingDayCount((n) => Math.max(1, Math.min(90, n + delta)));
  };

  const resetPendingDays = () => {
    setPendingDayCount(daysBaselineCount);
  };

  const applyPendingDays = () => {
    if (!state.days.length) {
      setDaysOpen(false);
      return;
    }
    const next = Math.max(1, Math.min(90, pendingDayCount));
    if (next === state.days.length) {
      setDaysOpen(false);
      return;
    }
    if (next < state.days.length) {
      const removing =
        daysEditEdge === 'start'
          ? state.days.slice(0, state.days.length - next)
          : state.days.slice(next);
      let shiftCount = 0;
      for (const dk of removing) {
        for (const emp of state.employees) {
          shiftCount += state.shifts[emp.id]?.[dk]?.length || 0;
        }
      }
      if (shiftCount > 0) {
        toast.confirm(
          `Remove ${removing.length} day(s) and ${shiftCount} shift(s)?`,
          () => {
            setDayCount(next, daysEditEdge);
            setDaysOpen(false);
            toast.snack(
              removing.length === 1
                ? `Removed 1 day (${shiftCount} shift${shiftCount === 1 ? '' : 's'})`
                : `Removed ${removing.length} days (${shiftCount} shifts)`
            );
          },
          {
            label: 'Remove days & shifts',
            description: `${fmtShortDate(removing[0])}${removing.length > 1 ? ` – ${fmtShortDate(removing[removing.length - 1])}` : ''} will be deleted. This cannot be undone.`,
          }
        );
        return;
      }
    }
    const added = next - state.days.length;
    if (added > 0) {
      scrollDayAfterApplyRef.current = daysEditEdge === 'start' ? 0 : next - 1;
    }
    setDayCount(next, daysEditEdge);
    setDaysOpen(false);
    if (added > 0) {
      toast.snack(
        added === 1
          ? `Added 1 day at the ${daysEditEdge}`
          : `Added ${added} days at the ${daysEditEdge}`
      );
    } else {
      toast.snack(Math.abs(added) === 1 ? 'Removed 1 day' : `Removed ${Math.abs(added)} days`);
    }
  };

  // While previewing length changes, keep the latest add / first remove in view.
  useEffect(() => {
    if (!daysOpen) return;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      if (pendingDayCount > daysBaselineCount) {
        scrollDayColumnIntoView(daysEditEdge === 'start' ? 0 : pendingDayCount - 1);
      } else if (pendingDayCount < daysBaselineCount) {
        const idx =
          daysEditEdge === 'start'
            ? 0
            : Math.min(pendingDayCount, Math.max(0, tableDays.length - 1));
        scrollDayColumnIntoView(idx);
      }
    };
    const id = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(run);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(id);
    };
  }, [daysOpen, pendingDayCount, daysBaselineCount, tableDays.length, scrollDayColumnIntoView, daysEditEdge]);

  // After Done commits new days, scroll to the newest column.
  useEffect(() => {
    if (daysOpen) return;
    const idx = scrollDayAfterApplyRef.current;
    if (idx == null) return;
    scrollDayAfterApplyRef.current = null;
    const id = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => scrollDayColumnIntoView(idx));
    });
    return () => window.cancelAnimationFrame(id);
  }, [state.days.length, daysOpen, scrollDayColumnIntoView]);

  const exportRotaCsv = useCallback(() => {
    if (!downloadPlannerRotaCsv(state, resolveShiftRate, showPayable)) {
      toast.warning('No days to export');
      return;
    }
    toast.snack('Rota exported as CSV');
  }, [state, resolveShiftRate, showPayable]);

  const exportRotaPdf = useCallback(async () => {
    if (!state.days.length) {
      toast.warning('No days to export');
      return;
    }
    setExporting(true);
    try {
      await downloadPlannerRotaPdf(state, undefined, allSites);
      toast.snack('Rota exported as PDF');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'PDF export failed');
    } finally {
      setExporting(false);
    }
  }, [state, allSites]);

  /** One employee's own rota as a PNG image, from the staff name menu. */
  const downloadEmployeeRota = useCallback(
    async (empId: string) => {
      const emp = state.employees.find((e) => e.id === empId);
      const hasShifts = Object.values(state.shifts[empId] ?? {}).some((list) => (list ?? []).length > 0);
      if (!emp || !state.days.length || !hasShifts) {
        toast.warning(`${emp?.name ?? 'This employee'} has no shifts on this rota`);
        return;
      }
      setExporting(true);
      try {
        // The Shift preview layout (header, totals tiles, shift table), saved as an image
        // so it can be sent straight to the officer on WhatsApp.
        const data = buildShiftImageData(emp, state, state.rotaName, shiftPreviewSites);
        const png = await renderShiftPreviewPng(data);
        const safe = (v: string) => v.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
        downloadBlob(png, `${safe(emp.name) || 'staff'}_${safe(state.rotaName || 'rota')}.png`);
        toast.snack(`Rota downloaded for ${emp.name}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Image download failed');
      } finally {
        setExporting(false);
      }
    },
    [state, shiftPreviewSites]
  );

  /** `returnToList` sends the user back to that employee's shift list once the dialog closes. */
  const openAddShift = (dk: string, empId: string, returnToList = false) => {
    setShiftEdit(null);
    setShiftPref({ dk, empId });
    setShiftReturnEmpId(returnToList ? empId : null);
    setShiftOpen(true);
  };

  const openEditShift = (empId: string, dk: string, idx: number, returnToList = false) => {
    const sh = state.shifts[empId]?.[dk]?.[idx];
    // Set the return marker only once the shift is known to exist, so a bailed-out open
    // cannot leave a stale one behind for the next dialog.
    if (!sh) return;
    setShiftEdit({ empId, dk, idx, shift: { ...sh } });
    setShiftPref({ dk, empId });
    setShiftReturnEmpId(returnToList ? empId : null);
    setShiftOpen(true);
  };

  const openShiftDescription = (empId: string, dk: string, idx: number) => {
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return;
    setDescCtx({ empId, dk, idx });
  };

  // A rate or job-type edit on a published shift no longer needs an unpublish: saving
  // the rota carries both onto the published assignment that payroll reads.
  const onApplyShift = (assignees: string[], dk: string, sh: ShiftRec, rates?: Record<string, number>) => {
    applyShiftChange(shiftEdit, assignees, dk, sh, rates);
    setShiftEdit(null);
  };

  const amendPreviewRate = (dk: string, idx: number, rate: number) => {
    const empId = ratePreviewEmpId;
    const sh = empId ? state.shifts[empId]?.[dk]?.[idx] : null;
    if (!empId || !sh) return;
    updateShift(empId, dk, idx, { ...sh, shiftRate: rate });
    toast.snack('Shift rate updated');
  };

  const startCopy = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    setCopyCtx({ empId, dk, idx });
    setCopyTargets(new Set());
    setCopyToEmployeeIds(new Set());
    setCopyEmpSearch('');
    setCopyOpen(true);
  };

  /**
   * Newest staff first (rota appends on add), then filter by name/role.
   * Source employee is excluded — you can't copy a shift onto yourself.
   */
  const copyEmployeeTargets = useMemo(() => {
    if (!copyCtx) return [] as EmployeeRec[];
    const q = copyEmpSearch.trim().toLowerCase();
    return [...state.employees]
      .reverse()
      .filter((e) => e.id !== copyCtx.empId)
      .filter((e) => !q || e.name.toLowerCase().includes(q) || (e.role || '').toLowerCase().includes(q));
  }, [copyCtx, copyEmpSearch, state.employees]);

  const moveEmployeeTargets = useMemo(() => {
    if (!moveCtx) return [] as EmployeeRec[];
    const q = moveEmpSearch.trim().toLowerCase();
    return [...state.employees]
      .reverse()
      .filter((e) => e.id !== moveCtx.empId)
      .filter((e) => !q || e.name.toLowerCase().includes(q) || (e.role || '').toLowerCase().includes(q));
  }, [moveCtx, moveEmpSearch, state.employees]);

  const xferTargets = useMemo(() => {
    if (!xferFrom) return [] as EmployeeRec[];
    const q = xferSearch.trim().toLowerCase();
    return state.employees
      .filter((e) => e.id !== xferFrom)
      .filter((e) => !q || e.name.toLowerCase().includes(q) || (e.role || '').toLowerCase().includes(q));
  }, [xferFrom, xferSearch, state.employees]);

  const startMove = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    setMoveCtx({ empId, dk, idx });
    setMoveTargetDate(dk);
    setMoveEmpSearch('');
    setMoveToEmployeeId(null);
    setMoveOpen(true);
  };

  const confirmMove = () => {
    if (!moveCtx || !moveToEmployeeId || !moveTargetDate) {
      toast.warning('Select a date and an employee to move to');
      return;
    }
    moveShiftToDay(moveCtx.empId, moveCtx.dk, moveCtx.idx, moveTargetDate, moveToEmployeeId);
    setMoveOpen(false);
    setMoveCtx(null);
    setMoveToEmployeeId(null);
    setMoveEmpSearch('');
    toast.snack('Shift moved');
  };

  /** dates × staff, so one shift can be copied across both at once. */
  const copyPlan = useMemo(() => {
    const dates = [...copyTargets];
    const emps = [...copyToEmployeeIds];
    if (!copyCtx) return { dates, emps, count: 0 };
    const dayCount = dates.length || 1;
    const empCount = emps.length || 1;
    // The source slot itself is skipped, so it never counts as a new copy.
    const hitsSource = (!dates.length || dates.includes(copyCtx.dk)) && (!emps.length || emps.includes(copyCtx.empId));
    return { dates, emps, count: dayCount * empCount - (hitsSource ? 1 : 0) };
  }, [copyTargets, copyToEmployeeIds, copyCtx]);

  const copySummary = copyPlan.count > 0
    ? `Will create ${copyPlan.count} shift${copyPlan.count === 1 ? '' : 's'}.`
    : 'Pick at least one date or staff member.';

  const doCopy = () => {
    if (!copyCtx) return;
    if (copyPlan.count <= 0) {
      toast.warning('Select dates and/or staff to copy to');
      return;
    }
    copyShiftToTargets(copyCtx.empId, copyCtx.dk, copyCtx.idx, copyPlan.emps, copyPlan.dates);
    setCopyOpen(false);
    setCopyCtx(null);
    setCopyToEmployeeIds(new Set());
    setCopyTargets(new Set());
    toast.snack(copyPlan.count === 1 ? 'Shift copied' : `${copyPlan.count} shifts created`);
  };

  const startAtt = (empId: string, dk: string, idx: number, presetStatus?: AttStatus) => {
    closeShiftMenu();
    const k = attKey(empId, dk, idx);
    const ex = state.attendance[k];
    const sh = state.shifts[empId]?.[dk]?.[idx];
    const lateMinutes =
      ex?.lateMinutes ??
      (sh?.scheduledStart && sh.start && sh.scheduledStart !== sh.start
        ? Math.max(0, timeMins(sh.start) - timeMins(sh.scheduledStart))
        : undefined);
    setAttCtx({ empId, dk, idx });
    const exStatus = normalizeAttStatus(ex?.status) ?? 'on_time';
    const status = presetStatus ?? exStatus;
    const normalized = ex
      ? {
          ...ex,
          status,
          lateMinutes,
          paidHours: hasAgreedHours(status) ? ex.paidHours ?? '' : undefined,
          clientHours: hasAgreedHours(status) ? ex.clientHours ?? '' : undefined,
          arrivedAt: status === 'last_min_cover' ? ex.arrivedAt : undefined,
          cancelReason: isCancelledStatus(status) ? normalizeCancelReason(ex.cancelReason) : undefined,
          note: isCancelledStatus(status) ? ex.note ?? '' : ex.note,
        }
      : null;
    setAttRec(
      normalized
        ? normalized
        : {
            status: status as AttendanceRec['status'],
            hours: calcHours(sh || { start: '09:00', end: '17:00', site: '', notes: '', breakH: 0, breakM: 0, color: '#3b82f6', label: '' }).toFixed(2),
            note: '',
            lateMinutes,
            empId,
            dk,
            si: idx,
            paidHours: hasAgreedHours(status) ? '' : undefined,
            clientHours: hasAgreedHours(status) ? '' : undefined,
            cancelReason: isCancelledStatus(status) ? 'cancelled' : undefined,
          }
    );
    setAttOpen(true);
  };

  const startCancel = (empId: string, dk: string, idx: number) => {
    startAtt(empId, dk, idx, 'cancelled');
  };

  /**
   * Payroll links straight to a shift that needs fixing (?emp=&date=&start=&fix=), so
   * the right editor opens as soon as the rota has loaded. Once per link.
   */
  const fixTarget = ['emp', 'date', 'start', 'fix'].map((k) => searchParams.get(k) ?? '').join('|');
  const fixOpenedRef = useRef('');
  useEffect(() => {
    const [empId, dk, start, fix] = fixTarget.split('|');
    if (!empId || !dk || planLoading || fixOpenedRef.current === fixTarget) return;
    const list = state.shifts[empId]?.[dk];
    if (!list?.length) {
      if (state.days.length) {
        fixOpenedRef.current = fixTarget;
        toast.warning('That shift is no longer on this rota — it may have been moved or deleted');
      }
      return;
    }
    fixOpenedRef.current = fixTarget;
    const idx = Math.max(0, list.findIndex((sh) => sh.start === start || sh.scheduledStart === start));
    if (fix === 'attendance') startAtt(empId, dk, idx);
    else openEditShift(empId, dk, idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixTarget, planLoading, state.shifts, state.days.length]);

  const saveAtt = async () => {
    if (!attCtx || !attRec) return;
    beginUndoAction('Update attendance');
    const status = normalizeAttStatus(attRec.status) || attRec.status;
    const noteTrimmed = (attRec.note || '').trim();
    if (status !== 'on_time' && !noteTrimmed) {
      toast.error('Note is required for Late, Absent, No show, Others and Last-Minute Booking');
      return;
    }
    // A paid cancellation / Last-Minute Booking needs separate staff-pay and client-bill
    // figures; neither has a sensible fallback if left blank.
    let paidHours: string | undefined;
    let clientHours: string | undefined;
    if (hasAgreedHours(status)) {
      const what = status === 'last_min_cover' ? 'this last-minute booking' : 'this shift';
      const rawPaid = String(attRec.paidHours ?? '').trim();
      const nPaid = Number(rawPaid);
      if (!rawPaid || !Number.isFinite(nPaid) || nPaid < 0 || nPaid > 24) {
        toast.error(`Enter the paid hours (0–24) for ${what}`);
        return;
      }
      paidHours = nPaid.toFixed(2);
      const rawClient = String(attRec.clientHours ?? '').trim();
      const nClient = Number(rawClient);
      if (!rawClient || !Number.isFinite(nClient) || nClient < 0 || nClient > 24) {
        toast.error(`Enter the client hours (0–24) for ${what}`);
        return;
      }
      clientHours = nClient.toFixed(2);
      if (status === 'last_min_cover' && !String(attRec.arrivedAt ?? '').trim()) {
        toast.error('Enter what time they got to site');
        return;
      }
    }
    const sh = state.shifts[attCtx.empId]?.[attCtx.dk]?.[attCtx.idx];
    if (!sh) return;
    const k = attKey(attCtx.empId, attCtx.dk, attCtx.idx);
    const lateM = Math.max(0, parseInt(String(attRec.lateMinutes ?? ''), 10) || 0);
    let rec: AttendanceRec = {
      ...attRec,
      status: status as AttendanceRec['status'],
      empId: attCtx.empId,
      dk: attCtx.dk,
      si: attCtx.idx,
      note: noteTrimmed,
      paidHours,
      clientHours,
      arrivedAt: status === 'last_min_cover' ? attRec.arrivedAt : undefined,
      cancelReason: isCancelledStatus(status) ? normalizeCancelReason(attRec.cancelReason) : undefined,
    };
    if (isCancelledStatus(status) || status === 'last_min_cover') {
      // Cancelled: nothing was worked. Last-Minute Booking: on site, paid the hours entered.
      // Either way the hours on the record are the agreed staff figure.
      rec = { ...rec, hours: paidHours ?? '0.00' };
    }
    let nextShift = sh;
    const published = isEmployeePublished(attCtx.empId);
    const guardId = parseInt(attCtx.empId, 10);

    if (rec.status === 'late' && lateM > 0) {
      const scheduled = sh.scheduledStart || sh.start;
      const newStart = addMinutesToTime(scheduled, lateM);
      rec = { ...rec, status: 'late', lateMinutes: lateM };
      nextShift = { ...sh, scheduledStart: scheduled, start: newStart };
      rec.hours = calcHours(nextShift).toFixed(2);
      flushSync(() => updateShift(attCtx.empId, attCtx.dk, attCtx.idx, nextShift));
    } else if (rec.status !== 'late' && sh.scheduledStart) {
      nextShift = { ...sh, start: sh.scheduledStart, scheduledStart: undefined };
      // Hours still at the late-shortened figure go back to the full rota'd shift.
      const lateHours = calcHours(sh).toFixed(2);
      const hoursNow = Number(rec.hours);
      if (rec.status === 'on_time' && (!Number.isFinite(hoursNow) || hoursNow.toFixed(2) === lateHours)) {
        rec = { ...rec, hours: calcHours(nextShift).toFixed(2) };
      }
      rec = { ...rec, lateMinutes: undefined, synced: undefined };
      flushSync(() => updateShift(attCtx.empId, attCtx.dk, attCtx.idx, nextShift));
    } else if (rec.status === 'late' && lateM <= 0) {
      rec = { ...rec, lateMinutes: undefined };
    } else {
      rec = { ...rec, lateMinutes: rec.status === 'late' ? lateM || undefined : undefined };
    }

    // Persist resolved rate onto shift so Payable stays correct after save. A paid
    // cancellation is paid at the same rate, on the agreed hours, so it needs one too.
    if (
      (rec.status === 'on_time' || rec.status === 'late' || hasAgreedHours(rec.status)) &&
      !(Number(nextShift.shiftRate) > 0)
    ) {
      const rate = resolveShiftRate(nextShift, attCtx.empId);
      if (rate > 0) {
        // Lock the job type with the rate so the pair cannot drift apart later.
        nextShift = { ...nextShift, shiftRate: rate, payType: resolveShiftPayType(nextShift, attCtx.empId) };
        flushSync(() => updateShift(attCtx.empId, attCtx.dk, attCtx.idx, nextShift));
      }
    }

    if (published && guardId) {
      setAttSaving(true);
      try {
        // Flush planner then re-publish this staff so new/edited shifts have assignments.
        await saveRotaPlan();
        await publishRota(guardId);

        const lookupStarts = Array.from(
          new Set(
            [nextShift.scheduledStart || nextShift.start, nextShift.start, sh.scheduledStart || sh.start, sh.start]
              .map((t) => (t || '').trim())
              .filter(Boolean)
          )
        );
        const siteName = (nextShift.site || sh.site || '').trim();

        if (rec.status === 'late' && lateM > 0) {
          let lateOk = false;
          let lateErr: unknown;
          for (const start of lookupStarts) {
            try {
              await api.assignments.latenessByShift({
                guard_id: guardId,
                date: attCtx.dk,
                shift_start: start,
                site_name: siteName,
                late_minutes: lateM,
                note: noteTrimmed || undefined,
              });
              lateOk = true;
              break;
            } catch (e) {
              lateErr = e;
            }
          }
          if (!lateOk) {
            throw lateErr instanceof Error ? lateErr : new Error('Failed to record lateness');
          }
        }

        let attOk = false;
        let attErr: unknown;
        for (const start of lookupStarts) {
          try {
            await api.attendance.upsertByShift({
              guard_id: guardId,
              date: attCtx.dk,
              shift_start: start,
              site_name: siteName,
              status: rec.status,
              note: rec.note || undefined,
              hours: rec.hours,
              paid_hours: rec.paidHours,
              client_hours: rec.clientHours,
              cancel_reason: rec.cancelReason,
              arrived_at: rec.status === 'last_min_cover' ? rec.arrivedAt : undefined,
            });
            attOk = true;
            break;
          } catch (e) {
            attErr = e;
          }
        }
        if (!attOk) {
          throw attErr instanceof Error ? attErr : new Error('Failed to sync attendance');
        }
        rec.synced = true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Failed to sync attendance');
        setAttSaving(false);
        return;
      }
      setAttSaving(false);
    }

    setAttendance(k, rec);
    setAttOpen(false);
    toast.snack('Attendance saved');
  };

  const clearShiftAttendance = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    const k = attKey(empId, dk, idx);
    if (!state.attendance[k]) {
      toast.warning('No attendance marked on this shift');
      return;
    }
    toast.confirm('Remove attendance from this shift?', async () => {
      beginUndoAction('Clear attendance');
      const sh = state.shifts[empId]?.[dk]?.[idx];
      const published = isEmployeePublished(empId);
      const guardId = parseInt(empId, 10);
      if (published && Number.isFinite(guardId) && guardId > 0 && sh) {
        const lookupStarts = Array.from(
          new Set(
            [sh.scheduledStart || sh.start, sh.start]
              .map((t) => (t || '').trim())
              .filter(Boolean)
          )
        );
        const siteName = (sh.site || '').trim();
        let ok = false;
        let err: unknown;
        for (const start of lookupStarts) {
          try {
            await api.attendance.clearByShift({
              guard_id: guardId,
              date: dk,
              shift_start: start,
              site_name: siteName,
            });
            ok = true;
            break;
          } catch (e) {
            err = e;
          }
        }
        if (!ok) {
          toast.error(err instanceof Error ? err.message : 'Failed to undo attendance');
          return;
        }
      }
      flushSync(() => {
        const latest = state.shifts[empId]?.[dk]?.[idx] || sh;
        if (latest?.scheduledStart) {
          updateShift(empId, dk, idx, { ...latest, start: latest.scheduledStart, scheduledStart: undefined });
        }
        clearAttendance(k);
      });
      try {
        await saveRotaPlan();
      } catch {
        /* GET overlay drops assignment marks even if the planner save fails. */
      }
      toast.snack('Attendance removed');
    }, { label: 'Remove' });
  };

  /**
   * Record (or with null, remove) when a clocked-in shift clocked out. Hours still stop at
   * the rota'd end unless overtime is recorded; a late clock out is shown, not paid.
   */
  const saveClockOut = async (empId: string, dk: string, idx: number, time: string | null): Promise<boolean> => {
    const k = attKey(empId, dk, idx);
    const rec = state.attendance[k];
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!rec || !sh) {
      toast.warning('Clock in first');
      return false;
    }
    const guardId = parseInt(empId, 10);
    if (isEmployeePublished(empId) && Number.isFinite(guardId) && guardId > 0) {
      const starts = Array.from(
        new Set([sh.scheduledStart || sh.start, sh.start].map((t) => (t || '').trim()).filter(Boolean))
      );
      let ok = false;
      let err: unknown;
      for (const start of starts) {
        try {
          await api.attendance.upsertByShift({
            guard_id: guardId,
            date: dk,
            shift_start: start,
            site_name: (sh.site || '').trim(),
            status: normalizeAttStatus(rec.status) || rec.status,
            note: rec.note || undefined,
            hours: rec.hours,
            paid_hours: rec.paidHours,
            client_hours: rec.clientHours,
            cancel_reason: rec.cancelReason,
            ...(time ? { clock_out: time } : { clear_clock_out: true }),
          });
          ok = true;
          break;
        } catch (e) {
          err = e;
        }
      }
      if (!ok) {
        toast.error(err instanceof Error ? err.message : 'Could not save the clock out');
        return false;
      }
    }
    beginUndoAction(time ? 'Clock out' : 'Undo clock out');
    setAttendance(k, { ...rec, clockOut: time || undefined });
    return true;
  };

  const clockOutOnTime = async (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return;
    const end = latestShiftAdjustment(sh, 'overtime')?.actualEnd || sh.end;
    if (await saveClockOut(empId, dk, idx, end)) toast.snack(`Clocked out at ${end}`);
  };

  const startClockOut = (empId: string, dk: string, idx: number, mode: 'late' | 'edit') => {
    closeShiftMenu();
    const sh = state.shifts[empId]?.[dk]?.[idx];
    const rec = state.attendance[attKey(empId, dk, idx)];
    if (!sh) return;
    setCoTime(rec?.clockOut || sh.end);
    setCoCtx({ empId, dk, idx, mode });
  };

  const submitClockOut = async () => {
    if (!coCtx) return;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(coTime)) {
      toast.error('Enter the clock out time');
      return;
    }
    setCoSaving(true);
    try {
      if (await saveClockOut(coCtx.empId, coCtx.dk, coCtx.idx, coTime)) {
        toast.snack(`Clock out saved: ${coTime}`);
        setCoCtx(null);
      }
    } finally {
      setCoSaving(false);
    }
  };

  const undoClockOut = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    toast.confirm(
      'Remove the clock out from this shift?',
      async () => {
        if (await saveClockOut(empId, dk, idx, null)) toast.snack('Clock out removed');
      },
      { label: 'Remove' }
    );
  };

  const clearShiftOvertime = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    const sh = state.shifts[empId]?.[dk]?.[idx];
    const overtime = sh ? latestShiftAdjustment(sh, 'overtime') : null;
    const otMins = overtime ? minutesBetweenTimes(overtime.scheduledEnd, overtime.actualEnd) : 0;
    if (!overtime || otMins <= 0) {
      toast.warning('No overtime recorded on this shift');
      return;
    }
    toast.confirm('Remove overtime from this shift?', () => {
      removeShiftAdjustment(empId, dk, idx, 'overtime');
      toast.snack('Overtime removed');
    }, { label: 'Remove', description: 'Shift end time will return to the scheduled end.' });
  };

  const clearShiftEarlyFinish = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    const sh = state.shifts[empId]?.[dk]?.[idx];
    const early = sh ? latestShiftAdjustment(sh, 'early_finish') : null;
    const earlyMins = early ? minutesBetweenTimes(early.actualEnd, early.scheduledEnd) : 0;
    if (!early || earlyMins <= 0) {
      toast.warning('No early finish recorded on this shift');
      return;
    }
    toast.confirm('Remove early finish from this shift?', () => {
      removeShiftAdjustment(empId, dk, idx, 'early_finish');
      toast.snack('Early finish removed');
    }, { label: 'Remove', description: 'Shift end time will return to the scheduled end.' });
  };

  const removeShiftAdjustment = (empId: string, dk: string, idx: number, type: 'overtime' | 'early_finish') => {
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return null;
    const existing = latestShiftAdjustment(sh, type);
    if (!existing) return null;
    const adjustments = (sh.adjustments || []).filter((a) => a.type !== type);
    const restoreEnd = existing.scheduledEnd || sh.scheduledEnd || sh.end;
    updateShift(empId, dk, idx, {
      ...sh,
      end: restoreEnd,
      scheduledEnd: adjustments.length > 0 ? sh.scheduledEnd || restoreEnd : undefined,
      adjustments,
    });
    return restoreEnd;
  };

  const openEarlyFinishDialog = (empId: string, dk: string, idx: number, defaultEnd?: string) => {
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return;
    const scheduled = defaultEnd || sh.scheduledEnd || sh.end;
    setEfCtx({ empId, dk, idx });
    setEfEnd(scheduled);
    setEfReason('');
    const previous = latestShiftAdjustment(sh, 'early_finish');
    setEfPayable(previous?.payableHours ?? '');
    setEfChargeable(previous?.chargeableHours ?? '');
    setEfOpen(true);
  };

  const openOvertimeDialog = (empId: string, dk: string, idx: number, defaultEnd?: string) => {
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return;
    const scheduled = sh.scheduledEnd || sh.end;
    setOtCtx({ empId, dk, idx });
    setOtEnd(defaultEnd || scheduled);
    setOtReason('');
    setOtOpen(true);
  };

  const startOvertime = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return;
    const early = latestShiftAdjustment(sh, 'early_finish');
    const earlyMins = early ? minutesBetweenTimes(early.actualEnd, early.scheduledEnd) : 0;
    if (early && earlyMins > 0) {
      toast.confirm(
        'This shift has an early finish recorded. Remove it before adding overtime.',
        () => {
          const restoreEnd = removeShiftAdjustment(empId, dk, idx, 'early_finish');
          if (restoreEnd) {
            openOvertimeDialog(empId, dk, idx, restoreEnd);
            toast.snack('Early finish removed — enter an overtime end time');
          }
        },
        {
          label: 'Remove early finish',
          description: 'Overtime and early finish cannot apply to the same shift.',
        }
      );
      return;
    }
    openOvertimeDialog(empId, dk, idx);
  };

  const startEarlyFinish = (empId: string, dk: string, idx: number) => {
    closeShiftMenu();
    const sh = state.shifts[empId]?.[dk]?.[idx];
    if (!sh) return;
    const overtime = latestShiftAdjustment(sh, 'overtime');
    const otMins = overtime ? minutesBetweenTimes(overtime.scheduledEnd, overtime.actualEnd) : 0;
    if (overtime && otMins > 0) {
      toast.confirm(
        'This shift has overtime recorded. Remove it before adding an early finish.',
        () => {
          const restoreEnd = removeShiftAdjustment(empId, dk, idx, 'overtime');
          if (restoreEnd) {
            openEarlyFinishDialog(empId, dk, idx, restoreEnd);
            toast.snack('Overtime removed — enter a finish time earlier than scheduled end');
          }
        },
        {
          label: 'Remove overtime',
          description: 'Overtime and early finish cannot apply to the same shift.',
        }
      );
      return;
    }
    openEarlyFinishDialog(empId, dk, idx);
  };

  const applyShiftAdjustment = async (
    ctx: { empId: string; dk: string; idx: number },
    kind: 'overtime' | 'early_finish',
    actualEnd: string,
    reason: string,
    agreed?: { payableHours: string; chargeableHours: string }
  ) => {
    const sh = state.shifts[ctx.empId]?.[ctx.dk]?.[ctx.idx];
    if (!sh) return false;
    const scheduled = sh.scheduledEnd || sh.end;
    if (isEmployeePublished(ctx.empId)) {
      try {
        const payload = {
          guard_id: parseInt(ctx.empId, 10),
          date: ctx.dk,
          shift_start: sh.start,
          site_name: sh.site,
          reason: reason.trim(),
        };
        if (kind === 'overtime') {
          await api.assignments.overtimeByShift({ ...payload, new_end: actualEnd });
        } else {
          await api.assignments.earlyFinishByShift({ ...payload, actual_end: actualEnd });
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Failed to record adjustment');
        return false;
      }
    }
    const adj: ShiftAdjustment = {
      type: kind,
      scheduledEnd: scheduled,
      actualEnd,
      reason: reason.trim(),
      at: new Date().toISOString(),
      synced: isEmployeePublished(ctx.empId) || undefined,
      ...agreed,
    };
    updateShift(ctx.empId, ctx.dk, ctx.idx, {
      ...sh,
      scheduledEnd: scheduled,
      end: actualEnd,
      adjustments: [...(sh.adjustments || []), adj],
    });
    return true;
  };

  const saveOvertime = async () => {
    if (!otCtx) return;
    const sh = state.shifts[otCtx.empId]?.[otCtx.dk]?.[otCtx.idx];
    if (!sh) return;
    const scheduled = sh.scheduledEnd || sh.end;
    const reason = otReason.trim();
    if (!reason) {
      toast.warning('Reason is required');
      return;
    }
    const early = latestShiftAdjustment(sh, 'early_finish');
    if (early && minutesBetweenTimes(early.actualEnd, early.scheduledEnd) > 0) {
      toast.warning('Remove early finish before adding overtime');
      return;
    }
    // Measured from the shift start so an overnight shift (20:00–08:00) compares on one
    // timeline; raw HH:MM would read 09:00 as earlier than the 08:00 scheduled end.
    const otStart = sh.scheduledStart || sh.start;
    if (elapsedFromStart(otStart, otEnd) <= elapsedFromStart(otStart, scheduled, true)) {
      toast.warning('New end time must be after scheduled end');
      return;
    }
    setAdjSaving(true);
    const ok = await applyShiftAdjustment(otCtx, 'overtime', otEnd, reason);
    setAdjSaving(false);
    if (ok) {
      setOtOpen(false);
      toast.snack('Overtime recorded');
    }
  };

  const saveEarlyFinish = async () => {
    if (!efCtx) return;
    const sh = state.shifts[efCtx.empId]?.[efCtx.dk]?.[efCtx.idx];
    if (!sh) return;
    const scheduled = sh.scheduledEnd || sh.end;
    const reason = efReason.trim();
    if (!reason) {
      toast.warning('Reason is required');
      return;
    }
    const overtime = latestShiftAdjustment(sh, 'overtime');
    if (overtime && minutesBetweenTimes(overtime.scheduledEnd, overtime.actualEnd) > 0) {
      toast.warning('Remove overtime before adding an early finish');
      return;
    }
    const efStart = sh.scheduledStart || sh.start;
    const efMins = elapsedFromStart(efStart, efEnd);
    if (efMins === 0) {
      toast.warning(`Actual end time must be after the shift start (${efStart})`);
      return;
    }
    if (efMins >= elapsedFromStart(efStart, scheduled, true)) {
      toast.warning(`Actual end time must be before scheduled end (${scheduled})`);
      return;
    }
    const readHours = (raw: string): string | null => {
      const text = raw.trim();
      const n = Number(text);
      return text !== '' && Number.isFinite(n) && n >= 0 && n <= 24 ? n.toFixed(2) : null;
    };
    const payableHours = readHours(efPayable);
    if (payableHours == null) {
      toast.error('Enter the Payable Hours (0–24) for this shift');
      return;
    }
    const chargeableHours = readHours(efChargeable);
    if (chargeableHours == null) {
      toast.error('Enter the Chargeable Hours (0–24) for this shift');
      return;
    }
    setAdjSaving(true);
    const ok = await applyShiftAdjustment(efCtx, 'early_finish', efEnd, reason, { payableHours, chargeableHours });
    setAdjSaving(false);
    if (ok) {
      setEfOpen(false);
      toast.snack('Early finish recorded');
    }
  };

  const runPublish = async (guardId?: number) => {
    const empKey = guardId != null ? String(guardId) : null;
    if (empKey) setPublishingEmpId(empKey);
    else setPublishing(true);
    try {
      const { created, skipped, errors, published_guard_ids } = await publishRota(guardId);
      if (published_guard_ids) {
        setPublishedGuardIds(published_guard_ids);
      }
      if (errors.length) {
        errors.slice(0, 3).forEach((msg) => toast.warning(msg));
        if (errors.length > 3) toast.warning(`+${errors.length - 3} more issues`);
      }
      if (created === 0) {
        toast.warning(
          skipped
            ? `${skipped} shift(s) skipped — check site names or site plan quota`
            : 'Nothing was saved'
        );
      } else {
        toast.snack(
          `Saved ${created} shift(s) to assignments${skipped ? ` (${skipped} skipped)` : ''}`
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Publish failed');
    } finally {
      setPublishing(false);
      setPublishingEmpId(null);
    }
  };

  const runUnpublish = async (guardId: number) => {
    setPublishingEmpId(String(guardId));
    try {
      const result = await unpublishGuard(guardId);
      if (result.published_guard_ids) {
        setPublishedGuardIds(result.published_guard_ids);
      }
      toast.snack('Unpublished for this employee');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Unpublish failed');
    } finally {
      setPublishingEmpId(null);
    }
  };

  const publish = () => {
    if (shiftCount === 0) {
      toast.warning('Add shifts first: click + in a day cell, set times, then publish.');
      return;
    }
    toast.confirm(
      `Publish ${shiftCount} shift(s)?`,
      () => runPublish(),
      {
        description: 'All staff shifts are published. You can unpublish individual staff from their row afterwards.',
        label: 'Publish',
      }
    );
  };

  const unpublishAll = () => {
    toast.confirm(
      'Unpublish this entire rota?',
      async () => {
        setUnpublishing(true);
        try {
          await unpublishRota();
          setPublishedGuardIds([]);
          toast.snack('Rota unpublished');
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Unpublish failed');
        } finally {
          setUnpublishing(false);
        }
      },
      {
        description: 'All published assignments for this rota will be removed.',
        label: 'Unpublish',
      }
    );
  };

  const toggleEmployeePublished = (emp: { id: string; name: string }, nextPublished: boolean) => {
    const guardId = parseInt(emp.id, 10);
    if (!guardId) return;
    if (publishingEmpId === emp.id || publishing || unpublishing) return;

    if (nextPublished) {
      const count = Object.values(state.shifts[emp.id] || {}).reduce(
        (n, list) => n + (list?.length || 0),
        0
      );
      if (count === 0) {
        toast.warning(`Add shifts for ${emp.name} before publishing.`);
        return;
      }
      void runPublish(guardId);
      return;
    }

    toast.confirm(
      `Unpublish ${emp.name}?`,
      () => runUnpublish(guardId),
      {
        description: 'Only this employee’s published shifts will be removed from assignments.',
        label: 'Unpublish',
      }
    );
  };

  const openReorder = () => {
    setOrderDraft(state.employees.map((e) => e.id));
    setReorderOpen(true);
  };

  const saveReorder = () => {
    reorderEmployees(orderDraft);
    setReorderOpen(false);
  };

  const sortOrderDraftAlphabetically = () => {
    const byId = new Map(state.employees.map((e) => [e.id, e.name]));
    setOrderDraft((ids) =>
      [...ids].sort((a, b) => {
        const na = (byId.get(a) || '').toLocaleLowerCase();
        const nb = (byId.get(b) || '').toLocaleLowerCase();
        return na.localeCompare(nb, undefined, { sensitivity: 'base' });
      })
    );
  };

  const pickToggle = (id: string) => {
    setPickSel((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const filteredPool = useMemo(() => {
    const q = pickSearch.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter((p) => p.name.toLowerCase().includes(q) || p.role.toLowerCase().includes(q));
  }, [pool, pickSearch]);

  const moveAllEmp = moveAllFrom ? state.employees.find((e) => e.id === moveAllFrom) : undefined;
  const viewShiftsEmp = viewShiftsEmpId ? state.employees.find((e) => e.id === viewShiftsEmpId) : null;

  const viewShiftsList = useMemo(() => {
    if (!viewShiftsEmpId) return [];
    const byD = state.shifts[viewShiftsEmpId] || {};
    const items: { dk: string; idx: number; sh: ShiftRec }[] = [];
    for (const dk of state.days) {
      (byD[dk] || []).forEach((sh, idx) => items.push({ dk, idx, sh }));
    }
    return items;
  }, [viewShiftsEmpId, state.shifts, state.days]);

  const shiftConflicts = useMemo(() => buildShiftConflictMap(state.shifts), [state.shifts]);

  const dayHasConflict = useMemo(() => {
    const days = new Set<string>();
    shiftConflicts.forEach((hits, key) => {
      if (!hits.length) return;
      const parts = key.split(':');
      if (parts.length >= 2) days.add(parts[1]);
      hits.forEach((h) => days.add(h.dk));
    });
    return days;
  }, [shiftConflicts]);

  const empHasConflict = useCallback(
    (empId: string) => {
      for (const [key, hits] of shiftConflicts) {
        if (hits.length && key.startsWith(`${empId}:`)) return true;
      }
      return false;
    },
    [shiftConflicts]
  );

  const deleteShiftsEmp = deleteShiftsEmpId ? state.employees.find((e) => e.id === deleteShiftsEmpId) : null;

  const deleteShiftsRows = useMemo(() => {
    if (!deleteShiftsEmpId) return [];
    const byD = state.shifts[deleteShiftsEmpId] || {};
    const days = deleteShiftsDayKey ? [deleteShiftsDayKey] : state.days;
    const items: { dayKey: string; idx: number; shift: ShiftRec }[] = [];
    for (const dk of days) {
      (byD[dk] || []).forEach((shift, idx) => items.push({ dayKey: dk, idx, shift }));
    }
    return items;
  }, [deleteShiftsEmpId, deleteShiftsDayKey, state.shifts, state.days]);

  const openDeleteShifts = (empId: string, dayKey?: string | null) => {
    setDeleteShiftsEmpId(empId);
    setDeleteShiftsDayKey(dayKey ?? null);
    setDeleteShiftsOpen(true);
    closeEmpMenu();
    closeShiftMenu();
  };

  const handleDeleteShiftRow = (dayKey: string, idx: number) => {
    if (!deleteShiftsEmpId) return;
    deleteShift(deleteShiftsEmpId, dayKey, idx);
    toast.snack('1 shift deleted');
    if (deleteShiftsRows.length <= 1) {
      setDeleteShiftsOpen(false);
      setDeleteShiftsEmpId(null);
      setDeleteShiftsDayKey(null);
      if (viewShiftsEmpId === deleteShiftsEmpId) setViewShiftsOpen(false);
    }
  };

  const handleDeleteAllShifts = () => {
    if (!deleteShiftsEmpId) return;
    const count = deleteShiftsDayKey
      ? (state.shifts[deleteShiftsEmpId]?.[deleteShiftsDayKey] || []).length
      : Object.values(state.shifts[deleteShiftsEmpId] || {}).reduce((n, list) => n + list.length, 0);
    if (deleteShiftsDayKey) {
      const list = [...(state.shifts[deleteShiftsEmpId]?.[deleteShiftsDayKey] || [])];
      for (let i = list.length - 1; i >= 0; i--) {
        deleteShift(deleteShiftsEmpId, deleteShiftsDayKey, i);
      }
    } else {
      clearEmployeeShifts(deleteShiftsEmpId);
    }
    setDeleteShiftsOpen(false);
    setDeleteShiftsEmpId(null);
    setDeleteShiftsDayKey(null);
    if (viewShiftsEmpId === deleteShiftsEmpId) setViewShiftsOpen(false);
    toast.snack(count === 1 ? '1 shift deleted' : `${count} shifts deleted`);
  };

  const openViewShifts = (empId: string) => {
    setViewShiftsEmpId(empId);
    setViewShiftsOpen(true);
    closeEmpMenu();
  };

  const deleteAllEmpShifts = (empId: string) => {
    openDeleteShifts(empId);
  };

  const removeEmpFromRota = (empId: string) => {
    const emp = state.employees.find((e) => e.id === empId);
    if (!emp) return;
    toast.confirm(`Remove ${emp.name} from this rota?`, () => {
      removeEmployee(empId);
      setSelectedEmpIds((prev) => {
        if (!prev.has(empId)) return prev;
        const next = new Set(prev);
        next.delete(empId);
        return next;
      });
      closeEmpMenu();
      if (viewShiftsEmpId === empId) setViewShiftsOpen(false);
      if (previewEmpId === empId) setPreviewEmpId(null);
      if (ratePreviewEmpId === empId) setRatePreviewEmpId(null);
      toast.snack('Employee removed from rota');
    }, { label: 'Remove' });
  };

  const toggleEmpSelected = (empId: string, checked: boolean) => {
    setSelectedEmpIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(empId);
      else next.delete(empId);
      return next;
    });
  };

  const allVisibleSelected = rows.length > 0 && rows.every((e) => selectedEmpIds.has(e.id));
  const someVisibleSelected = rows.some((e) => selectedEmpIds.has(e.id));

  const toggleSelectAllVisible = (checked: boolean) => {
    setSelectedEmpIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        for (const e of rows) next.add(e.id);
      } else {
        for (const e of rows) next.delete(e.id);
      }
      return next;
    });
  };

  const exitEmployeeSelectMode = () => {
    setEmployeeSelectMode(false);
    setSelectedEmpIds(new Set());
  };

  const removeSelectedEmployees = () => {
    const ids = [...selectedEmpIds].filter((id) => state.employees.some((e) => e.id === id));
    if (!ids.length) {
      toast.warning('Select employees to remove');
      return;
    }
    const label =
      ids.length === 1
        ? state.employees.find((e) => e.id === ids[0])?.name || '1 employee'
        : `${ids.length} employees`;
    toast.confirm(`Remove ${label} from this rota?`, () => {
      removeEmployees(ids);
      exitEmployeeSelectMode();
      closeEmpMenu();
      if (viewShiftsEmpId && ids.includes(viewShiftsEmpId)) setViewShiftsOpen(false);
      if (previewEmpId && ids.includes(previewEmpId)) setPreviewEmpId(null);
      if (ratePreviewEmpId && ids.includes(ratePreviewEmpId)) setRatePreviewEmpId(null);
      toast.snack(ids.length === 1 ? 'Employee removed from rota' : `${ids.length} employees removed from rota`);
    }, { label: 'Remove' });
  };

  const [dragEmpId, setDragEmpId] = useState<string | null>(null);
  const [rowDragId, setRowDragId] = useState<string | null>(null);
  const [rowDropId, setRowDropId] = useState<string | null>(null);
  const [dropDayKey, setDropDayKey] = useState<string | null>(null);
  const [dropEmpId, setDropEmpId] = useState<string | null>(null);
  const [draggingShift, setDraggingShift] = useState(false);

  const onDragStart = (e: React.DragEvent, empId: string) => {
    e.dataTransfer.setData('text/plain', empId);
    e.dataTransfer.setData('application/x-rota-drag', JSON.stringify({ type: 'employee', empId }));
    e.dataTransfer.effectAllowed = 'copy';
    setDragEmpId(empId);
  };

  const onRowReorderDragStart = (e: React.DragEvent, empId: string) => {
    e.stopPropagation();
    e.dataTransfer.setData('application/x-rota-row-reorder', empId);
    e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'row-reorder', empId }));
    e.dataTransfer.effectAllowed = 'move';
    setRowDragId(empId);
    setRowDropId(null);
    closeEmpMenu();
    closeShiftMenu();
  };

  const onRowReorderDragOver = (e: React.DragEvent, empId: string) => {
    if (!e.dataTransfer.types.includes('application/x-rota-row-reorder') && rowDragId == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (rowDropId !== empId) setRowDropId(empId);
  };

  const onRowReorderDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const fromId =
      e.dataTransfer.getData('application/x-rota-row-reorder') ||
      rowDragId ||
      '';
    setRowDragId(null);
    setRowDropId(null);
    if (!fromId || fromId === targetId) return;
    const ids = state.employees.map((emp) => emp.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(to, 0, fromId);
    reorderEmployees(next);
  };

  const onShiftDragStart = (e: React.DragEvent, empId: string, dk: string, idx: number) => {
    e.stopPropagation();
    const payload = JSON.stringify({ type: 'shift', empId, dk, idx });
    e.dataTransfer.setData('application/x-rota-drag', payload);
    e.dataTransfer.setData('text/plain', payload);
    e.dataTransfer.effectAllowed = 'move';
    setDragEmpId(null);
    setRowDragId(null);
    setDraggingShift(true);
    setDropDayKey(null);
    setDropEmpId(null);
  };

  const onDragEnd = () => {
    setDragEmpId(null);
    setRowDragId(null);
    setRowDropId(null);
    setDraggingShift(false);
    setDropDayKey(null);
    setDropEmpId(null);
  };

  const onDayDragOver = (e: React.DragEvent, dk: string, rowEmpId?: string) => {
    if (e.dataTransfer.types.includes('application/x-rota-row-reorder')) return;
    e.preventDefault();
    const raw = e.dataTransfer.types.includes('application/x-rota-drag') || e.dataTransfer.types.includes('text/plain');
    e.dataTransfer.dropEffect = raw ? 'move' : 'copy';
    if (dropDayKey !== dk) setDropDayKey(dk);
    const nextEmp = rowEmpId ?? null;
    if (dropEmpId !== nextEmp) setDropEmpId(nextEmp);
  };

  const clearDropHighlight = () => {
    setDropDayKey(null);
    setDropEmpId(null);
  };

  const parseDragPayload = (e: React.DragEvent): { type: 'employee'; empId: string } | { type: 'shift'; empId: string; dk: string; idx: number } | null => {
    const typed = e.dataTransfer.getData('application/x-rota-drag') || e.dataTransfer.getData('text/plain');
    if (!typed) return null;
    try {
      const parsed = JSON.parse(typed);
      if (parsed?.type === 'shift' && parsed.empId && parsed.dk != null && typeof parsed.idx === 'number') {
        return { type: 'shift', empId: String(parsed.empId), dk: String(parsed.dk), idx: parsed.idx };
      }
      if (parsed?.type === 'employee' && parsed.empId) {
        return { type: 'employee', empId: String(parsed.empId) };
      }
    } catch {
      // legacy plain employee id
      if (typed && !typed.startsWith('{')) return { type: 'employee', empId: typed };
    }
    return null;
  };

  const onDropDay = (e: React.DragEvent, dk: string, rowEmpId?: string) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = parseDragPayload(e);
    setDragEmpId(null);
    setDraggingShift(false);
    clearDropHighlight();
    if (!payload) return;
    if (payload.type === 'employee') {
      openAddShift(dk, payload.empId);
      return;
    }
    // Move timeslot to this day (same employee, or the row employee in table view)
    const destEmp = rowEmpId || payload.empId;
    if (payload.dk === dk && payload.empId === destEmp) return;
    moveShiftToDay(payload.empId, payload.dk, payload.idx, dk, destEmp);
    toast.snack('Shift moved');
  };

  /**
   * Opens the shift menu at the pointer. Anchoring to the tile put the menu far
   * from the click on wide tiles, so we use the cursor position instead.
   */
  const openShiftMenuAt = (
    e: React.MouseEvent<HTMLElement>,
    empId: string,
    dk: string,
    idx: number,
    shiftsBelow: number
  ) => {
    const rect = pointerRect(e, e.currentTarget);
    closeEmpMenu();
    setShiftMenu({ empId, dk, idx });
    setShiftMenuAnchor(placeMenu(rect, 220, SHIFT_MENU_H, shiftsBelow > 0));
  };

  const toggleShiftMenu = (e: React.MouseEvent<HTMLButtonElement>, empId: string, dk: string, idx: number, shiftsBelow: number) => {
    const open = shiftMenu?.empId === empId && shiftMenu?.dk === dk && shiftMenu?.idx === idx;
    if (open) {
      closeShiftMenu();
      return;
    }
    openShiftMenuAt(e, empId, dk, idx, shiftsBelow);
  };

  const toggleEmpMenu = (e: React.MouseEvent<HTMLButtonElement>, empId: string) => {
    const open = empMenu === empId;
    if (open) {
      closeEmpMenu();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    closeShiftMenu();
    setEmpMenu(empId);
    setEmpMenuAnchor(placeMenu(rect, 256, EMP_MENU_H, false));
  };

  const weekdayTargets = () =>
    new Set(state.days.filter((d) => {
      const x = new Date(d + 'T12:00:00').getDay();
      return x >= 1 && x <= 5;
    }));
  const weekendTargets = () =>
    new Set(state.days.filter((d) => {
      const x = new Date(d + 'T12:00:00').getDay();
      return x === 0 || x === 6;
    }));

  if (planLoading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 px-4 py-16 text-muted-foreground">
        <Loader2 className="size-5 animate-spin" />
        Loading rota…
      </div>
    );
  }

  if (!state.days.length) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-12 text-center">
        <p className="text-muted-foreground">No rota loaded yet.</p>
        <Button asChild>
          <Link href="/rota/create">Create a rota</Link>
        </Button>
      </div>
    );
  }

  const heading = (
    <div className="rota-density @container flex min-w-0 flex-1 items-center gap-2">
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        type="button"
        onClick={() => router.push('/rota')}
        title="Back to rotas"
        aria-label="Back to rotas"
      >
        <ArrowLeft className="size-4" />
      </Button>
      <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1">
            {canEditRota ? (
              <button
                type="button"
                className="min-w-0 truncate text-left text-base leading-6 font-bold hover:underline decoration-muted-foreground/40 underline-offset-4"
                onClick={() => setDetailsOpen(true)}
                title="Edit rota name and dates"
                aria-label="Edit rota name and dates"
              >
                {state.rotaName || 'Untitled rota'}
              </button>
            ) : (
              <h1 className="min-w-0 truncate text-base leading-6 font-bold">
                {state.rotaName || 'Untitled rota'}
              </h1>
            )}
            {canEditRota ? (
              <button
                type="button"
                className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted"
                onClick={() => setDetailsOpen(true)}
                title="Edit rota name and dates"
                aria-label="Edit rota name and dates"
              >
                <Pencil className="size-3.5" />
              </button>
            ) : null}
          </div>
        <p className="truncate text-xs leading-4 text-muted-foreground" title={meta}>
          {meta}
        </p>
      </div>
      <Button
        variant={showAi ? 'secondary' : 'outline'}
        size="sm"
        type="button"
        className="shrink-0"
        onClick={() => {
          setAiOpened(true);
          setShowAi((v) => !v);
        }}
        aria-pressed={showAi}
        title={showAi ? 'Hide AI' : 'AI Rota'}
      >
        <Sparkles className="size-3.5" />
        <span className="sr-only @min-[560px]:not-sr-only">{showAi ? 'Hide AI' : 'AI Rota'}</span>
      </Button>
      {canEditRota ? (
        <Button variant="outline" size="sm" className="relative shrink-0" asChild>
          <Link href="/rota/overtime-requests" title="Overtime requests">
            <Clock className="size-3.5" />
            <span className="sr-only @min-[560px]:not-sr-only">Overtime</span>
            {otReqCount > 0 ? (
              <span className="ml-0.5 rounded-full bg-orange-500 px-1.5 text-[10px] font-semibold leading-4 text-white tabular-nums">
                {otReqCount}
              </span>
            ) : null}
          </Link>
        </Button>
      ) : null}
      <Button variant="outline" size="sm" className="shrink-0" asChild>
        <Link href="/rota/attendance-report" title="Attendance report">
          <ClipboardList className="size-3.5" />
          <span className="sr-only @min-[560px]:not-sr-only">Attendance report</span>
        </Link>
      </Button>
    </div>
  );

  /** A shift already on this rota that the proposed one would overlap, as text, or null. */
  const aiRotaClash = (empId: string, dk: string, start: string, end: string): string | null => {
    const span = (d: string, s: string, e: string) => {
      const base = parseDateKey(d).getTime() / 60000;
      const a = base + timeMins(s);
      let b = base + timeMins(e);
      if (b <= a) b += 24 * 60;
      return [a, b] as const;
    };
    const [a, b] = span(dk, start, end);
    const prev = dateKey(addDays(parseDateKey(dk), -1));
    for (const d of [prev, dk]) {
      for (const sh of state.shifts[empId]?.[d] || []) {
        if (!sh.start || !sh.end) continue;
        const [c, e] = span(d, sh.start, sh.end);
        if (a < e && c < b) return `Already on this rota ${sh.start}–${sh.end}${sh.site ? ` at ${sh.site}` : ''}`;
      }
    }
    return null;
  };

  /** New staff named in an AI Rota request: a name is enough, the rest is filled in under Staff. */
  const createStaffByName = async (name: string) => {
    const made = await api.guards.createByName(name);
    const [emp] = guardsToEmployees([made]);
    createdStaffRef.current.set(emp.id, emp);
    addEmployeeRecords([emp]);
    void queryClient.invalidateQueries({ queryKey: ['guards'] });
    return { id: made.id, name: made.full_name };
  };

  /** Put the AI Rota rows on this rota as draft shifts, adding missing staff rows first. */
  const applyAiRows = (rows: RotaAiApplyRow[], opts: RotaAiOptions) => {
    const onRota = new Set(state.employees.map((e) => e.id));
    // Staff created a moment ago are not in this render's pool yet.
    const inPool = new Set([...pool.map((p) => p.id), ...createdStaffRef.current.keys()]);
    const rowId = (r: RotaAiApplyRow) => (r.vacant ? OPEN_EMP_ID : String(r.guard_id));
    const missing = [...new Set(rows.map(rowId))].filter((id) => !onRota.has(id));
    const usable = rows.filter((r) => {
      const id = rowId(r);
      if (!state.days.includes(r.date)) return false;
      if (r.vacant) return true;
      return onRota.has(id) || (opts.addMissingStaff && inPool.has(id));
    });
    if (!usable.length) return { added: 0, skipped: rows.length };
    beginUndoAction(`AI Rota: ${usable.length} shift${usable.length === 1 ? '' : 's'}`);
    if (opts.addMissingStaff && missing.length) addEmployeesById(missing.filter((id) => inPool.has(id)));
    if (missing.includes(OPEN_EMP_ID) && usable.some((r) => r.vacant)) addOpenShiftsRow();
    for (const r of usable) {
      addShift(rowId(r), r.date, {
        start: r.shift_start,
        end: r.shift_end,
        site: r.site_name || '',
        notes: '',
        breakH: 0,
        breakM: 0,
        color: r.site_color || SHIFT_COLOR_OPTS[0],
        label: '',
        shiftType: classifyShiftType(r.shift_start, r.shift_end),
      });
    }
    return { added: usable.length, skipped: rows.length - usable.length };
  };

  /** Icon only until the toolbar is wide enough to spell the actions out on one line. */
  const toolLabel = 'sr-only @min-[1060px]:not-sr-only';
  const hasMoreMenu = canUnpublishRota || canEditRota;

  return (
    <div className="rota-density flex min-h-0 w-full min-w-0 max-w-none flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto sm:overflow-hidden px-2 py-2 sm:px-3">
      {headerSlot ? createPortal(heading, headerSlot) : null}
      <div className={cn('flex shrink-0', headerSlot && 'xl:hidden')}>{heading}</div>

      {/* Hidden, not removed, so a request being read or reviewed is still there on return. */}
      {aiOpened ? (
        <div className={cn('shrink-0', !showAi && 'hidden')}>
          <RotaAiAssistant
            key={rotaPlanId ?? 'new'}
            canCreateStaff={canCreateStaff}
            onCreateStaff={createStaffByName}
            planId={rotaPlanId}
            rotaDays={state.days.length ? [state.days[0], state.days[state.days.length - 1]] : []}
            staff={pool.map((p) => ({ id: p.id, name: p.name }))}
            sites={allSites.map((s) => ({ id: s.id, name: s.name, color: s.color }))}
            rotaClash={aiRotaClash}
            onApply={applyAiRows}
            onClose={() => setShowAi(false)}
          />
        </div>
      ) : null}

      {canEditRota && shiftCount === 0 && state.employees.length > 0 && (
        <div className="rounded-md border border-amber-500/40 bg-amber-50/50 dark:bg-amber-950/20 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          This rota has staff but no shifts yet. Click <strong>+</strong> in a day cell to add a shift, then click <strong>Publish</strong> to save to Assignments.
        </div>
      )}

      <div className="@container shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 @min-[1780px]:flex-nowrap">
          {canEditRota && (
            <Button size="sm" type="button" className="shrink-0" onClick={() => setPickOpen(true)}>
              <UserPlus className="size-3.5" />
              Add Staff
            </Button>
          )}
          <div className="flex shrink-0 rounded-md border bg-muted/40 p-px">
            {(['table', 'timeline'] as const).map((v) => (
              <Button
                key={v}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={state.rotaView === v}
                className={cn(
                  'h-7 px-2.5 text-xs capitalize',
                  state.rotaView === v && 'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary'
                )}
                onClick={() => setRotaView(v)}
              >
                {v}
              </Button>
            ))}
          </div>
          <div className="flex shrink-0 gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              type="button"
              onClick={() => void goToPlan(prevPlan, 'prev')}
              disabled={!prevPlan || !!switchingPlan}
              title={prevPlan ? `Previous rota: ${planRangeLabel(prevPlan)}` : 'No earlier rota'}
              aria-label="View previous rota"
            >
              {switchingPlan === 'prev' ? <Loader2 className="size-4 animate-spin" /> : <ChevronLeft className="size-4" />}
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              type="button"
              onClick={() => void goToPlan(nextPlan, 'next')}
              disabled={!nextPlan || !!switchingPlan}
              title={nextPlan ? `Next rota: ${planRangeLabel(nextPlan)}` : 'No later rota'}
              aria-label="View next rota"
            >
              {switchingPlan === 'next' ? <Loader2 className="size-4 animate-spin" /> : <ChevronRight className="size-4" />}
            </Button>
          </div>
          {canEditRota && (
            <>
              <Button variant="outline" size="sm" type="button" className="shrink-0" onClick={openDaysEditor} title="Add days">
                <CalendarPlus className="size-3.5" />
                <span className={toolLabel}>Add days</span>
              </Button>
              <Button variant="outline" size="sm" type="button" className="shrink-0" onClick={openReorder} title="Reorder employees">
                <ArrowUpDown className="size-3.5" />
                <span className={toolLabel}>Reorder</span>
              </Button>
            </>
          )}
          {canAddBookings ? (
            <Button
              variant={waitingBookings.length ? 'secondary' : 'outline'}
              size="sm"
              type="button"
              className="shrink-0"
              onClick={() => {
                void refetchBookings();
                setBookingsOpen(true);
              }}
              title={
                waitingBookings.length
                  ? `${waitingBookings.length} upcoming booking${waitingBookings.length === 1 ? '' : 's'} waiting from this rota's start to a month ahead`
                  : 'Upcoming bookings: none waiting in the month ahead'
              }
            >
              <CalendarClock className="size-3.5" />
              <span className={toolLabel}>Upcoming Bookings</span>
              <span className="tabular-nums">({waitingBookings.length})</span>
            </Button>
          ) : null}
          {canExportRota ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  className="shrink-0"
                  disabled={!state.days.length || exporting}
                  title="Export rota"
                >
                  {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                  <span className={toolLabel}>Export</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={exportRotaCsv}>
                  <FileSpreadsheet /> CSV spreadsheet
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportRotaPdf()} disabled={exporting}>
                  <Download /> PDF (shareable)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {canEditRota && (
            <Button
              variant="outline"
              size="sm"
              type="button"
              className="shrink-0"
              disabled={!canUndo}
              title={canUndo ? 'Undo last rota action' : 'Nothing to undo'}
              onClick={() => {
                void undoLastAction().then((ok) => {
                  if (ok) toast.snack('Undone');
                });
              }}
            >
              <Undo2 className="size-3.5" />
              <span className={toolLabel}>Undo</span>
            </Button>
          )}
          <Button
            size="sm"
            variant={mobileFiltersOpen || activeFilterCount > 0 ? 'secondary' : 'outline'}
            type="button"
            className="sm:hidden"
            aria-expanded={mobileFiltersOpen}
            onClick={() => setMobileFiltersOpen((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </Button>
          {/* Filters share the row only when every label still fits; otherwise they take a second row. */}
          <div
            className={cn(
              'order-last grid w-full grid-cols-2 gap-1.5 sm:flex @min-[1780px]:order-none @min-[1780px]:w-auto @min-[1780px]:min-w-0 @min-[1780px]:flex-1 @min-[1780px]:justify-end',
              !mobileFiltersOpen && 'max-sm:hidden'
            )}
          >
            <select
              className={cn(filterCls, statusFilter !== 'all' && FILTER_ACTIVE_CLS)}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | AttStatus)}
              aria-label="Attendance status"
              title="Attendance status"
            >
              <option value="all">All status</option>
              {statusOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {siteOptions.length > 0 ? (
            <select
              className={cn(filterCls, siteFilter !== 'all' && FILTER_ACTIVE_CLS)}
              value={siteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              aria-label="Site"
              title="Site"
            >
              <option value="all">All sites</option>
              {siteOptions.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
            ) : null}
            {jobTitleOptions.length > 0 ? (
            <select
              className={cn(filterCls, jobTitleFilter !== 'all' && FILTER_ACTIVE_CLS)}
              value={jobTitleFilter}
              onChange={(e) => setJobTitleFilter(e.target.value)}
              aria-label="Job title"
              title="Job title"
            >
              <option value="all">All jobs</option>
              {jobTitleOptions.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
            ) : null}
            {contractorOptions.length > 0 ? (
            <select
              className={cn(filterCls, contractorFilter !== 'all' && FILTER_ACTIVE_CLS)}
              value={contractorFilter}
              onChange={(e) => setContractorFilter(e.target.value)}
              aria-label="Contractor"
              title="Contractor"
            >
              <option value="all">All contractors</option>
              {contractorOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            ) : null}
            {subContractorOptions.length > 0 ? (
            <select
              className={cn(filterCls, subContractorFilter !== 'all' && FILTER_ACTIVE_CLS)}
              value={subContractorFilter}
              onChange={(e) => setSubContractorFilter(e.target.value)}
              aria-label="Sub-contractor"
              title="Sub-contractor"
            >
              <option value="all">All sub-contractors</option>
              {subContractorOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            ) : null}
            {typeOptions.length > 0 ? (
            <select
              className={cn(filterCls, typeFilter !== 'all' && FILTER_ACTIVE_CLS)}
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | ShiftType)}
              aria-label="Shift period"
              title="Shift period"
            >
              <option value="all">All shifts</option>
              {typeOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label.charAt(0) + o.label.slice(1).toLowerCase()}
                </option>
              ))}
            </select>
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 @min-[1780px]:ml-0">
            {canPublishRota ? (
              <Button size="sm" type="button" onClick={publish} disabled={publishing || unpublishing} title="Publish the whole rota">
                {publishing ? 'Publishing…' : 'Publish'}
              </Button>
            ) : null}
            {hasMoreMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon-sm" type="button" title="More options" aria-label="More options">
                    {unpublishing ? <Loader2 className="size-4 animate-spin" /> : <MoreHorizontal className="size-4" />}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {canEditRota ? (
                    <DropdownMenuItem
                      disabled={!employeeSelectMode && rows.length === 0}
                      onSelect={() => (employeeSelectMode ? exitEmployeeSelectMode() : setEmployeeSelectMode(true))}
                    >
                      <ListChecks /> {employeeSelectMode ? 'Cancel selection' : 'Select employees'}
                    </DropdownMenuItem>
                  ) : null}
                  {canUnpublishRota ? (
                    <DropdownMenuItem
                      disabled={unpublishing || publishing || publishedGuardIds.size === 0}
                      onSelect={unpublishAll}
                    >
                      <Undo2 /> Unpublish whole rota
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>
      </div>

      {/* Only takes up space while a selection or a filter is in use. */}
      {(canEditRota && employeeSelectMode) || activeFilterCount > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
          {canEditRota && employeeSelectMode ? (
            <>
              <span className="font-medium">{selectedEmpIds.size} selected</span>
              <Button variant="outline" size="xs" type="button" onClick={exitEmployeeSelectMode}>
                Cancel selection
              </Button>
              {selectedEmpIds.size > 0 ? (
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  className="border-destructive/40 text-destructive hover:bg-destructive/10"
                  onClick={removeSelectedEmployees}
                >
                  <Trash2 />
                  Remove selected ({selectedEmpIds.size})
                </Button>
              ) : null}
            </>
          ) : null}
          {activeFilterCount > 0 ? (
            <>
              {/* Totals are a property of the rota, not of the filter, so they keep
                  counting every shift — say so rather than let the numbers look wrong. */}
              <span className="text-muted-foreground">
                {rows.length} of {state.employees.length} staff · totals cover the whole rota
              </span>
              <Button size="xs" variant="outline" type="button" onClick={clearFilters}>
                Clear filters ({activeFilterCount})
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {state.rotaView === 'table' && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card max-sm:h-[78svh] max-sm:flex-none">
          {daysOpen ? (
            <div className="flex shrink-0 flex-wrap items-center gap-3 border-b bg-muted/40 px-3 py-2 text-xs">
              <span className="font-medium">Day length preview</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-emerald-500" /> Adding
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-red-500" /> Removing
              </span>
              <span className="text-muted-foreground">Changes apply when you click Done</span>
            </div>
          ) : null}
          <div
            className="rota-grid-scroll min-h-[min(50vh,420px)] flex-1 sm:min-h-[min(60vh,520px)] lg:min-h-0"
            ref={menuRef}
          >
          <table
            className="rota-grid-table w-full table-fixed border-separate border-spacing-0 text-sm"
            style={{
              // Widths come from CSS vars so the mobile media query can shrink the
              // whole grid in one place and keep min-width in step with the columns.
              minWidth: `calc(${COL_VAR.emp} + ${tableDays.length} * ${COL_VAR.day} + ${COL_VAR.hours}${
                showPayable ? ` + ${COL_VAR.pay} + ${COL_VAR.charge}` : ''
              } + ${COL_VAR.publish})`,
              width: '100%',
            }}
          >
            <colgroup>
              <col style={{ width: COL_VAR.emp, minWidth: COL_VAR.emp }} />
              {/* No width: the table's min-width keeps days readable and they share the rest. */}
              {tableDays.map((dk) => (
                <col key={dk} />
              ))}
              <col style={{ width: COL_VAR.hours, minWidth: COL_VAR.hours }} />
              {showPayable ? <col style={{ width: COL_VAR.pay, minWidth: COL_VAR.pay }} /> : null}
              {showPayable ? <col style={{ width: COL_VAR.charge, minWidth: COL_VAR.charge }} /> : null}
              <col style={{ width: COL_VAR.publish, minWidth: COL_VAR.publish }} />
            </colgroup>
            <thead>
              <tr>
                <th
                  className="rota-sticky-emp rota-corner-header sticky top-0 left-0 z-[70] px-2 py-1.5 text-left align-middle border-b border-r shadow-[2px_2px_8px_-2px_rgba(0,0,0,0.2)] overflow-hidden isolate"
                  style={{ ...ROTA_STICKY_EMP_BG }}
                >
                  <div className="flex items-center justify-start gap-1.5 min-w-0 w-full">
                    {employeeSelectMode ? (
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 rounded border-input"
                        checked={allVisibleSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected;
                        }}
                        onChange={(e) => toggleSelectAllVisible(e.target.checked)}
                        aria-label="Select all visible employees"
                        title="Select all"
                        disabled={rows.length === 0}
                      />
                    ) : null}
                    <Input
                      placeholder={`Search ${state.employees.length} staff…`}
                      value={empFilter}
                      onChange={(e) => setEmpFilter(e.target.value)}
                      className="h-8 min-w-0 flex-1 px-2 text-left text-xs font-normal md:text-xs"
                      aria-label="Search shifts by staff name"
                    />
                    {/* Kept to one line so the header row stays slim; the how-to lives in the tooltip. */}
                    <button
                      type="button"
                      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 max-sm:hidden"
                      onClick={openReorder}
                      title="Employee custom order. You can also drag the ⋮⋮ handle on a row. Publish each staff member in the Status column."
                      aria-label="Employee custom order"
                    >
                      <ArrowUpDown className="size-4" />
                    </button>
                  </div>
                </th>
                {tableDays.map((dk, dayIdx) => {
                  const mark = dayEditMark(dayIdx);
                  const dayParts = fmtRotaDayParts(dk);
                  return (
                  <th
                    key={dk}
                    data-rota-day-idx={dayIdx}
                    className={cn(
                      'sticky top-0 z-30 p-1.5 text-center text-[13px] font-extrabold border-l border-b overflow-hidden shadow-[0_2px_4px_-2px_rgba(0,0,0,0.1)]',
                      mark === 'adding' && 'bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100',
                      mark === 'removing' && 'bg-red-100 text-red-900 line-through dark:bg-red-950 dark:text-red-100',
                      !mark && 'rota-day-header'
                    )}
                    style={{ backgroundClip: 'padding-box' }}
                    title={
                      mark === 'adding'
                        ? 'Will be added'
                        : mark === 'removing'
                          ? 'Will be removed'
                          : `${dayParts.weekday} ${dayParts.date}`
                    }
                  >
                    <div className="flex flex-col items-center gap-0.5 leading-tight">
                      <span className="block whitespace-nowrap">{dayParts.weekday}</span>
                      <span className="block whitespace-nowrap text-[11px] font-bold tabular-nums tracking-tight">
                        {dayParts.date}
                      </span>
                      {!mark && activeFilterCount > 0 && (bookedByDay[dk] ?? 0) > 0 ? (
                        <span
                          className="mt-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary whitespace-nowrap"
                          title="Staff booked on this day that match the current filters"
                        >
                          {bookedByDay[dk]} staff booked
                        </span>
                      ) : null}
                      {mark === 'adding' ? <span className="text-[9px] font-semibold no-underline tracking-wide">ADD</span> : null}
                      {mark === 'removing' ? <span className="text-[9px] font-semibold no-underline tracking-wide">REMOVE</span> : null}
                      {!mark && dayHasConflict.has(dk) ? (
                        <AlertTriangle className="size-3.5 text-amber-600 dark:text-amber-400" aria-label="Shift conflicts on this day" />
                      ) : null}
                    </div>
                  </th>
                  );
                })}
                <th
                  className="rota-sticky-hours sticky top-0 z-[60] p-1 text-center text-[11px] border-l border-b align-middle shadow-[0_2px_4px_-2px_rgba(0,0,0,0.1),-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-hidden isolate"
                  style={{ right: `calc(${COL_VAR.publish}${showPayable ? ` + ${COL_VAR.pay} + ${COL_VAR.charge}` : ''})`, ...ROTA_STICKY_HOURS_BG }}
                >
                  <div className="font-semibold leading-tight">Total hours</div>
                  {/* Display only: pay and saved hours always take unpaid breaks off. */}
                  <button
                    type="button"
                    onClick={() => setShowHoursWithoutBreak(!showHoursWithoutBreak)}
                    aria-pressed={showHoursWithoutBreak}
                    title={
                      showHoursWithoutBreak
                        ? 'Showing full shift hours (breaks not deducted). Click to deduct breaks.'
                        : 'Showing hours with breaks deducted. Click to show hours without break.'
                    }
                    className={`mt-0.5 w-full rounded border px-0 py-0.5 text-[9px] font-medium tracking-tight whitespace-nowrap leading-tight transition-colors ${
                      showHoursWithoutBreak
                        ? 'border-orange-500 bg-orange-500 text-white'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {showHoursWithoutBreak ? 'Incl. breaks' : 'Excl. breaks'}
                  </button>
                </th>
                {showPayable ? (
                  <th
                    className="rota-sticky-pay sticky top-0 z-[60] p-1 text-center text-[11px] border-l border-b align-middle shadow-[0_2px_4px_-2px_rgba(0,0,0,0.1),-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-visible isolate"
                    style={{ right: `calc(${COL_VAR.publish} + ${COL_VAR.charge})`, ...ROTA_STICKY_PAY_BG }}
                  >
                    <div className="font-semibold leading-tight">Payable</div>
                  </th>
                ) : null}
                {showPayable ? (
                  <th
                    className="rota-sticky-pay sticky top-0 z-[60] p-1 text-center text-[11px] border-l border-b align-middle shadow-[0_2px_4px_-2px_rgba(0,0,0,0.1),-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-visible isolate"
                    style={{ right: `${COL_VAR.publish}`, ...ROTA_STICKY_PAY_BG }}
                  >
                    <div className="leading-tight font-semibold tracking-tight">Chargeable</div>
                  </th>
                ) : null}
                <th
                  className="rota-sticky-publish sticky top-0 right-0 z-[60] p-1.5 text-center text-[11px] border-l border-b align-middle shadow-[0_2px_4px_-2px_rgba(0,0,0,0.1),-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-hidden isolate"
                  style={{ ...ROTA_STICKY_PUBLISH_BG }}
                >
                  <div className="font-semibold leading-tight">Status</div>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((emp) => (
                <tr
                  key={emp.id}
                  className={cn(
                    'border-b border-border/60',
                    employeeSelectMode && selectedEmpIds.has(emp.id) && 'bg-muted',
                    (empHasConflict(emp.id) || emp.rotaPending) && 'bg-amber-50 dark:bg-amber-950',
                    rowDragId === emp.id && 'opacity-50',
                    rowDropId === emp.id && rowDragId && rowDragId !== emp.id && 'ring-2 ring-inset ring-primary/70'
                  )}
                  onDragOver={(e) => onRowReorderDragOver(e, emp.id)}
                  onDrop={(e) => onRowReorderDrop(e, emp.id)}
                >
                  <td
                    className={cn(
                      'rota-sticky-emp sticky left-0 z-50 px-1.5 py-1 align-middle border-r border-b shadow-[2px_0_8px_-2px_rgba(0,0,0,0.18)] isolate',
                      emp.rotaPending && 'border-amber-500',
                      // Published marker lives on the sticky name cell so it stays
                      // visible however far the grid is scrolled sideways.
                      isEmployeePublished(emp.id) &&
                        'border-l-[3px] border-l-emerald-500 dark:border-l-emerald-400'
                    )}
                    style={
                      {
                        ['--rota-emp-cell-bg' as string]:
                          employeeSelectMode && selectedEmpIds.has(emp.id)
                            ? 'var(--muted)'
                            : empHasConflict(emp.id) || emp.rotaPending
                              ? 'var(--rota-emp-conflict-bg)'
                              : 'var(--rota-emp-bg)',
                        backgroundClip: 'padding-box',
                        isolation: 'isolate',
                      } as CSSProperties
                    }
                  >
                    <div className="flex gap-1 items-center min-w-0">
                      <button
                        type="button"
                        draggable
                        onDragStart={(e) => onRowReorderDragStart(e, emp.id)}
                        onDragEnd={onDragEnd}
                        className="shrink-0 rounded py-0.5 text-muted-foreground hover:text-foreground hover:bg-muted cursor-grab active:cursor-grabbing max-sm:hidden"
                        aria-label={`Drag to reorder ${emp.name}`}
                        title="Drag to reorder"
                      >
                        <GripVertical className="size-4" />
                      </button>
                      {employeeSelectMode ? (
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 rounded border-input"
                          checked={selectedEmpIds.has(emp.id)}
                          onChange={(e) => toggleEmpSelected(emp.id, e.target.checked)}
                          aria-label={`Select ${emp.name}`}
                        />
                      ) : null}
                      <div className="flex-1 min-w-0">
                        <button
                          type="button"
                          className={cn(
                            'flex items-center gap-1.5 text-left w-full min-w-0 rounded-md hover:bg-muted/60 py-1',
                            emp.rotaPending && 'border border-amber-500 bg-amber-50 dark:bg-amber-950'
                          )}
                          onClick={(e) => toggleEmpMenu(e, emp.id)}
                        >
                          <EmployeeAvatar emp={emp} className="size-8 text-[11px] shrink-0 max-sm:hidden" />
                          <span className="min-w-0 flex-1">
                            {/* Block (not flex) so a long name wraps across lines and the
                                warning icon flows inline after it rather than squashing it. */}
                            <span className="text-[12px] font-bold block break-words whitespace-normal leading-tight">
                              {emp.name}
                              {empHasConflict(emp.id) || emp.rotaPending ? (
                                <AlertTriangle
                                  className="inline size-3.5 ml-1 -mt-0.5 align-middle text-amber-600 dark:text-amber-400"
                                  aria-label={emp.rotaPending ? 'Rota pending' : 'Has shift conflicts'}
                                />
                              ) : null}
                            </span>
                            <span className="text-[11px] text-muted-foreground block break-words leading-tight">{emp.role}</span>
                            {emp.rotaPending ? (
                              <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">Pending</span>
                            ) : null}
                          </span>
                          <MoreHorizontal className="size-3.5 shrink-0 text-muted-foreground max-sm:hidden" />
                        </button>
                      </div>
                    </div>
                  </td>
                  {tableDays.map((dk, dayIdx) => {
                    const mark = dayEditMark(dayIdx);
                    const list = mark === 'adding' ? [] : state.shifts[emp.id]?.[dk] || [];
                    const showCell =
                      !shiftFiltersActive || list.some((sh, idx) => shiftMatchesFilters(emp.id, dk, idx, sh));
                    if (shiftFiltersActive && list.length > 0 && !showCell) {
                      return (
                        <td
                          key={dk}
                          className={cn(
                            'relative z-0 align-top p-1 border-l border-b border-border overflow-hidden',
                            mark === 'removing' ? 'bg-red-50 dark:bg-red-950/40 opacity-60' : 'bg-card'
                          )}
                        />
                      );
                    }
                    return (
                      <td
                        key={dk}
                        className={cn(
                          'relative z-0 h-px align-middle p-1 border-l border-b border-border overflow-hidden transition-colors',
                          mark === 'adding' && 'bg-emerald-50 dark:bg-emerald-950/40 ring-1 ring-inset ring-emerald-400/50',
                          mark === 'removing' && 'bg-red-50 dark:bg-red-950/40 opacity-55',
                          // The grid's centre is white: shift cards, their colour bars and
                          // the sticky bands around them all need to read against it.
                          !mark && 'bg-card',
                          !mark &&
                            list.some((_, idx) => (shiftConflicts.get(shiftConflictKey(emp.id, dk, idx)) || []).length > 0) &&
                            'bg-amber-50 dark:bg-amber-950',
                          !mark &&
                            draggingShift &&
                            dropDayKey === dk &&
                            dropEmpId === emp.id &&
                            'bg-primary/15 ring-2 ring-inset ring-primary/70'
                        )}
                        onDragOver={mark ? undefined : (e) => onDayDragOver(e, dk, emp.id)}
                        onDragLeave={
                          mark
                            ? undefined
                            : (e) => {
                                if (!e.currentTarget.contains(e.relatedTarget as Node)) clearDropHighlight();
                              }
                        }
                        onDrop={mark ? undefined : (e) => onDropDay(e, dk, emp.id)}
                      >
                        {/* min-height, not height: Safari resolves a % height in an h-px cell to 1px,
                            so the row never grew to fit its shifts and long shifts were cut off
                            (seen on monthly rotas). Chrome still stretches it to the row. */}
                        <div className="flex min-h-[max(100%,2.5rem)] min-w-0 flex-col gap-0.5">
                          {shiftsInTimeOrder(list).map(({ shift: sh, idx }) => {
                            const att = state.attendance[attKey(emp.id, dk, idx)];
                            const attStatus = att ? normalizeAttStatus(att.status) : null;
                            const attMissing = emp.id !== OPEN_EMP_ID && isAttendanceMissing(dk, sh, att);
                            if (!shiftMatchesFilters(emp.id, dk, idx, sh)) return null;
                            const menuOpen = shiftMenu?.empId === emp.id && shiftMenu?.dk === dk && shiftMenu.idx === idx;
                            const conflicts = shiftConflicts.get(shiftConflictKey(emp.id, dk, idx)) || [];
                            const tip = [
                              sh.start && sh.end ? `${sh.start} – ${sh.end}` : '',
                              sh.site,
                              (sh.notes || '').trim() || (sh.label || '').trim(),
                              att
                                ? attendanceStatusLine({
                                    status: att.status,
                                    cancelReason: att.cancelReason,
                                    lateMinutes:
                                      normalizeAttStatus(att.status) === 'late' ? att.lateMinutes : 0,
                                  })
                                : '',
                              attMissing ? 'Attendance not marked — this shift has already started' : '',
                              conflicts.length
                                ? `${conflicts.length} shift conflict${conflicts.length === 1 ? '' : 's'}`
                                : '',
                            ]
                              .filter(Boolean)
                              .join('\n');
                            return (
                            <div key={idx} className="min-w-0">
                              <button
                                type="button"
                                draggable={!mark && canEditRota}
                                onDragStart={mark || !canEditRota ? undefined : (e) => onShiftDragStart(e, emp.id, dk, idx)}
                                onDragEnd={mark || !canEditRota ? undefined : onDragEnd}
                                className={cn(
                                  'w-full max-w-full min-w-0 overflow-hidden rounded border border-border bg-card p-1 pt-0.5 text-left text-[10px] leading-tight shadow-sm relative',
                                  mark ? 'pointer-events-none' : 'hover:bg-muted',
                                  !mark && canEditRota && 'cursor-grab active:cursor-grabbing',
                                  !mark && !canEditRota && 'cursor-default',
                                  menuOpen && 'ring-2 ring-primary/60',
                                  conflicts.length > 0 && 'border-amber-500 bg-amber-50 dark:bg-amber-950',
                                  // Conflicts keep the amber treatment; an unmarked shift gets a
                                  // dashed rose edge so the two are never read as the same problem.
                                  conflicts.length === 0 &&
                                    attMissing &&
                                    'border-dashed border-rose-500 bg-rose-50 dark:bg-rose-950/40'
                                )}
                                onClick={
                                  mark || !canEditRota
                                    ? undefined
                                    : (e) => toggleShiftMenu(e, emp.id, dk, idx, list.length - idx - 1)
                                }
                                onContextMenu={
                                  mark || !canEditRota
                                    ? undefined
                                    : (e) => {
                                        e.preventDefault();
                                        openShiftMenuAt(e, emp.id, dk, idx, list.length - idx - 1);
                                      }
                                }
                                title={tip || (canEditRota ? 'Drag to another day to move this shift' : undefined)}
                              >
                                {/* Red wins over the shift's own colour: a clash is the
                                    one thing that has to be spotted from across the grid.
                                    Otherwise the site colour stands, falling back to the
                                    period hue when the shift has none. */}
                                <div
                                  className="mb-0.5 h-1 rounded-full"
                                  style={{
                                    backgroundColor:
                                      conflicts.length > 0
                                        ? SHIFT_URGENT_COLOR
                                        : shiftSiteBarColor(sh, allSites),
                                  }}
                                />
                                {conflicts.length > 0 ? (
                                  <AlertTriangle className="absolute top-1 right-1 size-3 text-amber-600 dark:text-amber-400" />
                                ) : attMissing ? (
                                  <Clock className="absolute top-1 right-1 size-3 text-rose-600 dark:text-rose-400" />
                                ) : null}
                                <ShiftRotaSections
                                  shift={sh}
                                  attendance={att}
                                  compact
                                  pendingOvertimeMinutes={
                                    otReqByShift.get(`${emp.id}:${dk}:${sh.scheduledStart || sh.start}`)?.requested_minutes
                                  }
                                  onPendingOvertimeClick={(() => {
                                    const r = otReqByShift.get(`${emp.id}:${dk}:${sh.scheduledStart || sh.start}`);
                                    return r ? () => void openOtRequest(r) : undefined;
                                  })()}
                                />
                                {sh.awaitingPublish && publishedGuardIds.size > 0 ? (
                                  <div className="mt-0.5 text-[8px] font-semibold text-sky-700 dark:text-sky-300">
                                    Not published
                                  </div>
                                ) : null}
                                {conflicts.length === 0 && attMissing ? (
                                  <div className="mt-0.5 text-[8px] font-semibold text-rose-700 dark:text-rose-300">
                                    Attendance not marked
                                  </div>
                                ) : null}
                                {conflicts.length > 0 ? (
                                  <div className="mt-0.5 flex items-center gap-0.5 text-[8px] font-semibold text-amber-700 dark:text-amber-300">
                                    <span>
                                      {conflicts.length} conflict{conflicts.length === 1 ? '' : 's'}
                                    </span>
                                  </div>
                                ) : null}
                              </button>
                            </div>
                            );
                          })}
                          {mark === 'removing' ? (
                            <span className="text-[9px] text-center text-red-700 dark:text-red-300 py-2">Removing</span>
                          ) : mark === 'adding' ? (
                            <span className="text-[9px] text-center text-emerald-700 dark:text-emerald-300 py-2">New day</span>
                          ) : canCreateShift ? (
                          // An empty day is one big target; under a shift it is a slim strip
                          // (taller for fingers) so it does not stretch the row.
                          <button
                            type="button"
                            className={cn(
                              'flex w-full items-center justify-center rounded text-muted-foreground/80 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                              list.length ? 'h-3 shrink-0 pointer-coarse:h-7' : 'min-h-10 flex-1'
                            )}
                            onClick={() => openAddShift(dk, emp.id)}
                            aria-label={`Add shift for ${emp.name} on ${fmtShortDate(dk)}`}
                            title="Add shift"
                          >
                            <Plus className="size-3 stroke-[1.5]" />
                          </button>
                          ) : null}
                        </div>
                      </td>
                    );
                  })}
                  <td
                    className="rota-sticky-hours sticky z-50 text-center align-middle p-1 leading-tight border-l border-b text-[11px] tabular-nums font-medium shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-hidden isolate"
                    style={{ right: `calc(${COL_VAR.publish}${showPayable ? ` + ${COL_VAR.pay} + ${COL_VAR.charge}` : ''})`, ...ROTA_STICKY_HOURS_BG }}
                  >
                    {formatHoursDecimal(empTotalHours(emp.id))}
                    <div>
                      <button
                        type="button"
                        className="mt-0.5 rounded px-0.5 py-0.5 text-[10px] leading-none font-medium tracking-tight text-primary hover:underline"
                        onClick={() => setBreakdown({ empId: emp.id, focus: null })}
                        title="See how this was calculated"
                      >
                        Breakdown
                      </button>
                    </div>
                  </td>
                  {showPayable ? (
                    <td
                      className="rota-sticky-pay sticky z-50 text-center align-middle p-1 border-l border-b text-[11px] tabular-nums font-medium whitespace-nowrap shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-visible isolate"
                      style={{ right: `calc(${COL_VAR.publish} + ${COL_VAR.charge})`, ...ROTA_STICKY_PAY_BG }}
                    >
                      {formatMoney(empTotalPayable(emp.id))}
                      {empPayableHours(emp.id) > 0 ? (
                        <div className="text-[10px] font-normal text-muted-foreground leading-tight whitespace-normal">
                          {formatHoursDecimal(empPayableHours(emp.id))}
                        </div>
                      ) : null}
                      {empUnratedPayableHours(emp.id) > 0 ? (
                        <div
                          className="text-[10px] font-semibold text-amber-600 leading-tight whitespace-normal"
                          title="Some payable hours have no pay rate. Set a rate on the shift, the staff profile or the site's staff rate."
                        >
                          {formatHoursDecimal(empUnratedPayableHours(emp.id))} no rate
                        </div>
                      ) : null}
                    </td>
                  ) : null}
                  {showPayable ? (
                    <td
                      className="rota-sticky-pay sticky z-50 text-center align-middle p-1 border-l border-b text-[11px] tabular-nums font-medium whitespace-nowrap shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-visible isolate"
                      style={{ right: `${COL_VAR.publish}`, ...ROTA_STICKY_PAY_BG }}
                    >
                      {formatMoney(empTotalChargeable(emp.id))}
                    </td>
                  ) : null}
                  <td
                    className="rota-sticky-publish sticky right-0 z-50 align-middle p-1 border-l border-b shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18)] overflow-hidden isolate"
                    style={{ ...ROTA_STICKY_PUBLISH_BG }}
                  >
                    <EmployeePublishCell
                      missing={missingStaffIds.has(emp.id)}
                      onMoveShifts={canEditRota ? () => setMoveAllFrom(emp.id) : undefined}
                      published={isEmployeePublished(emp.id)}
                      busy={publishingEmpId === emp.id}
                      disabled={publishingEmpId === emp.id || publishing || unpublishing}
                      name={emp.name}
                      canPublish={canPublishRota && emp.id !== OPEN_EMP_ID}
                      canUnpublish={canUnpublishGuard}
                      onPublish={() => toggleEmployeePublished(emp, true)}
                      onUnpublish={() => toggleEmployeePublished(emp, false)}
                    />
                  </td>
                </tr>
              ))}
              {rows.length === 0 && state.employees.length > 0 && activeFilterCount > 0 ? (
                <tr>
                  <td colSpan={tableDays.length + 3 + (showPayable ? 2 : 0)} className="p-0 border-b">
                    <div className="sticky left-0 flex w-[min(100vw-2rem,40rem)] flex-col items-start gap-2 px-4 py-8 text-sm">
                      <p className="font-semibold">No staff match these filters</p>
                      <p className="text-muted-foreground text-xs">
                        None of the {state.employees.length} staff on this rota have a shift that matches every filter
                        selected ({activeFilterCount} active). Change or clear a filter to see them again.
                      </p>
                      <Button size="sm" variant="outline" type="button" onClick={clearFilters}>
                        Clear filters ({activeFilterCount})
                      </Button>
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr className="text-xs leading-tight font-extrabold">
                <td
                  className="rota-sticky-emp rota-corner-total sticky left-0 bottom-0 z-[55] px-2 py-1.5 border-r border-t text-center shadow-[2px_0_8px_-2px_rgba(0,0,0,0.18),0_-2px_4px_-2px_rgba(0,0,0,0.12)] overflow-hidden isolate"
                  style={{ ...ROTA_STICKY_EMP_BG }}
                >
                  Daily total
                </td>
                {tableDays.map((dk, dayIdx) => {
                  const mark = dayEditMark(dayIdx);
                  return (
                  <td
                    key={dk}
                    className={cn(
                      'sticky bottom-0 z-30 text-center px-1 py-1.5 border-l border-t tabular-nums shadow-[0_-2px_4px_-2px_rgba(0,0,0,0.1)]',
                      mark === 'adding' && 'bg-emerald-100 dark:bg-emerald-950',
                      mark === 'removing' && 'bg-red-100 opacity-60 dark:bg-red-950',
                      !mark && 'rota-day-total'
                    )}
                    style={{ backgroundClip: 'padding-box' }}
                  >
                    {mark === 'adding' ? '—' : formatHoursDecimal(dayTotalHours(dk))}
                  </td>
                  );
                })}
                <td
                  className="rota-sticky-hours sticky bottom-0 z-[55] text-center p-1 border-l border-t text-[10px] tabular-nums shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18),0_-2px_4px_-2px_rgba(0,0,0,0.12)] overflow-hidden isolate"
                  style={{ right: `calc(${COL_VAR.publish}${showPayable ? ` + ${COL_VAR.pay} + ${COL_VAR.charge}` : ''})`, ...ROTA_STICKY_HOURS_BG }}
                >
                  {formatHoursDecimal(totalRotaHours)}
                </td>
                {showPayable ? (
                  <td
                    className="rota-sticky-pay sticky bottom-0 z-[55] text-center p-1 border-l border-t text-[10px] tabular-nums whitespace-nowrap shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18),0_-2px_4px_-2px_rgba(0,0,0,0.12)] overflow-visible isolate"
                    style={{ right: `calc(${COL_VAR.publish} + ${COL_VAR.charge})`, ...ROTA_STICKY_PAY_BG }}
                  >
                    {formatMoney(totalRotaPayable)}
                  </td>
                ) : null}
                {showPayable ? (
                  <td
                    className="rota-sticky-pay sticky bottom-0 z-[55] text-center p-1 border-l border-t text-[10px] tabular-nums whitespace-nowrap shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18),0_-2px_4px_-2px_rgba(0,0,0,0.12)] overflow-visible isolate"
                    style={{ right: `${COL_VAR.publish}`, ...ROTA_STICKY_PAY_BG }}
                  >
                    {formatMoney(totalRotaChargeable)}
                  </td>
                ) : null}
                <td
                  className="rota-sticky-publish sticky right-0 bottom-0 z-[55] text-center p-1.5 border-l border-t text-[10px] font-normal text-muted-foreground shadow-[-2px_0_8px_-2px_rgba(0,0,0,0.18),0_-2px_4px_-2px_rgba(0,0,0,0.12)] overflow-hidden isolate"
                  style={{ ...ROTA_STICKY_PUBLISH_BG }}
                >
                  {publishedRowCount}/{rows.length} published
                </td>
              </tr>
            </tfoot>
          </table>
          </div>
        </div>
      )}

      {state.rotaView === 'timeline' && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card max-sm:h-[78svh] max-sm:flex-none">
          <div className="rota-grid-scroll min-h-[min(50vh,420px)] flex-1 space-y-3 p-3 sm:min-h-[min(60vh,520px)] lg:min-h-0">
            <p className="flex shrink-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>Scroll each day left/right along the 24-hour axis. Today auto-scrolls to the current time.</span>
              {/* The table shows these in its bottom row; this view has none. */}
              <span className="font-semibold text-foreground tabular-nums">
                Total {formatHoursDecimal(totalRotaHours)} {showHoursWithoutBreak ? '(incl. breaks)' : '(excl. breaks)'}
                {showPayable
                  ? ` · Payable ${formatMoney(totalRotaPayable)} · Chargeable ${formatMoney(totalRotaChargeable)}`
                  : ''}
              </span>
            </p>
            {timelineDays.map((dk, dayIdx) => {
              const tone = TIMELINE_DAY_TONES[dayIdx % TIMELINE_DAY_TONES.length];
              const isToday = dk === todayKey;
              const dayParts = fmtRotaDayParts(dk);
              // `rows`, not state.employees: the toolbar filters have to mean the same
              // thing in this view as they do in the table.
              const dayShifts = rows
                .flatMap((emp) =>
                  (state.shifts[emp.id]?.[dk] || [])
                    .map((sh, idx) => {
                      const [shH, shM] = (sh.start || '00:00').split(':').map((n) => parseInt(n, 10) || 0);
                      const [eh, em] = (sh.end || '00:00').split(':').map((n) => parseInt(n, 10) || 0);
                      const startMin = shH * 60 + shM;
                      let endMin = eh * 60 + em;
                      if (endMin <= startMin) endMin += 24 * 60;
                      return { emp, sh, idx, startMin, endMin };
                    })
                    .filter(({ sh, idx }) => shiftMatchesFilters(emp.id, dk, idx, sh))
                )
                .sort((a, b) => a.startMin - b.startMin || a.emp.name.localeCompare(b.emp.name));
              const axisHours = Array.from({ length: 25 }, (_, h) => h);
              const nowLeftPx = (nowMins / (24 * 60)) * TIMELINE_WIDTH_PX;
              return (
                <div
                  key={dk}
                  className={cn(
                    'rounded-lg border transition-colors',
                    tone.shell,
                    (draggingShift || dragEmpId) && dropDayKey === dk && 'ring-2 ring-primary/70'
                  )}
                  onDragOver={(e) => onDayDragOver(e, dk)}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) clearDropHighlight();
                  }}
                  onDrop={(e) => onDropDay(e, dk)}
                >
                  <div className={cn('flex items-center justify-between px-3 py-2 border-b', tone.header)}>
                    <span className="font-medium text-sm flex items-center gap-2 min-w-0">
                      <span
                        className="size-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: tone.accent }}
                        aria-hidden
                      />
                      <span className="flex min-w-0 flex-col leading-tight">
                        <span className="truncate">{dayParts.weekday}</span>
                        <span className="truncate text-xs font-semibold tabular-nums text-muted-foreground">
                          {dayParts.date}
                        </span>
                      </span>
                      {isToday ? (
                        <span className="text-[10px] font-semibold uppercase tracking-wide rounded px-1.5 py-0.5 bg-primary text-primary-foreground">
                          Today
                        </span>
                      ) : null}
                    </span>
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-8 text-primary"
                      onClick={() => rows[0] && openAddShift(dk, rows[0].id)}
                    >
                      Add shift
                    </Button>
                  </div>
                  <div
                    className="overflow-x-scroll overflow-y-hidden overscroll-x-contain p-3 [scrollbar-gutter:stable] [scrollbar-width:auto]"
                    ref={(el) => {
                      if (el) timelineDayScrollRefs.current.set(dk, el);
                      else timelineDayScrollRefs.current.delete(dk);
                    }}
                  >
                    <div className="relative space-y-3" style={{ width: TIMELINE_WIDTH_PX }}>
                      <div className="relative h-6 border-b border-border/70">
                        {axisHours.map((h) => (
                          <div
                            key={h}
                            className="absolute top-0 bottom-0 border-l border-border/50"
                            style={{ left: (h / 24) * TIMELINE_WIDTH_PX }}
                          >
                            <span className="absolute top-0 left-1 text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
                              {String(h).padStart(2, '0')}:00
                            </span>
                          </div>
                        ))}
                        {isToday ? (
                          <div
                            className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-primary"
                            style={{ left: nowLeftPx }}
                            title="Current time"
                          >
                            <span className="absolute -top-0.5 left-1/2 -translate-x-1/2 rounded bg-primary px-1 text-[9px] font-semibold text-primary-foreground whitespace-nowrap">
                              Now
                            </span>
                          </div>
                        ) : null}
                      </div>
                      {dayShifts.length === 0 ? (
                        <p className="text-xs text-muted-foreground py-4 text-center">No shifts on this day.</p>
                      ) : (
                        <div className="relative space-y-2">
                          {dayShifts.map(({ emp, sh, idx, startMin, endMin }) => {
                            const left = (startMin / (24 * 60)) * TIMELINE_WIDTH_PX;
                            const width = Math.max(((endMin - startMin) / (24 * 60)) * TIMELINE_WIDTH_PX, 48);
                            return (
                              <div key={`${emp.id}-${idx}`} className="relative h-14">
                                <button
                                  type="button"
                                  draggable
                                  onDragStart={(e) => onShiftDragStart(e, emp.id, dk, idx)}
                                  onDragEnd={onDragEnd}
                                  className="absolute top-0 h-full rounded-md border bg-card/95 text-left px-2 py-1 text-[10px] hover:bg-muted/50 cursor-grab active:cursor-grabbing overflow-hidden shadow-sm"
                                  style={{
                                    left,
                                    width,
                                    borderLeftWidth: 4,
                                    borderLeftColor: shiftSiteBarColor(sh, allSites, emp.avatarColor),
                                  }}
                                  onClick={() => openEditShift(emp.id, dk, idx)}
                                  title={`${emp.name}${emp.role ? ` · ${emp.role}` : ''} · ${sh.start}–${sh.end}${sh.site ? ` · ${sh.site}` : ''}`}
                                >
                                  <span className="flex min-w-0 items-center justify-between gap-1">
                                    <span className="font-medium truncate leading-tight">{emp.name}</span>
                                    <ShiftTypeBadge shiftType={sh.shiftType} compact />
                                  </span>
                                  {emp.role ? (
                                    <span className="text-muted-foreground block truncate leading-tight">{emp.role}</span>
                                  ) : null}
                                  <span className="text-muted-foreground tabular-nums block truncate leading-tight">
                                    {sh.start}–{sh.end}
                                    {sh.site ? ` · ${sh.site}` : ''}
                                  </span>
                                </button>
                                {isToday ? (
                                  <div
                                    className="pointer-events-none absolute inset-y-0 z-[5] w-0.5 bg-primary/70"
                                    style={{ left: nowLeftPx }}
                                    aria-hidden
                                  />
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {canEditRota ? (
              <button
                type="button"
                className="w-full py-3 rounded-lg border border-dashed text-sm text-muted-foreground hover:bg-muted/40"
                onClick={() => setPickOpen(true)}
              >
                + Add Staff
              </button>
            ) : null}
          </div>
        </div>
      )}

      {bookingsOpen ? (
        <AddBookingsDialog
          bookings={waitingBookings}
          rotaLastDay={state.days[state.days.length - 1]}
          loading={bookingsLoading}
          onAdd={async (ids, onConflict) => {
            const result = await addBookingsToRota(ids, onConflict);
            void refreshBookings();
            return result;
          }}
          onClose={() => setBookingsOpen(false)}
        />
      ) : null}

      <ShiftDialog
        open={shiftOpen}
        onOpenChange={(v) => {
          setShiftOpen(v);
          if (!v) {
            setShiftEdit(null);
            if (shiftReturnEmpId) {
              const empId = shiftReturnEmpId;
              setShiftReturnEmpId(null);
              setViewShiftsEmpId(empId);
              setViewShiftsOpen(true);
            }
          }
        }}
        employees={state.employees.map((e) => {
          const fromPool = pool.find((p) => p.id === e.id);
          const rate = fromPool?.hourlyRate ?? e.hourlyRate;
          return rate != null && Number(rate) > 0 ? { ...e, hourlyRate: Number(rate) } : e;
        })}
        defaultDk={shiftEdit?.dk ?? shiftPref.dk}
        defaultEmpId={shiftPref.empId}
        edit={shiftEdit}
        allShifts={state.shifts}
        onApply={onApplyShift}
      />

      <Dialog
        open={!!descCtx}
        onOpenChange={(v) => {
          if (!v) setDescCtx(null);
        }}
      >
        <DialogContent showCloseButton className="rota-density sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Description</DialogTitle>
            <DialogDescription>
              {descCtx
                ? `${state.employees.find((e) => e.id === descCtx.empId)?.name ?? 'Shift'} · ${fmtShortDate(descCtx.dk)}`
                : 'Shift details'}
            </DialogDescription>
          </DialogHeader>
          {descCtx && state.shifts[descCtx.empId]?.[descCtx.dk]?.[descCtx.idx] ? (
            <div className="space-y-3">
              <ShiftRotaSections
                shift={state.shifts[descCtx.empId][descCtx.dk][descCtx.idx]}
                attendance={state.attendance[attKey(descCtx.empId, descCtx.dk, descCtx.idx)]}
              />
              {(shiftConflicts.get(shiftConflictKey(descCtx.empId, descCtx.dk, descCtx.idx)) || []).length > 0 ? (
                <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>
                      {(shiftConflicts.get(shiftConflictKey(descCtx.empId, descCtx.dk, descCtx.idx)) || []).length}{' '}
                      shift conflict
                      {(shiftConflicts.get(shiftConflictKey(descCtx.empId, descCtx.dk, descCtx.idx)) || []).length === 1
                        ? ''
                        : 's'}
                    </span>
                  </div>
                  <ul className="mt-1.5 space-y-0.5 pl-6">
                    {(shiftConflicts.get(shiftConflictKey(descCtx.empId, descCtx.dk, descCtx.idx)) || []).map((c) => (
                      <li key={`${c.dk}-${c.idx}`}>{c.label}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Shift not found.</p>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setDescCtx(null)}>
              Close
            </Button>
            {descCtx ? (
              <Button
                type="button"
                onClick={() => {
                  const { empId, dk, idx } = descCtx;
                  setDescCtx(null);
                  openEditShift(empId, dk, idx);
                }}
              >
                Edit shift
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={copyOpen}
        onOpenChange={(v) => {
          setCopyOpen(v);
          if (!v) {
            setCopyCtx(null);
            setCopyToEmployeeIds(new Set());
            setCopyTargets(new Set());
            setCopyEmpSearch('');
          }
        }}
      >
        <DialogContent showCloseButton className="rota-density sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Copy shift</DialogTitle>
          </DialogHeader>
          {copyCtx ? (
            <p className="text-xs text-muted-foreground">
              {fmtShortDate(copyCtx.dk)} · {state.employees.find((e) => e.id === copyCtx.empId)?.name ?? copyCtx.empId} ·{' '}
              {state.shifts[copyCtx.empId]?.[copyCtx.dk]?.[copyCtx.idx]
                ? `${state.shifts[copyCtx.empId][copyCtx.dk][copyCtx.idx].start}–${state.shifts[copyCtx.empId][copyCtx.dk][copyCtx.idx].end} · ${shiftSiteLine(state.shifts[copyCtx.empId][copyCtx.dk][copyCtx.idx])}`
                : ''}
            </p>
          ) : null}
          <p className="text-xs font-medium">
            Copy to dates <span className="font-normal text-muted-foreground">(leave empty to keep the same day)</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setCopyTargets(weekdayTargets())}>
              Weekdays
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setCopyTargets(weekendTargets())}>
              Weekends
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setCopyTargets(new Set(state.days))}>
              All days
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setCopyTargets(new Set())}>
              Clear
            </Button>
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1 border rounded-md p-2">
            {state.days.map((dk) => (
              <label key={dk} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={copyTargets.has(dk)}
                  onChange={() =>
                    setCopyTargets((prev) => {
                      const n = new Set(prev);
                      if (n.has(dk)) n.delete(dk);
                      else n.add(dk);
                      return n;
                    })
                  }
                />
                {fmtShortDate(dk)}
              </label>
            ))}
          </div>
          <div className="flex items-baseline justify-between gap-2 pt-1">
            <p className="text-xs font-medium">
              Copy to staff <span className="font-normal text-muted-foreground">(leave empty to keep the same person)</span>
            </p>
            {copyToEmployeeIds.size > 0 ? (
              <button
                type="button"
                className="text-[11px] text-muted-foreground hover:text-foreground underline"
                onClick={() => setCopyToEmployeeIds(new Set())}
              >
                Clear {copyToEmployeeIds.size}
              </button>
            ) : null}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={copyEmpSearch}
              onChange={(e) => setCopyEmpSearch(e.target.value)}
              placeholder="Search staff…"
              className="h-8 pl-8 text-xs"
              aria-label="Search staff"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setCopyToEmployeeIds(new Set(copyEmployeeTargets.map((e) => e.id)))}
            >
              Select all shown
            </Button>
          </div>
          <div className="grid gap-1 max-h-36 overflow-y-auto">
            {copyEmployeeTargets.length === 0 ? (
              <p className="px-1 py-2 text-xs text-muted-foreground">
                {copyEmpSearch.trim() ? 'No staff match that search.' : 'No other staff on this rota.'}
              </p>
            ) : (
              copyEmployeeTargets.map((e) => {
                const picked = copyToEmployeeIds.has(e.id);
                return (
                  <button
                    key={e.id}
                    type="button"
                    aria-pressed={picked}
                    onClick={() =>
                      setCopyToEmployeeIds((prev) => {
                        const n = new Set(prev);
                        if (n.has(e.id)) n.delete(e.id);
                        else n.add(e.id);
                        return n;
                      })
                    }
                    className={cn(
                      'flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors',
                      picked ? 'border-primary bg-primary/10' : 'hover:bg-muted'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={picked}
                      readOnly
                      tabIndex={-1}
                      className="size-3.5 shrink-0 rounded border-input pointer-events-none"
                    />
                    <EmployeeAvatar emp={e} className="size-7 text-[10px] shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="truncate block">{e.name}</span>
                      {e.role ? <span className="truncate block text-[10px] text-muted-foreground">{e.role}</span> : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">{copySummary}</p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCopyTargets(new Set());
                setCopyToEmployeeIds(new Set());
              }}
            >
              Clear
            </Button>
            <Button type="button" onClick={doCopy}>
              Copy shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reorderOpen} onOpenChange={setReorderOpen}>
        <DialogContent showCloseButton className="rota-density sm:max-w-md max-h-[min(90vh,720px)] flex flex-col gap-0 p-0 overflow-hidden">
          <DialogHeader className="shrink-0 px-6 pt-6 pb-2">
            <DialogTitle>Employee custom order</DialogTitle>
            <DialogDescription>
              Drag rows to reorder, or use the arrows. Order is saved for this rota.
            </DialogDescription>
            <div className="pt-2">
              <Button type="button" variant="outline" size="sm" className="h-8" onClick={sortOrderDraftAlphabetically}>
                Arrange A–Z
              </Button>
            </div>
          </DialogHeader>
          <ul className="flex-1 min-h-0 overflow-y-auto px-6 py-2 space-y-1">
            {orderDraft.map((id, i) => {
              const emp = state.employees.find((e) => e.id === id);
              if (!emp) return null;
              return (
                <li
                  key={id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-rota-order-draft', String(i));
                    e.dataTransfer.effectAllowed = 'move';
                    setRowDragId(id);
                  }}
                  onDragEnd={() => {
                    setRowDragId(null);
                    setRowDropId(null);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (rowDropId !== id) setRowDropId(id);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const fromRaw = e.dataTransfer.getData('application/x-rota-order-draft');
                    const from = fromRaw !== '' ? parseInt(fromRaw, 10) : -1;
                    setRowDropId(null);
                    setRowDragId(null);
                    if (Number.isNaN(from) || from < 0 || from === i) return;
                    setOrderDraft((d) => {
                      const n = [...d];
                      const [item] = n.splice(from, 1);
                      n.splice(i, 0, item);
                      return n;
                    });
                  }}
                  className={cn(
                    'flex items-center gap-2 rounded-md border px-2 py-2 text-sm bg-card cursor-grab active:cursor-grabbing',
                    rowDragId === id && 'opacity-50',
                    rowDropId === id && rowDragId && rowDragId !== id && 'ring-2 ring-primary/60'
                  )}
                >
                  <GripVertical className="size-4 shrink-0 text-muted-foreground" />
                  <span className="size-8 rounded-full flex items-center justify-center text-[10px] text-white font-semibold shrink-0" style={{ backgroundColor: emp.avatarColor }}>
                    {initials(emp.name)}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block truncate font-medium">{emp.name}</span>
                    {emp.role ? (
                      <span className="block truncate text-[11px] text-muted-foreground">{emp.role}</span>
                    ) : null}
                  </span>
                  <div className="flex gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 w-7 p-0"
                      disabled={i === 0}
                      aria-label={`Move ${emp.name} up`}
                      onClick={() =>
                        setOrderDraft((d) => {
                          const n = [...d];
                          [n[i - 1], n[i]] = [n[i], n[i - 1]];
                          return n;
                        })
                      }
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 w-7 p-0"
                      disabled={i === orderDraft.length - 1}
                      aria-label={`Move ${emp.name} down`}
                      onClick={() =>
                        setOrderDraft((d) => {
                          const n = [...d];
                          [n[i + 1], n[i]] = [n[i], n[i + 1]];
                          return n;
                        })
                      }
                    >
                      ↓
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          <DialogFooter className="shrink-0 px-6 py-4 border-t bg-muted/30">
            <Button type="button" variant="outline" onClick={() => setReorderOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={saveReorder}>
              Save order
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {detailsOpen && canEditRota ? (
        <RotaDetailsDialog
          state={state}
          hasPublished={state.employees.some((e) => isEmployeePublished(e.id))}
          onSave={updateRotaDetails}
          onClose={() => setDetailsOpen(false)}
        />
      ) : null}

      <Dialog
        open={daysOpen}
        modal={false}
        onOpenChange={(open) => {
          if (!open) setDaysOpen(false);
        }}
      >
        <DialogContent
          ref={daysPanelRef}
          showCloseButton
          overlayClassName="pointer-events-none bg-transparent"
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="rota-density sm:max-w-md"
          style={
            daysPanelPos
              ? { top: daysPanelPos.top, left: daysPanelPos.left, right: 'auto', bottom: 'auto', transform: 'none' }
              : undefined
          }
        >
          <DialogHeader>
            <DialogTitle>Add / remove days</DialogTitle>
            <DialogDescription>
              Preview highlights on the rota: green = add, red = remove. Nothing is saved until Done.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Apply changes at</p>
            <div className="flex rounded-md border p-0.5 bg-muted/40">
              <button
                type="button"
                className={cn(
                  'flex-1 rounded px-3 py-1.5 text-sm font-medium transition-colors',
                  daysEditEdge === 'start' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setDaysEditEdge('start')}
              >
                Start of rota
              </button>
              <button
                type="button"
                className={cn(
                  'flex-1 rounded px-3 py-1.5 text-sm font-medium transition-colors',
                  daysEditEdge === 'end' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setDaysEditEdge('end')}
              >
                End of rota
              </button>
            </div>
          </div>
          <p className="text-sm tabular-nums">
            Current length: <span className="font-semibold">{pendingDayCount}</span> days
            {pendingDayCount !== daysBaselineCount ? (
              <span className="text-muted-foreground"> (was {daysBaselineCount})</span>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">
            {daysEditEdge === 'start'
              ? 'Days are added or removed before the first date.'
              : 'Days are added or removed after the last date.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => adjustPendingDays(1)}>
              +1 day
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => adjustPendingDays(7)}>
              +7 days
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pendingDayCount <= 1}
              onClick={() => adjustPendingDays(-1)}
            >
              −1 day
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pendingDayCount <= 1}
              onClick={() => adjustPendingDays(-7)}
            >
              −7 days
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pendingDayCount === daysBaselineCount}
              onClick={resetPendingDays}
            >
              Reset
            </Button>
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button type="button" variant="ghost" onClick={() => setDaysOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={applyPendingDays}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pickOpen}
        onOpenChange={(o) => {
          setPickOpen(o);
          if (!o) {
            setPickSel(new Set());
            setPickSearch('');
          }
        }}
      >
        <DialogContent showCloseButton className="rota-density sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Choose staff to add in rota</DialogTitle>
          </DialogHeader>
          <Input placeholder="Search by name" value={pickSearch} onChange={(e) => setPickSearch(e.target.value)} className="mb-3" />
          {poolLoading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Loading guards…</p>
          ) : pool.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No staff yet. Use <strong>Add New Staff</strong> below, or add them under Staff in the sidebar.
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2 max-h-[50vh] overflow-y-auto">
            {filteredPool.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => pickToggle(p.id)}
                className={cn(
                  'rounded-lg border p-3 text-left text-sm transition-colors',
                  pickSel.has(p.id) ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'hover:bg-muted/50'
                )}
              >
                <span className="font-medium leading-tight block">{p.name}</span>
                <span className="text-[11px] text-muted-foreground">{p.role}</span>
              </button>
            ))}
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            {canCreateStaff ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  addStaffForm.reset(guardFormDefaults);
                  setAddStaffOpen(true);
                }}
              >
                <UserPlus className="size-4 mr-1.5" />
                Add New Staff
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              disabled={poolLoading || pickSel.size === 0}
              onClick={() => {
                addEmployeesById([...pickSel]);
                setPickOpen(false);
                setPickSel(new Set());
              }}
            >
              Add to rota
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={addStaffOpen}
        onOpenChange={(o) => {
          // What was typed stays as a draft (and in the form) to carry on later.
          if (!o && hasDraftContent(addStaffForm.getValues())) {
            announceStaffDraft(staffDraftKey, () => addStaffForm.reset(guardFormDefaults));
          }
          setAddStaffOpen(o);
        }}
      >
        <DialogContent
          className="rota-density sm:max-w-5xl max-h-[92vh] overflow-hidden flex flex-col gap-0 p-0 z-[110]"
          // A stray click outside must not throw away a half-filled form.
          onInteractOutside={(e) => {
            if (hasDraftContent(addStaffForm.getValues())) e.preventDefault();
          }}
        >
          <DialogHeader className="shrink-0 px-6 pt-6 pb-2">
            <DialogTitle>Add New Staff</DialogTitle>
            <DialogDescription className="sr-only">
              Create a new staff member and add them to this rota.
            </DialogDescription>
          </DialogHeader>
          <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-6 pb-6">
            <GuardFormWizard
              form={addStaffForm}
              mains={mains}
              subs={subs}
              isPending={createGuard.isPending}
              submitLabel="Create staff"
              draftKey={staffDraftKey}
              photoFile={addStaffPhoto}
              onPhotoFileChange={setAddStaffPhoto}
              allowLogin
              checkDuplicate={(email, phone) => api.guards.checkDuplicate({ email, phone })}
              onSubmit={async (data) => {
                try {
                  const created = await createGuard.mutateAsync(formToGuardPayload(data));
                  if (addStaffPhoto && created?.id) {
                    try {
                      await api.guards.uploadPhoto(created.id, addStaffPhoto);
                    } catch {
                      toast.error('Staff created, but photo upload failed');
                    }
                  }
                  clearStaffDraft(staffDraftKey);
                  setAddStaffPhoto(null);
                  await refreshPool();
                  setPickSel((prev) => new Set([...prev, String(created.id)]));
                  setAddStaffOpen(false);
                  addStaffForm.reset(guardFormDefaults);
                } catch {
                  /* toast via mutation hook */
                }
              }}
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={viewShiftsOpen}
        onOpenChange={(v) => {
          setViewShiftsOpen(v);
          if (!v) setViewShiftsEmpId(null);
        }}
      >
        <DialogContent showCloseButton className="rota-density sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit/view employee shifts</DialogTitle>
          </DialogHeader>
          {viewShiftsEmp ? (
            <p className="text-sm text-muted-foreground -mt-1">
              {viewShiftsEmp.name} · {formatHoursDecimal(empTotalHours(viewShiftsEmp.id))}
            </p>
          ) : null}
          {viewShiftsList.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No shifts scheduled for this employee.</p>
          ) : (
            <ul className="space-y-2 max-h-[50vh] overflow-y-auto">
              {viewShiftsList.map(({ dk, idx, sh }) => {
                const conflicts = shiftConflicts.get(shiftConflictKey(viewShiftsEmpId!, dk, idx)) || [];
                return (
                <li
                  key={`${dk}-${idx}`}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border p-3 text-sm',
                    conflicts.length > 0 && 'border-amber-300 bg-amber-50/70 dark:bg-amber-950/30'
                  )}
                >
                  <span
                    className="h-8 w-1 rounded-full shrink-0"
                    style={{ backgroundColor: shiftSiteBarColor(sh, allSites) }}
                  />
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div className="font-medium flex items-center gap-1.5">
                      {fmtShortDate(dk)}
                      {conflicts.length > 0 ? (
                        <AlertTriangle className="size-3.5 text-amber-600 dark:text-amber-400" />
                      ) : null}
                      <ShiftTypeBadge shiftType={sh.shiftType} compact />
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums truncate">
                      {sh.start} – {sh.end}
                      {sh.site ? ` · ${sh.site}` : !sh.notes ? ' · One-off' : ''}
                      {sh.label ? ` · ${sh.label}` : ''}
                    </div>
                    {sh.notes ? <div className="text-[11px] text-muted-foreground italic line-clamp-2 break-all">{sh.notes}</div> : null}
                    <div className="text-[11px] text-muted-foreground">
                      Break {(sh.breakH || 0) > 0 || (sh.breakM || 0) > 0 ? `${sh.breakH}h ${sh.breakM}m` : 'none'} ·{' '}
                      {formatHoursDecimal(calcHours(sh, state.inclBreaks || showHoursWithoutBreak))}
                      {sh.shiftRate != null
                        ? ` · £${Number(sh.shiftRate).toFixed(2)}${payTypeRateSuffix(resolveShiftPayType(sh, viewShiftsEmpId ?? undefined))}`
                        : ''}
                    </div>
                    {conflicts.length > 0 ? (
                      <div className="mt-1 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                        Conflicts with: {conflicts.map((c) => c.label).join('; ')}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8"
                      onClick={() => {
                        setViewShiftsOpen(false);
                        startCopy(viewShiftsEmpId!, dk, idx);
                      }}
                    >
                      Copy
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-sky-600 border-sky-200"
                      onClick={() => {
                        setViewShiftsOpen(false);
                        openEditShift(viewShiftsEmpId!, dk, idx, true);
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-destructive border-destructive/30"
                      onClick={() => openDeleteShifts(viewShiftsEmpId!, dk)}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
                );
              })}
            </ul>
          )}
          {viewShiftsEmpId && state.days[0] ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => {
                setViewShiftsOpen(false);
                openAddShift(state.days[0], viewShiftsEmpId, true);
              }}
            >
              <Plus className="size-3.5 mr-1" />
              Add shift
            </Button>
          ) : null}
          <DialogFooter>
            {viewShiftsEmpId ? (
              <Button
                type="button"
                variant="destructive"
                onClick={() => deleteAllEmpShifts(viewShiftsEmpId)}
              >
                Delete all shifts
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeleteShiftsDialog
        open={deleteShiftsOpen}
        onOpenChange={(open) => {
          setDeleteShiftsOpen(open);
          if (!open) {
            setDeleteShiftsEmpId(null);
            setDeleteShiftsDayKey(null);
          }
        }}
        employeeName={deleteShiftsEmp?.name || 'Employee'}
        dayKey={deleteShiftsDayKey}
        rows={deleteShiftsRows}
        onDeleteRow={handleDeleteShiftRow}
        onDeleteAll={handleDeleteAllShifts}
      />

      <Dialog
        open={xferOpen}
        onOpenChange={(o) => {
          setXferOpen(o);
          if (!o) setXferSearch('');
        }}
      >
        <DialogContent showCloseButton className="rota-density sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Copy shifts to another employee</DialogTitle>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={xferSearch}
              onChange={(e) => setXferSearch(e.target.value)}
              placeholder="Search staff…"
              className="h-9 pl-8 text-sm"
              aria-label="Search staff"
            />
          </div>
          <div className="grid gap-2 max-h-64 content-start overflow-y-auto">
            {xferTargets.length === 0 ? (
              <p className="px-1 py-2 text-sm text-muted-foreground">
                {xferSearch.trim() ? 'No staff match that search.' : 'No other staff on this rota.'}
              </p>
            ) : (
              xferTargets.map((e) => (
                <Button
                  key={e.id}
                  type="button"
                  variant="outline"
                  className="justify-start h-auto py-2"
                  onClick={() => {
                    if (xferFrom) copyAllShiftsBetweenEmployees(xferFrom, e.id);
                    setXferOpen(false);
                    setXferFrom(null);
                    setXferSearch('');
                  }}
                >
                  <span className="size-8 rounded-full mr-2 flex items-center justify-center text-[10px] text-white font-semibold shrink-0" style={{ backgroundColor: e.avatarColor }}>
                    {initials(e.name)}
                  </span>
                  <span className="min-w-0 text-left">
                    <span className="font-medium block truncate">{e.name}</span>
                    <span className="text-xs text-muted-foreground">{e.role}</span>
                  </span>
                </Button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={moveOpen}
        onOpenChange={(o) => {
          setMoveOpen(o);
          if (!o) {
            setMoveCtx(null);
            setMoveEmpSearch('');
            setMoveTargetDate('');
            setMoveToEmployeeId(null);
          }
        }}
      >
        <DialogContent showCloseButton className="rota-density sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Move shift to another employee</DialogTitle>
          </DialogHeader>
          {moveCtx ? (
            <p className="text-xs text-muted-foreground">
              From {fmtShortDate(moveCtx.dk)} ·{' '}
              {state.employees.find((e) => e.id === moveCtx.empId)?.name ?? moveCtx.empId} ·{' '}
              {state.shifts[moveCtx.empId]?.[moveCtx.dk]?.[moveCtx.idx]
                ? `${state.shifts[moveCtx.empId][moveCtx.dk][moveCtx.idx].start}–${state.shifts[moveCtx.empId][moveCtx.dk][moveCtx.idx].end} · ${shiftSiteLine(state.shifts[moveCtx.empId][moveCtx.dk][moveCtx.idx])}`
                : ''}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <p className="text-xs font-medium">Move to date</p>
            <select
              className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={moveTargetDate}
              onChange={(e) => setMoveTargetDate(e.target.value)}
              aria-label="Move to date"
            >
              {state.days.map((dk) => (
                <option key={dk} value={dk}>
                  {fmtShortDate(dk)}
                  {moveCtx && dk === moveCtx.dk ? ' (current)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium">Move to employee</p>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={moveEmpSearch}
                onChange={(e) => setMoveEmpSearch(e.target.value)}
                placeholder="Search staff…"
                className="h-8 pl-8 text-xs"
                aria-label="Search staff"
              />
            </div>
            <div className="grid gap-1.5 max-h-64 overflow-y-auto">
              {moveEmployeeTargets.length === 0 ? (
                <p className="px-1 py-2 text-xs text-muted-foreground">
                  {moveEmpSearch.trim() ? 'No staff match that search.' : 'No other staff on this rota.'}
                </p>
              ) : (
                moveEmployeeTargets.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => setMoveToEmployeeId((id) => (id === e.id ? null : e.id))}
                    className={cn(
                      'flex items-center gap-2 rounded-md border px-2 py-2 text-left text-xs transition-colors',
                      moveToEmployeeId === e.id
                        ? 'border-primary bg-primary/10'
                        : 'hover:bg-muted'
                    )}
                  >
                    <EmployeeAvatar emp={e} className="size-8 text-[10px] shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium truncate block">{e.name}</span>
                      {e.role ? <span className="truncate block text-[10px] text-muted-foreground">{e.role}</span> : null}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setMoveOpen(false);
                setMoveCtx(null);
              }}
            >
              Cancel
            </Button>
            <Button type="button" onClick={confirmMove} disabled={!moveToEmployeeId || !moveTargetDate}>
              Move shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={attOpen} onOpenChange={setAttOpen}>
        <DialogContent showCloseButton className="rota-density sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Attendance</DialogTitle>
          </DialogHeader>
          {attRec && (
            <div className="grid gap-3">
              <div className="space-y-1">
                <LabelMini>Status</LabelMini>
                <select
                  className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={attStatusChoice(attRec.status)}
                  onChange={(e) => {
                    const next = e.target.value as AttendanceRec['status'];
                    if (next === 'last_min_cover') {
                      // Start from "arrived on time": paid the shift, client charged in full.
                      // Changing the arrival time then recomputes the paid hours.
                      const sh = attCtx ? state.shifts[attCtx.empId]?.[attCtx.dk]?.[attCtx.idx] : null;
                      const arrivedAt = attRec.arrivedAt || sh?.scheduledStart || sh?.start || '';
                      setAttRec({
                        ...attRec,
                        status: next,
                        arrivedAt,
                        cancelReason: undefined,
                        paidHours: sh ? calcHours({ ...sh, start: arrivedAt || sh.start }).toFixed(2) : '',
                        clientHours: sh ? clientChargeableHours({ ...sh, start: sh.scheduledStart || sh.start }).toFixed(2) : '',
                      });
                      return;
                    }
                    // Switching between On time and Late recomputes the hours from the
                    // rota'd start, so going back to On time restores the full shift.
                    const shNow = attCtx ? state.shifts[attCtx.empId]?.[attCtx.dk]?.[attCtx.idx] : null;
                    let hours = attRec.hours;
                    if (shNow && (next === 'on_time' || next === 'late')) {
                      const scheduled = shNow.scheduledStart || shNow.start;
                      const lateM = next === 'late' ? Math.max(0, Number(attRec.lateMinutes) || 0) : 0;
                      hours = calcHours({
                        ...shNow,
                        start: lateM > 0 ? addMinutesToTime(scheduled, lateM) : scheduled,
                      }).toFixed(2);
                    }
                    // Leaving Others drops the agreed figure, so a shift that goes back
                    // to worked cannot be paid on hours nobody agreed to any more.
                    setAttRec({
                      ...attRec,
                      status: next,
                      hours,
                      arrivedAt: undefined,
                      paidHours: isCancelledStatus(next) ? attRec.paidHours : undefined,
                      clientHours: isCancelledStatus(next) ? attRec.clientHours : undefined,
                      cancelReason: isCancelledStatus(next) ? normalizeCancelReason(attRec.cancelReason) : undefined,
                    });
                  }}
                >
                  {ATT_STATUS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              {isCancelledStatus(attRec.status) ? (
                <>
                  <div className="space-y-1">
                    <LabelMini>Reason</LabelMini>
                    <select
                      aria-label="Reason"
                      className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                      value={normalizeCancelReason(attRec.cancelReason)}
                      onChange={(e) => setAttRec({ ...attRec, cancelReason: normalizeCancelReason(e.target.value) })}
                    >
                      {CANCEL_REASON_OPTS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <LabelMini>Payment Status</LabelMini>
                    <select
                      className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                      value={attRec.status}
                      onChange={(e) => {
                        const next = e.target.value as AttendanceRec['status'];
                        setAttRec({
                          ...attRec,
                          status: next,
                          paidHours: next === 'cancelled_paid' ? attRec.paidHours ?? '' : undefined,
                          clientHours: next === 'cancelled_paid' ? attRec.clientHours ?? '' : undefined,
                        });
                      }}
                    >
                      {ATT_PAYMENT_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {attRec.status === 'cancelled_paid' ? (
                    <>
                      <div className="space-y-1">
                        <LabelMini>How many hours were agreed for payment?</LabelMini>
                        <Input
                          type="number"
                          min={0}
                          max={24}
                          step="0.25"
                          inputMode="decimal"
                          aria-label="Agreed Paid Hours"
                          placeholder="Agreed Paid Hours"
                          value={attRec.paidHours ?? ''}
                          onChange={(e) => setAttRec({ ...attRec, paidHours: e.target.value })}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          This is what payroll pays for this shift &mdash; the rota&rsquo;d times
                          were not worked.
                        </p>
                      </div>
                      <div className="space-y-1">
                        <LabelMini>How many hours were agreed with the client?</LabelMini>
                        <Input
                          type="number"
                          min={0}
                          max={24}
                          step="0.25"
                          inputMode="decimal"
                          aria-label="Agreed Client Hours"
                          placeholder="Agreed Client Hours"
                          value={attRec.clientHours ?? ''}
                          onChange={(e) => setAttRec({ ...attRec, clientHours: e.target.value })}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          This is what the client invoice bills for this shift.
                        </p>
                      </div>
                    </>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      No hours, payment, or client billing are recorded against this shift.
                    </p>
                  )}
                </>
              ) : null}
              {attRec.status === 'last_min_cover' ? (
                <>
                  <div className="space-y-1">
                    <LabelMini>What time did they get to site? (book on)</LabelMini>
                    <TimeHmField
                      aria-label="Arrived at"
                      value={attRec.arrivedAt ?? ''}
                      onChange={(arrivedAt) => {
                        const sh = attCtx ? state.shifts[attCtx.empId]?.[attCtx.dk]?.[attCtx.idx] : null;
                        setAttRec({
                          ...attRec,
                          arrivedAt,
                          paidHours: sh && arrivedAt ? calcHours({ ...sh, start: arrivedAt }).toFixed(2) : attRec.paidHours,
                        });
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <LabelMini>How many hours are payable to staff?</LabelMini>
                    <Input
                      type="number"
                      min={0}
                      max={24}
                      step="0.25"
                      inputMode="decimal"
                      aria-label="Paid Hours"
                      placeholder="Paid Hours"
                      value={attRec.paidHours ?? ''}
                      onChange={(e) => setAttRec({ ...attRec, paidHours: e.target.value })}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Filled in from the arrival time to the end of the shift; change it if a different figure was agreed. This is what the rota and payroll use.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <LabelMini>How many hours are chargeable to the client?</LabelMini>
                    <Input
                      type="number"
                      min={0}
                      max={24}
                      step="0.25"
                      inputMode="decimal"
                      aria-label="Client Hours"
                      placeholder="Client Hours"
                      value={attRec.clientHours ?? ''}
                      onChange={(e) => setAttRec({ ...attRec, clientHours: e.target.value })}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      This is what the client invoice bills. The shift counts as present on attendance.
                    </p>
                  </div>
                </>
              ) : null}
              {attRec.status === 'late' ? (
                <div className="space-y-1">
                  <LabelMini>Lateness (hours + minutes)</LabelMini>
                  <DurationHmField
                    aria-label="Lateness"
                    maxHours={12}
                    hours={Math.floor(Math.max(0, Number(attRec.lateMinutes) || 0) / 60)}
                    minutes={Math.max(0, Number(attRec.lateMinutes) || 0) % 60}
                    onChange={({ hours, minutes }) => {
                      const lateMinutes = hours * 60 + minutes;
                      const sh = attCtx ? state.shifts[attCtx.empId]?.[attCtx.dk]?.[attCtx.idx] : null;
                      if (!sh) {
                        setAttRec({ ...attRec, lateMinutes: lateMinutes || undefined });
                        return;
                      }
                      const scheduled = sh.scheduledStart || sh.start;
                      const next =
                        lateMinutes > 0
                          ? { ...sh, scheduledStart: scheduled, start: addMinutesToTime(scheduled, lateMinutes) }
                          : sh;
                      setAttRec({
                        ...attRec,
                        lateMinutes: lateMinutes || undefined,
                        hours: calcHours(next).toFixed(2),
                      });
                    }}
                  />
                </div>
              ) : null}
              {isCancelledStatus(attRec.status) || attRec.status === 'last_min_cover' ? null : (
                <div className="space-y-1">
                  <LabelMini>Actual hours</LabelMini>
                  <Input value={attRec.hours} onChange={(e) => setAttRec({ ...attRec, hours: e.target.value })} />
                  {Number.isFinite(Number(attRec.hours)) && Number(attRec.hours) > 0 ? (
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      = {Math.floor(Number(attRec.hours))}h {Math.round((Number(attRec.hours) % 1) * 60)}m
                    </p>
                  ) : null}
                </div>
              )}
              <div className="space-y-1">
                <LabelMini>
                  Note
                  {attRec.status !== 'on_time' ? ' (required)' : ' (optional)'}
                </LabelMini>
                <textarea
                  className="w-full min-h-[64px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={attRec.note}
                  onChange={(e) => setAttRec({ ...attRec, note: e.target.value })}
                  placeholder={
                    isCancelledStatus(attRec.status)
                      ? 'What happened'
                      : attRec.status === 'on_time'
                        ? 'Optional note'
                        : attRec.status === 'last_min_cover'
                          ? 'Why it was booked last minute'
                          : 'Required for Late / Absent / No show'
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" disabled={attSaving} onClick={() => void saveAtt()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={otOpen} onOpenChange={setOtOpen}>
        <DialogContent showCloseButton className="rota-density sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Overtime</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1">
              <LabelMini>New end time</LabelMini>
              <TimeHmField aria-label="Overtime end time" value={otEnd} onChange={setOtEnd} />
            </div>
            <div className="space-y-1">
              <LabelMini>Reason (required)</LabelMini>
              <textarea
                className="w-full min-h-[64px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={otReason}
                onChange={(e) => setOtReason(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" disabled={adjSaving} onClick={() => void saveOvertime()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!coCtx} onOpenChange={(v) => !v && !coSaving && setCoCtx(null)}>
        <DialogContent showCloseButton className="rota-density sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{coCtx?.mode === 'late' ? 'Late clock out' : 'Edit clock out'}</DialogTitle>
            <DialogDescription>
              {(() => {
                const sh = coCtx ? state.shifts[coCtx.empId]?.[coCtx.dk]?.[coCtx.idx] : null;
                return sh
                  ? `Shift ${sh.start}–${sh.end}. Hours stop at the shift end unless you record overtime.`
                  : '';
              })()}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <LabelMini>What time did they clock out?</LabelMini>
            <TimeHmField aria-label="Clock out time" value={coTime} onChange={setCoTime} />
          </div>
          <DialogFooter>
            <Button type="button" disabled={coSaving} onClick={() => void submitClockOut()}>
              {coSaving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={efOpen} onOpenChange={setEfOpen}>
        <DialogContent showCloseButton className="rota-density sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Finished early</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1">
              <LabelMini>Actual end time</LabelMini>
              <TimeHmField aria-label="Early finish end time" value={efEnd} onChange={setEfEnd} />
            </div>
            <div className="space-y-1">
              <LabelMini>Payable Hours</LabelMini>
              <Input
                type="number"
                min={0}
                max={24}
                step="0.25"
                inputMode="decimal"
                aria-label="Payable Hours"
                placeholder="Payable Hours"
                value={efPayable}
                onChange={(e) => setEfPayable(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">This is what payroll pays for this shift.</p>
            </div>
            <div className="space-y-1">
              <LabelMini>Chargeable Hours</LabelMini>
              <Input
                type="number"
                min={0}
                max={24}
                step="0.25"
                inputMode="decimal"
                aria-label="Chargeable Hours"
                placeholder="Chargeable Hours"
                value={efChargeable}
                onChange={(e) => setEfChargeable(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">This is what the client invoice bills for this shift.</p>
            </div>
            <div className="space-y-1">
              <LabelMini>Reason (required)</LabelMini>
              <textarea
                className="w-full min-h-[64px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={efReason}
                onChange={(e) => setEfReason(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" disabled={adjSaving} onClick={() => void saveEarlyFinish()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {typeof document !== 'undefined' && shiftMenu && shiftMenuAnchor && createPortal(
        (() => {
          const menuSh = state.shifts[shiftMenu.empId]?.[shiftMenu.dk]?.[shiftMenu.idx];
          const menuAtt = state.attendance[attKey(shiftMenu.empId, shiftMenu.dk, shiftMenu.idx)];
          const hasAttendance = isAttendanceMarked(menuAtt?.status);
          const menuStatus = menuAtt ? normalizeAttStatus(menuAtt.status) : null;
          const menuOt = menuSh ? latestShiftAdjustment(menuSh, 'overtime') : null;
          const menuEf = menuSh ? latestShiftAdjustment(menuSh, 'early_finish') : null;
          const hasOvertime = !!(menuOt && minutesBetweenTimes(menuOt.scheduledEnd, menuOt.actualEnd) > 0);
          const hasEarlyFinish = !!(menuEf && minutesBetweenTimes(menuEf.actualEnd, menuEf.scheduledEnd) > 0);
          return (
        <div
          ref={shiftMenuPortalRef}
          className="fixed z-[200] rounded-lg border border-border bg-background text-foreground shadow-xl overflow-hidden isolate p-1 text-xs"
          style={{ left: shiftMenuAnchor.x, top: shiftMenuAnchor.y, width: shiftMenuAnchor.w, maxHeight: shiftMenuAnchor.maxH, overflowY: 'auto' }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {(() => {
            const { empId, dk, idx } = shiftMenu;
            const worked = menuStatus === 'on_time' || menuStatus === 'late';
            const clockOut = (menuAtt?.clockOut || '').trim();
            const item = (
              key: string,
              Icon: React.ComponentType<{ className?: string }>,
              label: string,
              onClick: () => void,
              tone?: 'danger'
            ) => (
              <button
                key={key}
                type="button"
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-muted',
                  tone === 'danger' && 'text-destructive'
                )}
                onClick={onClick}
              >
                <Icon className="size-3.5 shrink-0 opacity-80" />
                {label}
              </button>
            );
            const header = (Icon: React.ComponentType<{ className?: string }>, label: string, cls: string) => (
              <div className={cn('mt-1 flex items-center gap-2 rounded-md px-2.5 py-1.5 font-semibold first:mt-0', cls)}>
                <Icon className="size-3.5 shrink-0" />
                {label}
              </div>
            );
            const shiftItems = [
              item('desc', FileText, 'Description', () => {
                closeShiftMenu();
                openShiftDescription(empId, dk, idx);
              }),
              canEditRota
                ? item('edit', Pencil, 'Edit Shift', () => {
                    closeShiftMenu();
                    openEditShift(empId, dk, idx);
                  })
                : null,
              canCreateShift ? item('copy', Copy, 'Copy Shift…', () => startCopy(empId, dk, idx)) : null,
              canEditRota ? item('move', ArrowLeftRight, 'Move Shift', () => startMove(empId, dk, idx)) : null,
              canCreateShift
                ? item('another', SquarePlus, 'Add Another Shift', () => {
                    closeShiftMenu();
                    openAddShift(dk, empId);
                  })
                : null,
            ].filter(Boolean);
            const clockInItems = canEditRota
              ? hasAttendance
                ? [
                    item('in-edit', Pencil, 'Edit Clock In', () => startAtt(empId, dk, idx)),
                    item('in-undo', Undo2, 'Undo Clock In', () => clearShiftAttendance(empId, dk, idx), 'danger'),
                  ]
                : [item('in', LogIn, 'Clock In', () => startAtt(empId, dk, idx, 'on_time'))]
              : [];
            const clockOutItems = canEditRota && worked
              ? clockOut
                ? [
                    item('out-edit', Pencil, 'Edit Clock Out', () => startClockOut(empId, dk, idx, 'edit')),
                    item('out-undo', Undo2, 'Undo Clock Out', () => undoClockOut(empId, dk, idx), 'danger'),
                  ]
                : [
                    item('out', LogOut, 'Clock Out (on time)', () => void clockOutOnTime(empId, dk, idx)),
                    item('out-late', Clock, 'Late Clock Out', () => startClockOut(empId, dk, idx, 'late')),
                  ]
              : [];
            const statusItems = [
              canLogOvertime
                ? item('ot', Clock, hasOvertime ? 'Edit Overtime' : 'Overtime', () => startOvertime(empId, dk, idx))
                : null,
              hasOvertime && canLogOvertime
                ? item('ot-undo', Undo2, 'Undo Overtime', () => clearShiftOvertime(empId, dk, idx), 'danger')
                : null,
              canLogEarlyFinish
                ? item('ef', FlagTriangleRight, hasEarlyFinish ? 'Edit Finished Early' : 'Finished Early', () =>
                    startEarlyFinish(empId, dk, idx)
                  )
                : null,
              hasEarlyFinish && canLogEarlyFinish
                ? item('ef-undo', Undo2, 'Undo Finished Early', () => clearShiftEarlyFinish(empId, dk, idx), 'danger')
                : null,
              canEditRota ? item('cancel', Ban, 'Others', () => startCancel(empId, dk, idx)) : null,
            ].filter(Boolean);
            return (
              <>
                {header(CalendarDays, 'Shift Options', 'bg-orange-50 text-orange-900 dark:bg-orange-950/50 dark:text-orange-200')}
                {shiftItems}
                {clockInItems.length ? (
                  <>
                    {header(LogIn, 'Clock In', 'bg-sky-50 text-sky-900 dark:bg-sky-950/50 dark:text-sky-200')}
                    {clockInItems}
                  </>
                ) : null}
                {canEditRota ? (
                  <>
                    {header(LogOut, 'Clock Out', 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200')}
                    {clockOutItems.length ? (
                      clockOutItems
                    ) : (
                      <div className="px-2.5 py-1.5 text-muted-foreground">
                        {hasAttendance ? 'Not a worked shift' : 'Clock in first'}
                      </div>
                    )}
                  </>
                ) : null}
                {statusItems.length ? (
                  <>
                    {header(Flag, 'Shift Status', 'bg-violet-50 text-violet-900 dark:bg-violet-950/50 dark:text-violet-200')}
                    {statusItems}
                  </>
                ) : null}
                {canDeleteShift ? (
                  <>
                    <div className="my-1 border-t" />
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left font-semibold text-destructive hover:bg-destructive/10"
                      onClick={() => openDeleteShifts(empId, dk)}
                    >
                      <Trash2 className="size-3.5 shrink-0" />
                      Delete Shift
                    </button>
                  </>
                ) : null}
              </>
            );
          })()}
        </div>
          );
        })(),
        document.body
      )}

      {typeof document !== 'undefined' && empMenu && empMenuAnchor && createPortal(
        (() => {
          const menuEmp = state.employees.find((e) => e.id === empMenu);
          const isPending = !!menuEmp?.rotaPending;
          return (
        <div
          ref={empMenuPortalRef}
          className="fixed z-[200] rounded-md border border-border bg-background text-foreground shadow-xl overflow-hidden isolate py-1 text-sm"
          style={{ left: empMenuAnchor.x, top: empMenuAnchor.y, width: empMenuAnchor.w, maxHeight: empMenuAnchor.maxH, overflowY: 'auto' }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {canExportRota ? (
            <button
              type="button"
              className="flex w-full items-center gap-2 text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium disabled:opacity-50"
              disabled={exporting}
              onClick={() => {
                const id = empMenu;
                closeEmpMenu();
                void downloadEmployeeRota(id);
              }}
            >
              <Download className="size-4 shrink-0" />
              Download rota
            </button>
          ) : null}
          {canCreateShift ? (
            <button
              type="button"
              className="w-full text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium"
              onClick={() => {
                setXferFrom(empMenu);
                setXferOpen(true);
                closeEmpMenu();
              }}
            >
              Copy shifts to another employee
            </button>
          ) : null}
          {canEditRota && empMenu !== OPEN_EMP_ID ? (
            <button
              type="button"
              className="w-full text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium"
              onClick={() => {
                setMoveAllFrom(empMenu);
                closeEmpMenu();
              }}
            >
              Move all shifts to another employee
            </button>
          ) : null}
          <button type="button" className="w-full text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium" onClick={() => openViewShifts(empMenu)}>
            Edit/view employee shifts
          </button>
          {canEditRota ? (
            <button
              type="button"
              className="w-full text-left px-4 py-2.5 text-amber-700 dark:text-amber-400 hover:bg-muted font-medium"
              onClick={() => {
                setEmployeeRotaPending(empMenu, !isPending);
                closeEmpMenu();
                toast.snack(isPending ? 'Pending highlight cleared' : 'Marked as pending');
              }}
            >
              {isPending ? 'Clear pending highlight' : 'Mark rota as pending'}
            </button>
          ) : null}
          {canViewStaff ? (
            <button
              type="button"
              className="w-full text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium"
              onClick={() => {
                const id = parseInt(empMenu, 10);
                closeEmpMenu();
                if (id) router.push(`/guards/${id}`);
              }}
            >
              Staff profile / add photo
            </button>
          ) : null}
          {showPayable ? (
            <button
              type="button"
              className="w-full text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium"
              onClick={() => {
                setRatePreviewEmpId(empMenu);
                closeEmpMenu();
              }}
            >
              Rate preview
            </button>
          ) : null}
          <button
            type="button"
            className="w-full text-left px-4 py-2.5 text-sky-600 hover:bg-muted font-medium"
            onClick={() => {
              setPreviewEmpId(empMenu);
              closeEmpMenu();
            }}
          >
            Shift preview
          </button>
          {canDeleteShift ? (
            <button type="button" className="w-full text-left px-4 py-2.5 text-destructive hover:bg-muted font-medium" onClick={() => deleteAllEmpShifts(empMenu)}>
              Delete employee shifts
            </button>
          ) : null}
          {canEditRota ? (
            <button type="button" className="w-full text-left px-4 py-2.5 text-destructive hover:bg-muted font-medium" onClick={() => removeEmpFromRota(empMenu)}>
              Remove from rota
            </button>
          ) : null}
        </div>
          );
        })(),
        document.body
      )}

      {moveAllEmp ? (
        <MoveAllShiftsDialog
          from={moveAllEmp}
          shiftCount={Object.values(state.shifts[moveAllEmp.id] || {}).reduce((n, l) => n + (l?.length || 0), 0)}
          deleted={missingStaffIds.has(moveAllEmp.id)}
          staff={pool}
          onClose={() => setMoveAllFrom(null)}
          onMove={(to) => {
            moveAllShiftsToEmployee(moveAllEmp.id, to.id);
            setMoveAllFrom(null);
            toast.success(`Shifts moved to ${to.name}. Publish the rota to send them.`);
          }}
        />
      ) : null}
      <ShiftPreviewDialog
        open={!!previewEmpId}
        onOpenChange={(o) => !o && setPreviewEmpId(null)}
        employee={previewEmployee}
        state={state}
      />
      <HoursBreakdownDialog
        empId={breakdown?.empId ?? null}
        focus={breakdown?.focus ?? null}
        onClose={() => setBreakdown(null)}
        showMoney={showPayable}
      />
      <RatePreviewDialog
        open={!!ratePreviewEmpId}
        onOpenChange={(o) => !o && setRatePreviewEmpId(null)}
        employee={ratePreviewEmployee}
        state={state}
        resolveShiftRate={resolveShiftRate}
        onRateChange={canEditRota ? amendPreviewRate : undefined}
      />
      <OvertimeReviewDialog
        request={otReqOpen}
        open={!!otReqOpen}
        onOpenChange={(o) => !o && setOtReqOpen(null)}
        canDecide={canEditRota}
        onDone={(r) => void onOtRequestDone(r)}
      />
    </div>
  );
}

function LabelMini({ children }: { children: React.ReactNode }) {
  return <label className="text-xs font-medium text-muted-foreground">{children}</label>;
}
