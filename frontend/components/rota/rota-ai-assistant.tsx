'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Popover } from 'radix-ui';
import {
  AlertTriangle,
  Bot,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Lightbulb,
  Loader2,
  RotateCcw,
  Settings2,
  Sparkles,
  User,
  Users,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { api } from '@/lib/api';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { toast, toastMutationError } from '@/lib/toast';
import type { RotaAiRow } from '@/lib/types';
import { cn } from '@/lib/utils';
import { stackTable } from '@/lib/stacked-table';

/** `guard_id` is null only for a vacant shift. */
export type RotaAiApplyRow = RotaAiRow & { site_id: number; shift_start: string; shift_end: string };

export type RotaAiOptions = {
  /** Leave rows unticked when they clash with this rota or another published one. */
  checkClashes: boolean;
  /** Put people who are not on this rota yet onto it; otherwise their rows are skipped. */
  addMissingStaff: boolean;
  showHours: boolean;
  /** People named in the request who are not in Staff are created there, then put on the rota. */
  createStaff: boolean;
};

type Props = {
  /** Whether this user may add people to Staff. */
  canCreateStaff: boolean;
  /** Creates one staff record from a typed name and returns it. */
  onCreateStaff: (name: string) => Promise<{ id: number; name: string }>;
  planId: number | null;
  rotaDays: string[];
  staff: { id: string; name: string }[];
  sites: { id: number; name: string; color?: string | null }[];
  /** A clash with a shift already on this rota (draft or published), or null. */
  rotaClash: (guardId: string, dk: string, start: string, end: string) => string | null;
  onApply: (rows: RotaAiApplyRow[], opts: RotaAiOptions) => { added: number; skipped: number };
  onClose: () => void;
};

const EXAMPLES = [
  {
    icon: User,
    title: 'Single employee',
    text: 'Create a shift for Alex at North Gate on 2026-11-20 08:00-16:00.',
  },
  {
    icon: Users,
    title: 'Multiple employees',
    text: 'Schedule Alex and Jordan at North Gate Monday 09:00-17:00.',
  },
  {
    icon: CalendarRange,
    title: 'Several dates',
    text: 'Create a shift for Sarah at Warehouse on 2026-11-03 20:00-08:00, 2026-11-04 20:00-08:00 and 2026-11-05 20:00-08:00.',
  },
];

const STEPS = [
  'Name the staff member(s) and site as they are in ControlOps (small spelling slips are fine).',
  'Add the date(s): 2026-11-20, 20/11, 20 November, Monday, tomorrow, or Monday to Friday.',
  'Add the times: 09:00-17:00, 9am-5pm or 20:00-08:00 for a night.',
  'Paste as many lines as you like, check the list, then add the shifts. Publish the rota as usual.',
];

function hoursOf(start: string | null, end: string | null) {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  let m = eh * 60 + em - (sh * 60 + sm);
  if (m <= 0) m += 24 * 60;
  return m / 60;
}

const NEW_STAFF = '__new__';
const nameKey = (n: string) => n.trim().toLowerCase().replace(/\s+/g, ' ');

const fmtHours = (h: number) => `${Math.floor(h)}h${Math.round((h % 1) * 60) ? ` ${Math.round((h % 1) * 60)}m` : ''}`;

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Popover.Portal>
      <Popover.Content
        align="end"
        sideOffset={6}
        collisionPadding={8}
        className="rota-density z-[90] w-[min(26rem,calc(100vw-1rem))] rounded-xl border bg-popover p-4 text-popover-foreground shadow-md"
      >
        <h3 className="mb-3 text-sm font-semibold">{title}</h3>
        {children}
      </Popover.Content>
    </Popover.Portal>
  );
}

