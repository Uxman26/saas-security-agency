'use client';
import { InlineKpiTableSkeleton } from '@/components/skeletons';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { api } from '@/lib/api';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import type { Attendance, Guard, Assignment, Site } from '@/lib/types';
import { attStatusLabel, lateMinutesLabel, normalizeAttStatus } from '@/lib/rota-shifts-utils';
import { CANCEL_REASON_OPTS, hasAgreedHours, isCancelledStatus, normalizeCancelReason } from '@/lib/rota-shifts-types';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { ModulePage, ModuleTabs } from '@/components/module-layout';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  Pill,
  QuickLinks,
  ResultsCard,
  ShowingCount,
  StatCards,
  type StatCardSpec,
} from '@/components/module-dashboard';
import { ClockLocations } from '@/components/attendance/clock-locations';
import { ClockMethodBadge } from '@/components/attendance/clock-method-badge';
import { ClockRules } from '@/components/attendance/clock-rules';
import { WhosInBoard } from '@/components/attendance/whos-in-board';
import { StatusPieChart } from '@/components/charts/status-chart';
import {
  DueNowPanel,
  FigureCards,
  LiveActivityFeed,
  LiveActivityTable,
  LiveSites,
  TodayPanel,
  UpcomingPanel,
  type FigureCard,
} from '@/components/attendance/live-board';
import {
  AlertTriangle,
  Calendar,
  CalendarCheck,
  Clock,
  History,
  Layers,
  LayoutGrid,
  MapPin,
  Pencil,
  Plus,
  PoundSterling,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { TimeHmField, normalizeHm } from '@/components/ui/time-hm-field';
import { useAuth } from '@/contexts/auth-context';
import { canModule, isPortalRole } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { formatDateTimeLocalInput, formatDateTimeUK, localDateOffset, localWallToIso } from '@/lib/date-format';
import {
  ATT_STATUS_FILTERS,
  EMPTY_ATT_FILTERS,
  bookingExceptions,
  computeAttMetrics,
  dueAndUpcoming,
  filterAttendance,
  groupBySite,
  groupByStaff,
  hasLateHighlight,
  isLiveOpen,
  lateCountFor,
  lateCountsByGuardMonth,
  liveBoard,
  shiftDateOf,
  type AttFilters,
  type AttStatusFilter,
} from '@/lib/attendance-dashboard';

const STATUS_OPTIONS = [
  { value: 'on_time', label: 'On Time' },
  { value: 'late', label: 'Late' },
  { value: 'absent', label: 'Absent' },
  { value: 'no_show', label: 'No Show' },
  { value: 'cancelled', label: 'Others - Not Paid' },
  { value: 'cancelled_paid', label: 'Others - Paid' },
  { value: 'last_min_cover', label: 'Last-Minute Booking' },
];

function displayStatus(a: Attendance) {
  return attStatusLabel(normalizeAttStatus(a.status), a.cancel_reason);
}

function attendanceLocation(a: Attendance): { name?: string; lat?: number; lng?: number } {
  if (a.location_name || a.latitude != null) {
    return {
      name: a.location_name ?? undefined,
      lat: a.latitude ?? undefined,
      lng: a.longitude ?? undefined,
    };
  }
  const note = a.note || '';
  const named = note.match(/GPS\s+(.+?)\s+\((-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\)/);
  if (named) return { name: named[1], lat: Number(named[2]), lng: Number(named[3]) };
  const bare = note.match(/GPS\s+(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
  if (bare) return { lat: Number(bare[1]), lng: Number(bare[2]) };
  return {};
}

function statusTone(status?: string | null): 'positive' | 'danger' | 'warning' | 'muted' | 'info' {
  const s = normalizeAttStatus(status);
  if (s === 'on_time') return 'positive';
  if (s === 'late' || s === 'no_show') return 'danger';
  if (s === 'cancelled_paid' || s === 'last_min_cover') return 'info';
  if (s === 'cancelled' || s === 'absent') return 'warning';
  return 'muted';
}

function splitLocalInput(v: string): { date: string; time: string } {
  if (!v) return { date: '', time: '00:00' };
  const [date = '', timeRaw = '00:00'] = v.split('T');
  return { date, time: normalizeHm(timeRaw.slice(0, 5)) };
}

function joinLocalInput(date: string, time: string): string {
  if (!date) return '';
  return `${date}T${normalizeHm(time)}`;
}

function toLocalInput(iso?: string | null) {
  return formatDateTimeLocalInput(iso);
}

function fromLocalInput(v: string) {
  return localWallToIso(v);
}

function maxLocalDateTime() {
  return formatDateTimeLocalInput(new Date().toISOString());
}

function isFutureLocalInput(v: string) {
  if (!v) return false;
  const iso = localWallToIso(v);
  return !!iso && new Date(iso).getTime() > Date.now();
}

/** "7m", "1h 5m": how far past the end of the shift somebody booked off. */
const lateSpan = (mins: number) => (mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`);

const LIVE_REFRESH_MS = 30_000;

export default function AttendancePage() {
  const { user: permUser } = useAuth();
  const canCreateMod = canModule(permUser, 'attendance', 'create');
  const canEditMod = canModule(permUser, 'attendance', 'edit');
  const canDeleteMod = canModule(permUser, 'attendance', 'delete');
  const canMarkOnRota = canModule(permUser, 'rota', 'edit');
  const [attendance, setAttendance] = useState<Attendance[]>([]);
  const [guards, setGuards] = useState<Guard[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [bookOpen, setBookOpen] = useState(false);
  const [editRec, setEditRec] = useState<Attendance | null>(null);
  const [editStatus, setEditStatus] = useState('on_time');
  const [editReason, setEditReason] = useState('cancelled');
  const [editNote, setEditNote] = useState('');
  const [editPaidHours, setEditPaidHours] = useState('');
  const [editClientHours, setEditClientHours] = useState('');
  const [editBookedAt, setEditBookedAt] = useState('');
  const [editBookedOffAt, setEditBookedOffAt] = useState('');
  const [editDateError, setEditDateError] = useState('');
  const [filters, setFilters] = useState<AttFilters>(EMPTY_ATT_FILTERS);
  const [tab, setTab] = useState<
    'overview' | 'today' | 'whos_in' | 'records' | 'exceptions' | 'breakdown' | 'history' | 'locations' | 'rules'
  >('overview');
  const { sortKey, sortDir, toggleSort } = useTableSort();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  const [bookAssignmentId, setBookAssignmentId] = useState('');
  const [bookGuardId, setBookGuardId] = useState('');
  const [bookOff, setBookOff] = useState(false);
  /** Record the rota'd start / end (on time) rather than the current time. */
  const [bookAtShift, setBookAtShift] = useState(true);
  const [quickBusy, setQuickBusy] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const guardMap = useMemo(() => new Map(guards.map((g) => [g.id, g.full_name])), [guards]);
  const guardOptions = useMemo(
    () => guards.map((g) => ({ value: String(g.id), label: g.full_name })),
    [guards]
  );
  const siteOptions = useMemo(
    () => sites.map((s) => ({ value: String(s.id), label: s.name })),
    [sites]
  );

  const loadAttendance = useCallback(() => {
    setLoading(true);
    const params: { guard_id?: number; site_id?: number; start_date?: string; end_date?: string } = {};
    if (filters.guardId) params.guard_id = parseInt(filters.guardId, 10);
    if (filters.siteId) params.site_id = parseInt(filters.siteId, 10);
    if (filters.dateFrom) params.start_date = filters.dateFrom;
    if (filters.dateTo) params.end_date = filters.dateTo;
    api.attendance
      .list(params)
      .then(setAttendance)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [filters.guardId, filters.siteId, filters.dateFrom, filters.dateTo]);

  useEffect(() => {
    loadAttendance();
  }, [loadAttendance]);

  useEffect(() => {
    api.guards.list().then(setGuards).catch(() => {});
    api.sites.list().then(setSites).catch(() => {});
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const startDate = new Date(today);
    startDate.setDate(startDate.getDate() - 14);
    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + 3);
    const start = `${startDate.getFullYear()}-${pad(startDate.getMonth() + 1)}-${pad(startDate.getDate())}`;
    const end = `${endDate.getFullYear()}-${pad(endDate.getMonth() + 1)}-${pad(endDate.getDate())}`;
    api.assignments.list({ start_date: start, end_date: end }).then(setAssignments).catch(() => {});
  }, []);

  // The live panels keep their own copy: always today, whatever the Records filters say.
  const [live, setLive] = useState<{ assignments: Assignment[]; attendance: Attendance[] } | null>(null);
  const [liveOnline, setLiveOnline] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const loadLive = useCallback(async () => {
    const range = { start_date: localDateOffset(-1), end_date: localDateOffset(3) };
    try {
      const [shifts, marks] = await Promise.all([api.assignments.list(range), api.attendance.list(range)]);
      setLive({ assignments: shifts, attendance: marks });
      setLiveOnline(true);
    } catch {
      setLiveOnline(false);
    }
    setNow(new Date());
  }, []);

  const showsLive = tab === 'overview' || tab === 'today';
  useEffect(() => {
    void loadLive();
  }, [loadLive]);
  useEffect(() => {
    if (!showsLive) return;
    const refresh = () => {
      if (!document.hidden) void loadLive();
    };
    const id = window.setInterval(refresh, LIVE_REFRESH_MS);
    // Coming back to the browser tab catches up straight away.
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [showsLive, loadLive]);

  const liveRows = useMemo(
    () => (live ? liveBoard(live.assignments, live.attendance, guards, sites, now) : []),
    [live, guards, sites, now]
  );
  const openRows = useMemo(() => liveRows.filter(isLiveOpen), [liveRows]);
  const upcomingRows = useMemo(
    () => (live ? dueAndUpcoming(live.assignments, live.attendance, guards, sites).upcoming : []),
    [live, guards, sites]
  );

  const refreshAll = () => {
    loadAttendance();
    void loadLive();
  };

  const handleBook = async () => {
    if (!bookAssignmentId) return;
    setSubmitting(true);
    try {
      if (bookOff) {
        await api.attendance.bookOff(parseInt(bookAssignmentId), { at_shift_time: bookAtShift });
      } else {
        await api.attendance.bookOn(parseInt(bookAssignmentId), { at_shift_time: bookAtShift });
      }
      setBookOpen(false);
      setBookAssignmentId('');
      setBookGuardId('');
      setBookOff(false);
      refreshAll();
      toast.success(bookOff ? 'Clocked out' : 'Clocked in');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Booking failed');
    } finally {
      setSubmitting(false);
    }
  };

  const openEdit = (a: Attendance) => {
    setEditRec(a);
    setEditStatus(normalizeAttStatus(a.status) ?? 'on_time');
    setEditReason(normalizeCancelReason(a.cancel_reason));
    setEditNote(a.note ?? '');
    setEditPaidHours(a.paid_hours == null ? '' : String(a.paid_hours));
    setEditClientHours(a.client_hours == null ? '' : String(a.client_hours));
    setEditBookedAt(toLocalInput(a.booked_at));
    setEditBookedOffAt(toLocalInput(a.booked_off_at));
    setEditDateError('');
  };

  const handleEditSave = async () => {
    if (!editRec) return;
    if (editStatus !== 'on_time' && !editNote.trim()) {
      toast.error('Note is required for Late, Absent, No show, Others and Last-Minute Booking');
      return;
    }
    let paidHours: number | null = null;
    let clientHours: number | null = null;
    if (hasAgreedHours(editStatus)) {
      const n = Number(editPaidHours.trim());
      if (!editPaidHours.trim() || !Number.isFinite(n) || n < 0 || n > 24) {
        toast.error('Enter the paid hours (0\u201324) for this shift');
        return;
      }
      paidHours = Number(n.toFixed(2));
      const nc = Number(editClientHours.trim());
      if (!editClientHours.trim() || !Number.isFinite(nc) || nc < 0 || nc > 24) {
        toast.error('Enter the client hours (0\u201324) for this shift');
        return;
      }
      clientHours = Number(nc.toFixed(2));
    }
    if (isFutureLocalInput(editBookedAt)) {
      setEditDateError('Booked on cannot be in the future');
      return;
    }
    if (isFutureLocalInput(editBookedOffAt)) {
      setEditDateError('Booked off cannot be in the future');
      return;
    }
    setEditDateError('');
    setSubmitting(true);
    try {
      await api.attendance.update(editRec.id, {
        status: editStatus,
        note: editNote.trim() || null,
        paid_hours: paidHours,
        client_hours: clientHours,
        cancel_reason: isCancelledStatus(editStatus) ? editReason : null,
        booked_at: fromLocalInput(editBookedAt),
        booked_off_at: fromLocalInput(editBookedOffAt),
      });
      setEditRec(null);
      refreshAll();
      toast.success('Attendance updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (id: number) => {
    toast.confirm(
      'Delete this attendance record?',
      async () => {
        try {
          await api.attendance.delete(id);
          refreshAll();
          toast.success('Attendance deleted');
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Delete failed');
        }
      },
      { label: 'Delete', description: 'This cannot be undone.' }
    );
  };

  const filtered = useMemo(() => filterAttendance(attendance, filters), [attendance, filters]);

  const exceptions = useMemo(
    () =>
      bookingExceptions(assignments, attendance, guards, sites, {
        siteId: filters.siteId,
        guardId: filters.guardId,
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
      }),
    [assignments, attendance, guards, sites, filters.siteId, filters.guardId, filters.dateFrom, filters.dateTo]
  );

  const metrics = useMemo(
    () => computeAttMetrics(filtered, exceptions.notBookedOn.length, exceptions.notBookedOff.length),
    [filtered, exceptions]
  );

  const lateCounts = useMemo(() => lateCountsByGuardMonth(attendance), [attendance]);

  const siteGroups = useMemo(() => groupBySite(filtered), [filtered]);
  const staffGroups = useMemo(() => groupByStaff(filtered, guardMap), [filtered, guardMap]);

  const todayIso = useMemo(() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, []);

  const historyRows = useMemo(
    () => filtered.filter((a) => shiftDateOf(a) && shiftDateOf(a) < todayIso),
    [filtered, todayIso]
  );

  const listSource = tab === 'history' ? historyRows : filtered;

  const getSearchText = useCallback(() => '', []);
  const getSortValue = useCallback(
    (a: Attendance, key: string) => {
      switch (key) {
        case 'guard':
          return a.guard_name || guardMap.get(a.guard_id) || '';
        case 'site':
          return a.site_name || '';
        case 'date':
          return shiftDateOf(a);
        case 'assignment':
          return a.assignment_id;
        case 'on':
          return a.booked_at || '';
        case 'off':
          return a.booked_off_at || '';
        case 'status':
          return a.status || '';
        case 'note':
          return a.note || '';
        case 'updated_by':
          return a.updated_by_name || '';
        case 'updated_at':
          return a.updated_at || '';
        case 'recorded':
          return a.created_at || '';
        default:
          return '';
      }
    },
    [guardMap]
  );

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    listSource,
    '',
    sortKey,
    sortDir,
    page,
    pageSize,
    getSearchText,
    getSortValue
  );

  /**
   * Clock in / out from a row: recorded at the shift's own start or end, on time. A
   * different time is recorded with Edit, or with Mark on the rota.
   */
  const quickClock = async (assignmentId: number, off: boolean) => {
    if (quickBusy) return;
    setQuickBusy(assignmentId);
    try {
      if (off) await api.attendance.bookOff(assignmentId, { at_shift_time: true });
      else await api.attendance.bookOn(assignmentId, { at_shift_time: true });
      toast.success(off ? 'Clocked out at the shift end (on time)' : 'Clocked in at the shift start (on time)');
      refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : off ? 'Could not clock out' : 'Could not clock in');
    } finally {
      setQuickBusy(null);
    }
  };
  const openBookOn = (assignmentId: number) => void quickClock(assignmentId, false);
  const openBookOff = (assignmentId: number) => void quickClock(assignmentId, true);

  useEffect(() => {
    setPage(1);
  }, [filters, tab]);
  useEffect(() => {
    setPage((x) => Math.min(x, pageCount));
  }, [pageCount]);

  const hasActiveFilters =
    !!filters.siteId ||
    !!filters.guardId ||
    !!filters.dateFrom ||
    !!filters.dateTo ||
    !!filters.status ||
    !!filters.search.trim();

  const setFilter = <K extends keyof AttFilters>(key: K, value: AttFilters[K]) => {
    setFilters((f) => ({ ...f, [key]: value }));
  };

  const exceptionTotal =
    exceptions.notBookedOn.length + exceptions.notBookedOff.length + metrics.noShow + metrics.late;

  const openRecords = (status: AttStatusFilter) => {
    setFilter('status', status);
    setTab('records');
  };
  const scope = hasActiveFilters ? 'In current filter' : 'All records';
  const figures: FigureCard[] = [
    {
      key: 'due',
      label: 'Due Now',
      value: openRows.length,
      caption: 'To clock in or out',
      icon: CalendarCheck,
      tone: 'orange',
      onClick: () => setTab('today'),
    },
    {
      key: 'on_time',
      label: 'On Time',
      value: metrics.onTime,
      caption: scope,
      icon: UserCheck,
      tone: 'green',
      onClick: () => openRecords('on_time'),
    },
    {
      key: 'late',
      label: 'Late',
      value: metrics.late,
      caption: scope,
      icon: Clock,
      tone: 'red',
      onClick: () => openRecords('late'),
    },
    {
      key: 'exceptions',
      label: 'Needs Action',
      value: exceptionTotal,
      caption: 'Late or missed',
      icon: AlertTriangle,
      tone: 'red',
      onClick: () => setTab('exceptions'),
    },
    {
      key: 'shifts',
      label: 'Shifts in Filter',
      value: metrics.totalShifts,
      caption: scope,
      icon: Calendar,
      tone: 'blue',
      onClick: () => setTab('records'),
    },
    {
      key: 'staff',
      label: 'Staff in Filter',
      value: metrics.totalStaff,
      caption: scope,
      icon: Users,
      tone: 'blue',
      onClick: () => setTab('breakdown'),
    },
  ];
  const bookProps = { canBook: canCreateMod, canMark: canMarkOnRota, onBookOn: openBookOn, onBookOff: openBookOff };

  // Every summary card opens the shifts behind its figure.
  const viewRecords = (status: AttStatusFilter) => ({ label: 'View', onClick: () => openRecords(status) });
  const viewExceptions = (section: string) => ({
    label: 'View',
    onClick: () => {
      setTab('exceptions');
      // The section only exists once the Exceptions tab has rendered.
      window.setTimeout(() => document.getElementById(section)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    },
  });
  const secondaryStats: StatCardSpec[] = [
    { key: 'last_min', label: 'Last-Minute Booking', value: metrics.lastMinute, icon: Clock, tone: 'info', action: viewRecords('last_min_cover') },
    { key: 'no_show', label: 'No Show', value: metrics.noShow, icon: AlertTriangle, tone: metrics.noShow ? 'danger' : 'muted', action: viewRecords('no_show') },
    { key: 'early', label: 'Finished Early', value: metrics.finishedEarly, icon: Clock, tone: 'warning', action: viewRecords('finished_early') },
    { key: 'ot', label: 'Overtime', value: metrics.overtime, icon: Clock, tone: 'info', action: viewRecords('overtime') },
    { key: 'late_off', label: 'Late Booked Off', value: metrics.lateBookOff, icon: Clock, tone: 'warning', action: viewRecords('late_book_off') },
    { key: 'c_paid', label: 'Others - Paid', value: metrics.cancelledPaid, icon: PoundSterling, tone: 'info', action: viewRecords('cancelled_paid') },
    {
      key: 'c_unpaid',
      label: 'Others - Not Paid',
      value: metrics.cancelledNotPaid,
      icon: AlertTriangle,
      tone: metrics.cancelledNotPaid ? 'warning' : 'muted',
      action: viewRecords('cancelled'),
    },
    {
      key: 'not_on',
      label: 'Not Booked On',
      value: metrics.notBookedOn,
      icon: AlertTriangle,
      tone: metrics.notBookedOn ? 'danger' : 'muted',
      action: viewExceptions('not-booked-on'),
    },
    {
      key: 'not_off',
      label: 'Not Booked Off',
      value: metrics.notBookedOff,
      icon: AlertTriangle,
      tone: metrics.notBookedOff ? 'warning' : 'muted',
      action: viewExceptions('not-booked-off'),
    },
  ];

  const assignmentOptions = useMemo(() => {
    return assignments
      .filter((a) => !bookGuardId || a.guard_id === parseInt(bookGuardId, 10))
      .map((a) => ({
        value: String(a.id),
        label: `${guardMap.get(a.guard_id) ?? `Guard #${a.guard_id}`} — ${a.date} ${a.shift_start ?? '?'}–${a.shift_end ?? '?'}`,
      }));
  }, [assignments, bookGuardId, guardMap]);

  const canBulk = canDeleteMod;
  const bulkAllIds = useMemo(() => filteredRows.map((a) => a.id), [filteredRows]);
  const bulkPageIds = useMemo(() => pageRows.map((a) => a.id), [pageRows]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <DashboardHeader
            title="Attendance"
            icon={CalendarCheck}
            hint="Clock in / Clock out from a row records the shift's own start or end as on time. Use Edit, or Mark on the rota, to record a different time."
            description="Track workforce attendance for today and take action when needed."
            actions={
              <div className="flex gap-2">
                <Button variant="outline" onClick={refreshAll} disabled={loading}>
                  <RefreshCw className={cn('size-4', loading && 'animate-spin')} />
                  {loading ? 'Loading...' : 'Refresh'}
                </Button>
                <Dialog open={bookOpen} onOpenChange={setBookOpen}>
                  {canCreateMod ? (
                    <DialogTrigger asChild>
                      <Button>
                        <Plus className="size-4 mr-2" />
                        Clock In / Out
                      </Button>
                    </DialogTrigger>
                  ) : null}
                  <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                      <DialogTitle>Clock staff in or out</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                      <p className="text-sm text-muted-foreground">
                        Records the clock in or clock out for the selected assignment, at the shift time (on time) or now.
                      </p>
                      <div className="space-y-1">
                        <Label>Filter by staff</Label>
                        <SearchableSelect
                          value={bookGuardId || ''}
                          onChange={(v) => setBookGuardId(v)}
                          options={guardOptions}
                          noneOption={{ value: '', label: 'All staff' }}
                          placeholder="All staff"
                          searchPlaceholder="Search staff…"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>
                          Assignment <span className="text-destructive">*</span>
                        </Label>
                        <SearchableSelect
                          value={bookAssignmentId}
                          onChange={setBookAssignmentId}
                          options={assignmentOptions}
                          placeholder="Select assignment"
                          searchPlaceholder="Search assignment…"
                          emptyText="No assignments found"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>Action</Label>
                        <div className="flex rounded-md border overflow-hidden">
                          <button
                            type="button"
                            className={`flex-1 py-2 text-sm font-medium transition-colors ${!bookOff ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:bg-accent'}`}
                            onClick={() => setBookOff(false)}
                          >
                            Clock In
                          </button>
                          <button
                            type="button"
                            className={`flex-1 py-2 text-sm font-medium transition-colors ${bookOff ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:bg-accent'}`}
                            onClick={() => setBookOff(true)}
                          >
                            Clock Out
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label>Time to record</Label>
                        <div className="flex rounded-md border overflow-hidden">
                          <button
                            type="button"
                            className={`flex-1 py-2 text-sm font-medium transition-colors ${bookAtShift ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:bg-accent'}`}
                            onClick={() => setBookAtShift(true)}
                          >
                            Shift {bookOff ? 'end' : 'start'} (on time)
                          </button>
                          <button
                            type="button"
                            className={`flex-1 py-2 text-sm font-medium transition-colors ${!bookAtShift ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:bg-accent'}`}
                            onClick={() => setBookAtShift(false)}
                          >
                            Now
                          </button>
                        </div>
                      </div>
                      <Button className="w-full" onClick={handleBook} disabled={submitting || !bookAssignmentId}>
                        {submitting ? 'Saving…' : bookOff ? 'Clock Out' : 'Clock In'}
                      </Button>
                    </div>
                  </DialogContent>
                </Dialog>
              </div>
            }
          />

          <ModuleTabs
            tabs={[
              { id: 'overview', label: 'Overview', icon: LayoutGrid },
              {
                id: 'today',
                icon: CalendarCheck,
                label: `Today (${openRows.length})`,
              },
              { id: 'whos_in', label: 'Who’s in', icon: UserCheck },
              { id: 'records', label: 'Records', icon: Layers },
              {
                id: 'exceptions',
                icon: AlertTriangle,
                label: `Exceptions (${exceptionTotal})`,
              },
              { id: 'breakdown', label: 'By site / staff', icon: Users },
              { id: 'history', label: 'History', icon: History },
              // Set up by the office; the API refuses staff and client logins.
              ...(isPortalRole(permUser)
                ? []
                : [
                    ...(canModule(permUser, 'sites', 'view')
                      ? [{ id: 'locations' as const, label: 'Clock-in locations', icon: MapPin }]
                      : []),
                    { id: 'rules' as const, label: 'Clock-in rules', icon: SlidersHorizontal },
                  ]),
            ]}
            value={tab}
            onChange={setTab}
          />

          {tab === 'whos_in' && <WhosInBoard />}
          {tab === 'locations' && <ClockLocations canEdit={canModule(permUser, 'sites', 'edit')} />}
          {tab === 'rules' && <ClockRules canEdit={canModule(permUser, 'billing', 'profile_edit')} />}

          {tab !== 'whos_in' && tab !== 'locations' && tab !== 'rules' && <FigureCards cards={figures} />}

          {(tab === 'records' || tab === 'history' || tab === 'breakdown' || tab === 'exceptions') && (
            <FilterBar
              onClear={hasActiveFilters ? () => setFilters(EMPTY_ATT_FILTERS) : undefined}
            >
              <FilterField label="Site" className="min-w-[180px]">
                <SearchableSelect
                  value={filters.siteId}
                  onChange={(v) => setFilter('siteId', v)}
                  options={siteOptions}
                  noneOption={{ value: '', label: 'All sites' }}
                  placeholder="All sites"
                  searchPlaceholder="Search sites…"
                />
              </FilterField>
              <FilterField label="Staff" className="min-w-[180px]">
                <SearchableSelect
                  value={filters.guardId}
                  onChange={(v) => setFilter('guardId', v)}
                  options={guardOptions}
                  noneOption={{ value: '', label: 'All staff' }}
                  placeholder="All staff"
                  searchPlaceholder="Search staff…"
                />
              </FilterField>
              <FilterField label="From">
                <Input type="date" value={filters.dateFrom} onChange={(e) => setFilter('dateFrom', e.target.value)} />
              </FilterField>
              <FilterField label="To">
                <Input type="date" value={filters.dateTo} onChange={(e) => setFilter('dateTo', e.target.value)} />
              </FilterField>
              <FilterField label="Status" className="min-w-[180px]">
                <Select
                  value={filters.status || 'all'}
                  onValueChange={(v) => setFilter('status', (v === 'all' ? '' : v) as AttStatusFilter)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="All statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    {ATT_STATUS_FILTERS.map((o) => (
                      <SelectItem key={o.value || 'all'} value={o.value || 'all'}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FilterField>
              <FilterField label="Search" className="min-w-[200px] flex-1">
                <Input
                  placeholder="Staff, site, note…"
                  value={filters.search}
                  onChange={(e) => setFilter('search', e.target.value)}
                />
              </FilterField>
            </FilterBar>
          )}

          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="grid gap-5 xl:grid-cols-3">
                <LiveActivityTable
                  className="xl:col-span-2"
                  rows={liveRows}
                  now={now.getTime()}
                  loading={!live}
                  online={liveOnline}
                  onViewAll={() => setTab('today')}
                />
                <LiveSites rows={liveRows} loading={!live} onViewDetails={() => setTab('breakdown')} />
              </div>
              <div className="grid gap-5 xl:grid-cols-2">
                <DueNowPanel rows={openRows} now={now.getTime()} loading={!live} {...bookProps} />
                <UpcomingPanel rows={upcomingRows} loading={!live} />
              </div>

              <h2 className="pt-2 text-lg font-semibold tracking-tight">Attendance summary</h2>
              <StatCards cards={secondaryStats} />

              {loading ? (
                <InlineKpiTableSkeleton />
              ) : filtered.length > 0 ? (
                <StatusPieChart
                  data={[
                    { name: 'On Time', value: metrics.onTime },
                    { name: 'Late', value: metrics.late },
                    { name: 'Last-Minute Booking', value: metrics.lastMinute },
                    { name: 'No Show', value: metrics.noShow },
                    { name: 'Others - Paid', value: metrics.cancelledPaid },
                    { name: 'Others - Not Paid', value: metrics.cancelledNotPaid },
                    { name: 'Finished Early', value: metrics.finishedEarly },
                    { name: 'Overtime', value: metrics.overtime },
                  ].filter((d) => d.value > 0)}
                  title="Attendance by status"
                />
              ) : (
                <ResultsCard title="Attendance overview" count={0}>
                  <p className="p-8 text-center text-sm text-muted-foreground">
                    No attendance in the current filter. Book a shift or widen the date range.
                  </p>
                </ResultsCard>
              )}

              <QuickLinks
                links={[
                  {
                    key: 'rota',
                    title: 'Rotas & shifts',
                    description: 'Attendance is marked against published shifts.',
                    icon: Calendar,
                    tone: 'neutral',
                    action: { label: 'Open rotas', href: '/rota' },
                  },
                  {
                    key: 'payroll',
                    title: 'Payroll',
                    description: 'On time, Late, Last-Minute Booking and Others - Paid feed payable hours.',
                    icon: PoundSterling,
                    tone: 'positive',
                    action: { label: 'Open payroll', href: '/payroll' },
                  },
                  {
                    key: 'staff',
                    title: 'Employee hub',
                    description: 'Absence, lateness and employment records.',
                    icon: Users,
                    tone: 'info',
                    action: { label: 'Open employees', href: '/guards' },
                  },
                ]}
              />
            </div>
          )}

          {tab === 'today' && (
            <div className="grid items-start gap-5 xl:grid-cols-3">
              <div className="min-w-0 space-y-5 xl:col-span-2">
                <TodayPanel rows={liveRows} now={now.getTime()} loading={!live} {...bookProps} />
                <UpcomingPanel rows={upcomingRows} loading={!live} />
              </div>
              <LiveActivityFeed
                rows={liveRows}
                now={now.getTime()}
                loading={!live}
                online={liveOnline}
                onViewAll={() => setTab('records')}
              />
            </div>
          )}

          {tab === 'exceptions' && (
            <div className="space-y-6">
              <div id="not-booked-on" className="scroll-mt-20">
              <ResultsCard title="Not Booked On" count={exceptions.notBookedOn.length}>
                <div className="overflow-x-auto p-4">
                  {exceptions.notBookedOn.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">All started shifts have a book-on.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Staff</TableHead>
                          <TableHead>Site</TableHead>
                          <TableHead>Shift</TableHead>
                          <TableHead className="w-28" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {exceptions.notBookedOn.map((e) => (
                          <TableRow key={`on-${e.assignment_id}`} className="bg-destructive/5">
                            <TableCell>{e.date}</TableCell>
                            <TableCell className="font-medium">{e.guard_name}</TableCell>
                            <TableCell>{e.site_name}</TableCell>
                            <TableCell>
                              {e.shift_start || '?'}–{e.shift_end || '?'}
                            </TableCell>
                            <TableCell>
                              {canCreateMod ? (
                                <Button size="sm" variant="outline" className="h-7" disabled={quickBusy === e.assignment_id} onClick={() => openBookOn(e.assignment_id)}>
                                  Clock in
                                </Button>
                              ) : (
                                '—'
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </ResultsCard>
              </div>

              <div id="not-booked-off" className="scroll-mt-20">
              <ResultsCard title="Not Booked Off" count={exceptions.notBookedOff.length}>
                <div className="overflow-x-auto p-4">
                  {exceptions.notBookedOff.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">No open book-offs for ended shifts.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Staff</TableHead>
                          <TableHead>Site</TableHead>
                          <TableHead>Shift</TableHead>
                          <TableHead className="w-28" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {exceptions.notBookedOff.map((e) => (
                          <TableRow key={`off-${e.assignment_id}`} className="bg-amber-500/10">
                            <TableCell>{e.date}</TableCell>
                            <TableCell className="font-medium">{e.guard_name}</TableCell>
                            <TableCell>{e.site_name}</TableCell>
                            <TableCell>
                              {e.shift_start || '?'}–{e.shift_end || '?'}
                            </TableCell>
                            <TableCell>
                              {canCreateMod ? (
                                <Button size="sm" variant="outline" className="h-7" disabled={quickBusy === e.assignment_id} onClick={() => openBookOff(e.assignment_id)}>
                                  Clock out
                                </Button>
                              ) : (
                                '—'
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </ResultsCard>
              </div>

              <ResultsCard
                title="Late / No Show"
                count={filtered.filter((a) => ['late', 'no_show'].includes(normalizeAttStatus(a.status) || '')).length}
              >
                <div className="overflow-x-auto p-4">
                  {filtered.filter((a) => ['late', 'no_show'].includes(normalizeAttStatus(a.status) || '')).length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">No late or no-show records in this filter.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Staff</TableHead>
                          <TableHead>Site</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Note</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filtered
                          .filter((a) => ['late', 'no_show'].includes(normalizeAttStatus(a.status) || ''))
                          .map((a) => (
                            <TableRow key={a.id} className="bg-destructive/5">
                              <TableCell>{shiftDateOf(a)}</TableCell>
                              <TableCell className="font-medium">
                                {a.guard_name || guardMap.get(a.guard_id) || `#${a.guard_id}`}
                              </TableCell>
                              <TableCell>{a.site_name || '—'}</TableCell>
                              <TableCell>
                                <Pill tone={statusTone(a.status)}>{displayStatus(a)}</Pill>
                              </TableCell>
                              <TableCell className="max-w-[240px] truncate">{a.note || '—'}</TableCell>
                              <TableCell className="text-right">
                                {canEditMod ? (
                                  <Button variant="ghost" size="sm" onClick={() => openEdit(a)}>
                                    <Pencil className="size-4" />
                                  </Button>
                                ) : null}
                              </TableCell>
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </ResultsCard>
            </div>
          )}

          {tab === 'breakdown' && (
            <div className="space-y-6">
              <ResultsCard title="By site" count={siteGroups.length}>
                <div className="overflow-x-auto p-4">
                  {siteGroups.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">No attendance in this filter.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Site</TableHead>
                          <TableHead>Shifts</TableHead>
                          <TableHead>Staff</TableHead>
                          <TableHead>On Time</TableHead>
                          <TableHead>Late</TableHead>
                          <TableHead>No Show</TableHead>
                          <TableHead>Early</TableHead>
                          <TableHead>OT</TableHead>
                          <TableHead>Late Off</TableHead>
                          <TableHead>Cancel Paid</TableHead>
                          <TableHead>Cancel Not Paid</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {siteGroups.map((g) => (
                          <TableRow key={g.key}>
                            <TableCell className="font-medium">{g.label}</TableCell>
                            <TableCell>{g.total}</TableCell>
                            <TableCell>{g.staff}</TableCell>
                            <TableCell>{g.onTime}</TableCell>
                            <TableCell className={g.late >= 3 ? 'text-destructive font-semibold' : ''}>{g.late}</TableCell>
                            <TableCell className={g.noShow ? 'text-destructive font-semibold' : ''}>{g.noShow}</TableCell>
                            <TableCell>{g.finishedEarly}</TableCell>
                            <TableCell>{g.overtime}</TableCell>
                            <TableCell>{g.lateBookOff}</TableCell>
                            <TableCell>{g.cancelledPaid}</TableCell>
                            <TableCell>{g.cancelledNotPaid}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </ResultsCard>

              <ResultsCard title="By staff" count={staffGroups.length}>
                <div className="overflow-x-auto p-4">
                  {staffGroups.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">No attendance in this filter.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Staff</TableHead>
                          <TableHead>Shifts</TableHead>
                          <TableHead>On Time</TableHead>
                          <TableHead>Late</TableHead>
                          <TableHead>No Show</TableHead>
                          <TableHead>Early</TableHead>
                          <TableHead>OT</TableHead>
                          <TableHead>Late Off</TableHead>
                          <TableHead>Cancel Paid</TableHead>
                          <TableHead>Cancel Not Paid</TableHead>
                          <TableHead>Booked On</TableHead>
                          <TableHead>Booked Off</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {staffGroups.map((g) => {
                          const lateHighlight = g.late >= 3;
                          return (
                            <TableRow
                              key={g.key}
                              className={cn(lateHighlight && 'bg-destructive/5', g.noShow > 0 && 'bg-amber-500/5')}
                            >
                              <TableCell className="font-medium">
                                <div className="flex flex-col gap-0.5">
                                  <span>{g.label}</span>
                                  {lateHighlight ? (
                                    <span className="text-xs font-medium text-destructive">
                                      {g.late}+ lates in filtered period
                                    </span>
                                  ) : null}
                                </div>
                              </TableCell>
                              <TableCell>{g.total}</TableCell>
                              <TableCell>{g.onTime}</TableCell>
                              <TableCell className={lateHighlight ? 'text-destructive font-semibold' : ''}>{g.late}</TableCell>
                              <TableCell className={g.noShow ? 'text-destructive font-semibold' : ''}>{g.noShow}</TableCell>
                              <TableCell>{g.finishedEarly}</TableCell>
                              <TableCell>{g.overtime}</TableCell>
                              <TableCell>{g.lateBookOff}</TableCell>
                              <TableCell>{g.cancelledPaid}</TableCell>
                              <TableCell>{g.cancelledNotPaid}</TableCell>
                              <TableCell>{g.bookedOn}</TableCell>
                              <TableCell>{g.bookedOff}</TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </ResultsCard>
            </div>
          )}

          {(tab === 'records' || tab === 'history') && (
            <ResultsCard
              title={tab === 'history' ? 'Attendance history' : 'Attendance records'}
              count={total}
              pageSize={pageSize}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            >
              <div className="p-4">
                {tab === 'history' ? (
                  <p className="mb-3 text-xs text-muted-foreground">
                    Past shifts before today. Use date filters to narrow the period.
                  </p>
                ) : null}
                {loading ? (
                  <InlineKpiTableSkeleton />
                ) : total === 0 ? (
                  <div className="py-12 text-center text-muted-foreground">
                    {hasActiveFilters
                      ? 'No records match your filter.'
                      : tab === 'history'
                        ? 'No historical attendance in this filter.'
                        : 'No attendance records yet. Click "Book Attendance" to get started.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    {canBulk ? (
                      <BulkActionBar selection={selection} noun="attendance record" allIds={bulkAllIds}>
                        <BulkDeleteButton
                          selection={selection}
                          noun="attendance record"
                          deleteOne={(id) => api.attendance.delete(id)}
                          onDone={refreshAll}
                          description="Any the server won’t allow are skipped and listed afterwards. This cannot be undone."
                        />
                      </BulkActionBar>
                    ) : null}
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {canBulk ? (
                            <TableHead className="w-8">
                              <SelectAllCheckbox selection={selection} ids={bulkPageIds} />
                            </TableHead>
                          ) : null}
                          <SortableHead label="Staff" colKey="guard" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Site" colKey="site" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <TableHead>Location</TableHead>
                          <SortableHead label="Date" colKey="date" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <TableHead>Flags</TableHead>
                          <SortableHead label="Note" colKey="note" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Booked On" colKey="on" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Booked Off" colKey="off" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <TableHead className="text-right">Scheduled</TableHead>
                          <TableHead className="text-right">Actual</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pageRows.map((a) => {
                          const lateN = lateCountFor(a, lateCounts);
                          const highlight = hasLateHighlight(a, lateCounts);
                          const noShow = normalizeAttStatus(a.status) === 'no_show';
                          return (
                            <TableRow
                              key={a.id}
                              className={cn(
                                highlight && 'bg-destructive/5',
                                noShow && 'bg-amber-500/10',
                                isCancelledStatus(a.status) && 'bg-slate-500/5'
                              )}
                            >
                              {canBulk ? (
                                <TableCell className="w-8">
                                  <RowCheckbox selection={selection} id={a.id} label={`Select attendance ${a.id}`} />
                                </TableCell>
                              ) : null}
                              <TableCell className="whitespace-nowrap font-medium">
                                <div className="flex flex-col gap-0.5">
                                  <span>{a.guard_name || guardMap.get(a.guard_id) || `Guard #${a.guard_id}`}</span>
                                  {highlight ? (
                                    <span className="text-xs font-medium text-destructive">
                                      {lateN} lates in {shiftDateOf(a).slice(0, 7) || 'month'}
                                    </span>
                                  ) : null}
                                </div>
                              </TableCell>
                              <TableCell className="whitespace-nowrap">{a.site_name || '—'}</TableCell>
                              <TableCell className="max-w-[220px] text-sm">
                                {(() => {
                                  const loc = attendanceLocation(a);
                                  const hasLoc = Boolean(loc.name) || loc.lat != null;
                                  if (!hasLoc && !a.clock_in_method && !a.clock_out_method) return '—';
                                  return (
                                    <div className="min-w-0 space-y-1">
                                      {hasLoc ? (
                                        <div className="truncate font-medium" title={loc.name}>
                                          {loc.name || 'GPS'}
                                        </div>
                                      ) : null}
                                      {loc.lat != null && loc.lng != null ? (
                                        <div className="truncate text-xs text-muted-foreground tabular-nums">
                                          {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}
                                        </div>
                                      ) : null}
                                      <div className="flex flex-wrap gap-1 empty:hidden">
                                        <ClockMethodBadge method={a.clock_in_method} distance={a.clock_in_distance_m} event="In" />
                                        <ClockMethodBadge method={a.clock_out_method} distance={a.clock_out_distance_m} event="Out" />
                                      </div>
                                    </div>
                                  );
                                })()}
                              </TableCell>
                              <TableCell className="whitespace-nowrap text-sm">
                                {shiftDateOf(a) || '—'}
                                {a.shift_start ? (
                                  <span className="text-muted-foreground">
                                    {' '}
                                    {a.shift_start}–{a.overtime_end || a.shift_end || '?'}
                                  </span>
                                ) : null}
                              </TableCell>
                              <TableCell>
                                {a.status ? (
                                  <div className="flex flex-col gap-1">
                                    <Pill dot tone={statusTone(a.status)}>
                                      {displayStatus(a)}
                                    </Pill>
                                    {hasAgreedHours(a.status) && a.paid_hours != null ? (
                                      <span className="text-xs text-muted-foreground">
                                        Paid: {Number(a.paid_hours).toFixed(2)}h
                                        {a.client_hours != null
                                          ? ` · Client: ${Number(a.client_hours).toFixed(2)}h`
                                          : ''}
                                      </span>
                                    ) : null}
                                  </div>
                                ) : (
                                  <Pill tone="muted">Pending</Pill>
                                )}
                              </TableCell>
                              <TableCell className="space-y-1 text-xs">
                                {a.has_early_finish ? <div><Pill tone="warning">Finished early</Pill></div> : null}
                                {a.has_overtime ? <div><Pill tone="info">Overtime</Pill></div> : null}
                                {a.late_book_off ? (
                                  <div>
                                    <Pill tone="warning">
                                      {a.late_off_minutes ? `Late booked off ${lateSpan(a.late_off_minutes)}` : 'Late booked off'}
                                    </Pill>
                                    {a.booked_off_at ? null : <div className="mt-0.5 text-muted-foreground">Did not book off</div>}
                                  </div>
                                ) : null}
                                {a.late_minutes ? (
                                  <div>
                                    <Pill tone="danger">
                                      {lateMinutesLabel(a.late_minutes) || `Late ${a.late_minutes}m`}
                                    </Pill>
                                  </div>
                                ) : null}
                                {!a.has_early_finish && !a.has_overtime && !a.late_book_off && !a.late_minutes ? '—' : null}
                              </TableCell>
                              <TableCell className="max-w-[180px] truncate text-sm" title={a.note ?? undefined}>
                                {a.note?.trim() ? a.note : '—'}
                              </TableCell>
                              <TableCell className="whitespace-nowrap text-sm">
                                {a.booked_at ? formatDateTimeUK(a.booked_at) : '—'}
                              </TableCell>
                              <TableCell className="whitespace-nowrap text-sm">
                                {a.booked_off_at ? formatDateTimeUK(a.booked_off_at) : '—'}
                              </TableCell>
                              <TableCell className="text-right tabular-nums text-sm">
                                {a.scheduled_hours != null ? `${Number(a.scheduled_hours).toFixed(2)}h` : '—'}
                              </TableCell>
                              <TableCell className="text-right tabular-nums text-sm">
                                {a.actual_hours != null ? `${Number(a.actual_hours).toFixed(2)}h` : '—'}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="flex justify-end gap-1">
                                  {canEditMod ? (
                                    <Button variant="ghost" size="sm" onClick={() => openEdit(a)} title="Edit">
                                      <Pencil className="size-4" />
                                    </Button>
                                  ) : null}
                                  {canDeleteMod ? (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                      onClick={() => handleDelete(a.id)}
                                      title="Delete"
                                    >
                                      <Trash2 className="size-4" />
                                    </Button>
                                  ) : null}
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
                {total > 0 ? (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                    <ShowingCount rangeStart={rangeStart} rangeEnd={rangeEnd} total={total} noun="records" />
                    <TablePaginationBar
                      safePage={safePage}
                      pageCount={pageCount}
                      total={total}
                      pageSize={pageSize}
                      rangeStart={rangeStart}
                      rangeEnd={rangeEnd}
                      onPageChange={setPage}
                    />
                  </div>
                ) : null}
              </div>
            </ResultsCard>
          )}

          <Dialog open={!!editRec} onOpenChange={(open) => !open && setEditRec(null)}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Edit attendance</DialogTitle>
              </DialogHeader>
              {editRec && (
                <div className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    {editRec.guard_name || guardMap.get(editRec.guard_id) || `Guard #${editRec.guard_id}`} · Assignment #
                    {editRec.assignment_id}
                    {editRec.site_name ? ` · ${editRec.site_name}` : ''}
                  </p>
                  <div className="space-y-1">
                    <Label>Status</Label>
                    <Select value={editStatus} onValueChange={setEditStatus}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {STATUS_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {isCancelledStatus(editStatus) ? (
                    <div className="space-y-1">
                      <Label>Reason</Label>
                      <Select value={editReason} onValueChange={setEditReason}>
                        <SelectTrigger aria-label="Reason">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CANCEL_REASON_OPTS.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                  {hasAgreedHours(editStatus) ? (
                    <>
                      <div className="space-y-1">
                        <Label>
                          How many hours were agreed for payment?<span className="text-destructive"> *</span>
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          max={24}
                          step="0.25"
                          inputMode="decimal"
                          value={editPaidHours}
                          onChange={(e) => setEditPaidHours(e.target.value)}
                          placeholder="Agreed Paid Hours"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>
                          How many hours were agreed with the client?<span className="text-destructive"> *</span>
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          max={24}
                          step="0.25"
                          inputMode="decimal"
                          value={editClientHours}
                          onChange={(e) => setEditClientHours(e.target.value)}
                          placeholder="Agreed Client Hours"
                        />
                      </div>
                    </>
                  ) : null}
                  <div className="space-y-1">
                    <Label>
                      Note
                      {editStatus !== 'on_time' ? <span className="text-destructive"> *</span> : ' (optional)'}
                    </Label>
                    <Textarea
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      placeholder={
                        isCancelledStatus(editStatus)
                          ? 'What happened'
                          : editStatus === 'on_time'
                            ? 'Optional note'
                            : 'Required for Late / Absent / No show'
                      }
                      rows={3}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Booked on (date)</Label>
                      <Input
                        type="date"
                        value={splitLocalInput(editBookedAt).date}
                        max={maxLocalDateTime().slice(0, 10)}
                        onChange={(e) => {
                          setEditBookedAt(joinLocalInput(e.target.value, splitLocalInput(editBookedAt).time));
                          if (editDateError) setEditDateError('');
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Booked on (time)</Label>
                      <TimeHmField
                        aria-label="Booked on time"
                        value={splitLocalInput(editBookedAt).time}
                        onChange={(time) => {
                          const date = splitLocalInput(editBookedAt).date || maxLocalDateTime().slice(0, 10);
                          setEditBookedAt(joinLocalInput(date, time));
                          if (editDateError) setEditDateError('');
                        }}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Booked off (date)</Label>
                      <Input
                        type="date"
                        value={splitLocalInput(editBookedOffAt).date}
                        max={maxLocalDateTime().slice(0, 10)}
                        onChange={(e) => {
                          setEditBookedOffAt(joinLocalInput(e.target.value, splitLocalInput(editBookedOffAt).time));
                          if (editDateError) setEditDateError('');
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Booked off (time)</Label>
                      <TimeHmField
                        aria-label="Booked off time"
                        value={splitLocalInput(editBookedOffAt).time}
                        onChange={(time) => {
                          const date = splitLocalInput(editBookedOffAt).date || maxLocalDateTime().slice(0, 10);
                          setEditBookedOffAt(joinLocalInput(date, time));
                          if (editDateError) setEditDateError('');
                        }}
                      />
                    </div>
                  </div>
                  {editDateError ? <p className="text-sm text-destructive">{editDateError}</p> : null}
                  <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => setEditRec(null)}>
                      Cancel
                    </Button>
                    <Button type="button" onClick={() => void handleEditSave()} disabled={submitting}>
                      {submitting ? 'Saving…' : 'Save changes'}
                    </Button>
                  </DialogFooter>
                </div>
              )}
            </DialogContent>
          </Dialog>
        </ModulePage>
      </AppShell>
    </ProtectedRoute>
  );
}