export function RotaAiAssistant({ canCreateStaff, onCreateStaff, planId, rotaDays, staff, sites, rotaClash, onApply, onClose }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<RotaAiRow[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [opts, setOpts] = useState<RotaAiOptions>({
    checkClashes: true,
    addMissingStaff: true,
    showHours: true,
    createStaff: true,
  });
  const [adding, setAdding] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  /** Rows marked by hand as somebody new, though similar names exist in Staff. */
  const [markedNew, setMarkedNew] = useState<Set<string>>(new Set());

  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const staffOptions = useMemo(() => staff.map((s) => ({ value: s.id, label: s.name })), [staff]);
  const siteOptions = useMemo(() => sites.map((s) => ({ value: String(s.id), label: s.name })), [sites]);

  const OPTIONS = [
    ['checkClashes', 'Check for scheduling clashes'],
    ['addMissingStaff', 'Add staff not on this rota yet'],
    ...(canCreateStaff ? [['createStaff', 'Create people who are not in Staff yet'] as const] : []),
    ['showHours', 'Show total hours summary'],
  ] as const;

  /** A name with nobody like it in Staff is taken as new; one with near matches is asked about. */
  const isNew = (r: RotaAiRow) =>
    canCreateStaff &&
    opts.createStaff &&
    opts.addMissingStaff &&
    !r.guard_id &&
    !r.vacant &&
    (!r.guard_options.length || markedNew.has(r.typed_name));

  /** What stops a row being added, worst first; empty when it is ready. */
  const problems = (r: RotaAiRow) => {
    const out: { tone: 'block' | 'clash'; text: string }[] = [];
    if (!r.guard_id && !r.vacant && !isNew(r)) {
      out.push({
        tone: 'block',
        text: r.guard_options.length ? `Pick who “${r.typed_name}” is` : `No staff called “${r.typed_name}”`,
      });
    }
    if (!r.site_id) {
      out.push({
        tone: 'block',
        text: r.site_options.length ? `Pick the site for “${r.typed_site}”` : `No site called “${r.typed_site}”`,
      });
    }
    r.issues.forEach((t) => out.push({ tone: 'block', text: t }));
    if (opts.checkClashes) {
      r.clashes.forEach((t) => out.push({ tone: 'clash', text: t }));
      if (r.guard_id && r.shift_start && r.shift_end) {
        const c = rotaClash(String(r.guard_id), r.date, r.shift_start, r.shift_end);
        if (c) out.push({ tone: 'clash', text: c });
      }
    }
    return out;
  };
  const isReady = (r: RotaAiRow) => problems(r).length === 0;
  const canTick = (r: RotaAiRow) => problems(r).every((p) => p.tone === 'clash');

  const generate = async () => {
    if (!planId) {
      toast.error('Save the rota first, then use AI Rota.');
      return;
    }
    if (!text.trim()) {
      toast.warning('Type or paste what to put on the rota.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.rotaPlans.aiParse(planId, text);
      setRows(res.rows);
      setNotes(res.notes);
      setMarkedNew(new Set());
      setCollapsed(false);
      // Ready rows start ticked; anything with a problem waits for the user.
      const fresh = res.rows.filter((r) => {
        if (!(r.guard_id || r.vacant || (!r.guard_options.length && canCreateStaff && opts.createStaff && opts.addMissingStaff))) return false;
        if (!r.site_id || r.issues.length) return false;
        if (!opts.checkClashes) return true;
        if (r.clashes.length) return false;
        return !(r.guard_id && r.shift_start && r.shift_end && rotaClash(String(r.guard_id), r.date, r.shift_start, r.shift_end));
      });
      setPicked(new Set(fresh.map((r) => r.key)));
      if (!res.rows.length) toast.warning('No shifts found in that request. Try one of the Examples.');
    } catch (err) {
      toastMutationError(err);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setRows(null);
    setNotes([]);
    setPicked(new Set());
    setMarkedNew(new Set());
  };

  /** A pick applies to every row from the same typed name (or site) in the same line. */
  const pickGuard = (row: RotaAiRow, id: string) => {
    if (id === NEW_STAFF) {
      setMarkedNew((m) => new Set(m).add(row.typed_name));
      setRows((rs) =>
        rs ? rs.map((r) => (r.typed_name === row.typed_name ? { ...r, guard_id: null, guard_name: null, clashes: [] } : r)) : rs
      );
      return;
    }
    setMarkedNew((m) => {
      const next = new Set(m);
      next.delete(row.typed_name);
      return next;
    });
    const name = staff.find((s) => s.id === id)?.name ?? null;
    setRows((rs) =>
      rs
        ? rs.map((r) =>
            r.instruction === row.instruction && r.typed_name === row.typed_name
              ? { ...r, guard_id: id ? Number(id) : null, guard_name: name, clashes: [] }
              : r
          )
        : rs
    );
  };
  const pickSite = (row: RotaAiRow, id: string) => {
    const site = siteById.get(Number(id));
    setRows((rs) =>
      rs
        ? rs.map((r) =>
            r.instruction === row.instruction
              ? { ...r, site_id: site?.id ?? null, site_name: site?.name ?? null, site_color: site?.color ?? null }
              : r
          )
        : rs
    );
  };

  const chosen = (rows || []).filter((r) => picked.has(r.key) && canTick(r));
  const totalHours = chosen.reduce((n, r) => n + hoursOf(r.shift_start, r.shift_end), 0);
  const readyCount = (rows || []).filter(isReady).length;
  const attention = (rows || []).length - readyCount;

  const apply = async () => {
    const valid = chosen.filter((r) => r.site_id && r.shift_start && r.shift_end && (r.guard_id || r.vacant || isNew(r)));
    if (!valid.length) {
      toast.warning('Tick at least one shift to add.');
      return;
    }
    setAdding(true);
    const made = new Map<string, { id: number; name: string }>();
    let failed: unknown = null;
    try {
      for (const name of new Set(valid.filter(isNew).map((r) => r.typed_name))) {
        made.set(nameKey(name), made.get(nameKey(name)) ?? (await onCreateStaff(name)));
      }
    } catch (err) {
      failed = err;
    }
    const withStaff = (r: RotaAiRow): RotaAiRow => {
      const g = r.guard_id || r.vacant ? undefined : made.get(nameKey(r.typed_name));
      return g ? { ...r, guard_id: g.id, guard_name: g.name } : r;
    };
    // Anyone created stays matched, so trying again never makes them twice.
    if (made.size) setRows((rs) => (rs ? rs.map(withStaff) : rs));
    setAdding(false);
    if (failed) {
      toastMutationError(failed);
      return;
    }
    const ok = valid.map(withStaff).filter((r): r is RotaAiApplyRow => !!(r.guard_id || r.vacant));
    const { added, skipped } = onApply(ok, opts);
    if (added) {
      toast.success(
        `${added} shift${added === 1 ? '' : 's'} added to the rota as drafts${made.size ? ` · ${made.size} new staff created` : ''}${skipped ? ` · ${skipped} skipped` : ''}. Publish when ready.`,
        { duration: 6000 }
      );
      const done = new Set(ok.map((r) => r.key));
      setRows((rs) => {
        const left = rs ? rs.filter((r) => !done.has(r.key)) : [];
        return left.length ? left : null;
      });
      setPicked(new Set());
    } else {
      toast.warning('Nothing was added.');
    }
  };
  const newNames = new Set(chosen.filter(isNew).map((r) => nameKey(r.typed_name)));

  const cardTitle = 'flex items-center gap-2 text-sm font-semibold';

  return (
    <section className="rounded-xl border bg-card px-3 py-2.5 shadow-xs sm:px-4">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <Bot className="size-4" />
        </span>
        <h2 className="text-base font-bold leading-tight">AI Rota Assistant</h2>
        <p className="hidden border-l pl-3 text-sm text-muted-foreground lg:block">Generate draft shifts from a prompt</p>
        <div className="ml-auto flex items-center gap-1.5">
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button type="button" variant="outline" size="sm" title="How to use">
                <Lightbulb className="size-3.5 text-primary" />
                <span className="sr-only sm:not-sr-only">How to use</span>
              </Button>
            </Popover.Trigger>
            <Panel title="How to use">
              <ol className="space-y-2 text-sm">
                {STEPS.map((step, i) => (
                  <li key={i} className="flex gap-2.5">
                    <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                      {i + 1}
                    </span>
                    <span className="text-muted-foreground">{step}</span>
                  </li>
                ))}
              </ol>
            </Panel>
          </Popover.Root>
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button type="button" variant="outline" size="sm" title="Examples">
                <Sparkles className="size-3.5 text-primary" />
                <span className="sr-only sm:not-sr-only">Examples</span>
              </Button>
            </Popover.Trigger>
            <Panel title="Example prompts">
              <ul className="space-y-2">
                {EXAMPLES.map(({ icon: Icon, title, text: ex }) => (
                  <li key={title}>
                    <Popover.Close asChild>
                      <button
                        type="button"
                        className="flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        title="Use this example"
                        onClick={() => {
                          setCollapsed(false);
                          setText((t) => (t.trim() ? `${t.trimEnd()}\n${ex}` : ex));
                        }}
                      >
                        <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-semibold text-primary">{title}</span>
                          <span className="block text-xs text-muted-foreground">{ex}</span>
                        </span>
                        <Copy className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    </Popover.Close>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                Replace the sample names with people and sites from your company.
              </p>
            </Panel>
          </Popover.Root>
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button type="button" variant="outline" size="sm" title="Options">
                <Settings2 className="size-3.5 text-primary" />
                <span className="sr-only sm:not-sr-only">Options</span>
              </Button>
            </Popover.Trigger>
            <Panel title="Rota options">
              <div className="space-y-2.5 text-sm">
                {OPTIONS.map(([k, label]) => (
                  <label key={k} className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--primary)]"
                      checked={opts[k]}
                      onChange={(e) => setOpts((o) => ({ ...o, [k]: e.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
                <p className="pt-1 text-xs text-muted-foreground">
                  Overnight shifts (e.g. 20:00-08:00) and several dates per line always work.
                  {rotaDays.length === 2 ? ` This rota runs ${fmtShortDate(rotaDays[0])} to ${fmtShortDate(rotaDays[1])}.` : ''}
                </p>
              </div>
            </Panel>
          </Popover.Root>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand AI Rota' : 'Collapse AI Rota'}
            title={collapsed ? 'Expand' : 'Collapse'}
          >
            {collapsed ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label="Hide AI Rota" title="Hide. Your request is kept.">
            <X className="size-4" />
          </Button>
        </div>
      </header>

      {collapsed ? null : (
      <>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-start">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void generate();
          }}
          rows={text.includes('\n') ? 4 : 2}
          aria-label="Your request"
          placeholder="Create a shift for Alex at North Gate tomorrow 08:00-16:00. Paste as many lines as you like."
          className="max-h-[30vh] min-h-10 w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-1"
        />
        <div className="flex shrink-0 gap-2">
          <Button type="button" onClick={() => void generate()} disabled={busy || !text.trim()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {busy ? 'Reading…' : 'Generate Rota'}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              reset();
              setText('');
            }}
            disabled={busy || (!rows && !text)}
          >
            <RotateCcw className="size-4" />
            Reset
          </Button>
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Ctrl / ⌘ + Enter to generate · Draft shifts only</span>
        <span className="flex items-center gap-1.5">
          <CheckCircle2 className="size-3.5" />
          {OPTIONS.filter(([k]) => opts[k]).length} options enabled
        </span>
      </div>

      {rows ? (
        <div className="mt-2 border-t pt-2.5">
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
            <h3 className={cardTitle}>
              <CheckCircle2 className="size-4 text-primary" />
              Review shifts
            </h3>
            <span className="text-sm text-muted-foreground">
              {rows.length} found · <span className="text-emerald-700 dark:text-emerald-400">{readyCount} ready</span>
              {newNames.size ? <span className="text-sky-700 dark:text-sky-400"> · {newNames.size} new staff</span> : null}
              {attention ? <span className="text-amber-700 dark:text-amber-400"> · {attention} need attention</span> : null}
            </span>
          </div>
          {notes.length ? (
            <ul className="mb-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {notes.map((n, i) => (
                <li key={i} className="flex gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                  {n}
                </li>
              ))}
            </ul>
          ) : null}
          {rows.length ? (
            <div className="max-h-[34vh] overflow-auto rounded-lg border">
              <table ref={stackTable} className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-muted/90 text-left text-xs text-muted-foreground backdrop-blur">
                  <tr>
                    <th className="w-8 p-2">
                      <input
                        type="checkbox"
                        aria-label="Tick every shift that can be added"
                        checked={chosen.length > 0 && chosen.length === rows.filter(canTick).length}
                        onChange={(e) =>
                          setPicked(e.target.checked ? new Set(rows.filter(canTick).map((r) => r.key)) : new Set())
                        }
                      />
                    </th>
                    <th className="p-2">Staff</th>
                    <th className="p-2">Site</th>
                    <th className="p-2">Date</th>
                    <th className="p-2">Time</th>
                    {opts.showHours ? <th className="p-2 text-right">Hours</th> : null}
                    <th className="p-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const probs = problems(r);
                    const tickable = canTick(r);
                    return (
                      <tr key={r.key} className={cn('border-t align-top', !tickable && 'bg-muted/30')}>
                        <td className="p-2">
                          <input
                            type="checkbox"
                            aria-label={`Add ${r.guard_name || r.typed_name} on ${r.date}`}
                            disabled={!tickable}
                            checked={tickable && picked.has(r.key)}
                            onChange={() =>
                              setPicked((p) => {
                                const next = new Set(p);
                                if (!next.delete(r.key)) next.add(r.key);
                                return next;
                              })
                            }
                          />
                        </td>
                        <td className="min-w-[180px] p-2">
                          {r.vacant ? (
                            <span className="text-muted-foreground">Open shift (nobody yet)</span>
                          ) : r.guard_id && r.guard_options.length <= 1 ? (
                            <>
                              <span className="font-medium">{r.guard_name}</span>
                              {r.typed_name && r.typed_name.toLowerCase() !== (r.guard_name || '').toLowerCase() ? (
                                <span className="block text-xs text-muted-foreground">You typed “{r.typed_name}”</span>
                              ) : null}
                            </>
                          ) : (
                            <SearchableSelect
                              value={r.guard_id ? String(r.guard_id) : isNew(r) ? NEW_STAFF : ''}
                              onChange={(v) => pickGuard(r, v)}
                              noneOption={
                                canCreateStaff && opts.createStaff && opts.addMissingStaff
                                  ? { value: NEW_STAFF, label: `${r.typed_name} (new staff)` }
                                  : undefined
                              }
                              options={
                                r.guard_options.length
                                  ? [
                                      ...r.guard_options.map((o) => ({ value: String(o.id), label: o.name })),
                                      ...staffOptions.filter((o) => !r.guard_options.some((g) => String(g.id) === o.value)),
                                    ]
                                  : staffOptions
                              }
                              placeholder={`Who is “${r.typed_name}”?`}
                              searchPlaceholder="Search staff…"
                            />
                          )}
                        </td>
                        <td className="min-w-[170px] p-2">
                          {r.site_id ? (
                            <span className="flex items-center gap-1.5">
                              <span
                                className="size-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: r.site_color || 'var(--primary)' }}
                              />
                              {r.site_name}
                            </span>
                          ) : (
                            <SearchableSelect
                              value=""
                              onChange={(v) => pickSite(r, v)}
                              options={
                                r.site_options.length
                                  ? [
                                      ...r.site_options.map((o) => ({ value: String(o.id), label: o.name })),
                                      ...siteOptions.filter((o) => !r.site_options.some((s) => String(s.id) === o.value)),
                                    ]
                                  : siteOptions
                              }
                              placeholder={`Site for “${r.typed_site}”`}
                              searchPlaceholder="Search sites…"
                            />
                          )}
                        </td>
                        <td className="whitespace-nowrap p-2 tabular-nums">{fmtShortDate(r.date)}</td>
                        <td className="whitespace-nowrap p-2 tabular-nums">
                          {r.shift_start && r.shift_end ? `${r.shift_start}–${r.shift_end}` : '—'}
                        </td>
                        {opts.showHours ? (
                          <td className="whitespace-nowrap p-2 text-right tabular-nums">
                            {fmtHours(hoursOf(r.shift_start, r.shift_end))}
                          </td>
                        ) : null}
                        <td className="min-w-[200px] p-2 text-xs">
                          {probs.length ? (
                            <ul className="space-y-0.5">
                              {probs.map((p, i) => (
                                <li
                                  key={i}
                                  className={cn(
                                    'flex gap-1',
                                    p.tone === 'block'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-rose-700 dark:text-rose-400'
                                  )}
                                >
                                  <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                                  {p.text}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="size-3.5" />
                              {isNew(r) ? 'Ready. Will be created in Staff' : 'Ready'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">No shifts found. Try one of the Examples.</p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {chosen.length} shift{chosen.length === 1 ? '' : 's'} ticked
              {opts.showHours && chosen.length ? ` · ${fmtHours(totalHours)} in total` : ''}. Rows with a clash can still
              be ticked; rows with a problem need it fixing first.
              {newNames.size ? ' New staff are created with a name only; add their mobile and email under Staff.' : ''}
            </p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={reset}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void apply()} disabled={!chosen.length || adding}>
                {adding ? <Loader2 className="size-4 animate-spin" /> : null}
                Add {chosen.length || ''} shift{chosen.length === 1 ? '' : 's'} to rota{newNames.size ? `, create ${newNames.size} staff` : ''}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      </>
      )}
    </section>
  );
}
