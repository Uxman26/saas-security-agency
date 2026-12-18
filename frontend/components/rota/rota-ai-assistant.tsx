'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CalendarRange,
  CheckCircle2,
  ClipboardList,
  Copy,
  Lightbulb,
  Loader2,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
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

export type RotaAiApplyRow = RotaAiRow & { guard_id: number; site_id: number; shift_start: string; shift_end: string };

export type RotaAiOptions = {
  /** Leave rows unticked when they clash with this rota or another published one. */
  checkClashes: boolean;
  /** Put people who are not on this rota yet onto it; otherwise their rows are skipped. */
  addMissingStaff: boolean;
  showHours: boolean;
};

type Props = {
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

const fmtHours = (h: number) => `${Math.floor(h)}h${Math.round((h % 1) * 60) ? ` ${Math.round((h % 1) * 60)}m` : ''}`;

export function RotaAiAssistant({ planId, rotaDays, staff, sites, rotaClash, onApply, onClose }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<RotaAiRow[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [opts, setOpts] = useState<RotaAiOptions>({ checkClashes: true, addMissingStaff: true, showHours: true });

  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const staffOptions = useMemo(() => staff.map((s) => ({ value: s.id, label: s.name })), [staff]);
  const siteOptions = useMemo(() => sites.map((s) => ({ value: String(s.id), label: s.name })), [sites]);

  /** What stops a row being added, worst first; empty when it is ready. */
  const problems = (r: RotaAiRow) => {
    const out: { tone: 'block' | 'clash'; text: string }[] = [];
    if (!r.guard_id) {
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
      // Ready rows start ticked; anything with a problem waits for the user.
      const fresh = res.rows.filter((r) => {
        if (!r.guard_id || !r.site_id || r.issues.length) return false;
        if (!opts.checkClashes) return true;
        if (r.clashes.length) return false;
        return !(r.shift_start && r.shift_end && rotaClash(String(r.guard_id), r.date, r.shift_start, r.shift_end));
      });
      setPicked(new Set(fresh.map((r) => r.key)));
      if (!res.rows.length) toast.warning('No shifts found in that request. See the examples below.');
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
  };

  /** A pick applies to every row from the same typed name (or site) in the same line. */
  const pickGuard = (row: RotaAiRow, id: string) => {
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

  const apply = () => {
    const ok = chosen.filter(
      (r): r is RotaAiApplyRow => !!(r.guard_id && r.site_id && r.shift_start && r.shift_end)
    );
    if (!ok.length) {
      toast.warning('Tick at least one shift to add.');
      return;
    }
    const { added, skipped } = onApply(ok, opts);
    if (added) {
      toast.success(
        `${added} shift${added === 1 ? '' : 's'} added to the rota as drafts${skipped ? ` · ${skipped} skipped` : ''}. Publish when ready.`,
        { duration: 6000 }
      );
      const done = new Set(ok.map((r) => r.key));
      setRows((rs) => (rs ? rs.filter((r) => !done.has(r.key)) : rs));
      setPicked(new Set());
    } else {
      toast.warning('Nothing was added.');
    }
  };

  const card = 'rounded-xl border bg-card p-4 shadow-xs';
  const cardTitle = 'flex items-center gap-2 text-sm font-semibold';

  return (
    <section className="rounded-2xl border bg-gradient-to-br from-orange-50/80 via-background to-background p-4 dark:from-orange-950/20 sm:p-5">
      <header className="mb-4 flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Bot className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold leading-tight">AI Rota Assistant</h2>
          <p className="text-sm text-muted-foreground">
            Create rota shifts using simple language. Nothing is saved until you add them, and they stay drafts until you
            publish.
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close AI Rota">
          <X className="size-4" />
        </Button>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className={card}>
          <div className="mb-2 flex items-center justify-between">
            <h3 className={cardTitle}>
              <ClipboardList className="size-4 text-primary" />
              Your request
            </h3>
            <Button type="button" variant="outline" size="sm" onClick={() => setText('')} disabled={!text || busy}>
              <Trash2 className="size-3.5" />
              Clear
            </Button>
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void generate();
            }}
            rows={6}
            placeholder={
              'e.g. Create a shift for Alex at North Gate tomorrow 08:00-16:00\n' +
              'Paste as many lines as you like: one per person and site, with every date and time.'
            }
            className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => void generate()} disabled={busy || !text.trim()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
              {busy ? 'Reading…' : 'Generate Rota'}
            </Button>
            <Button type="button" variant="outline" onClick={reset} disabled={busy || !rows}>
              <RotateCcw className="size-4" />
              Reset
            </Button>
            <span className="text-xs text-muted-foreground">Ctrl / ⌘ + Enter to generate</span>
          </div>
        </div>

        <div className={card}>
          <h3 className={cn(cardTitle, 'mb-3')}>
            <Settings2 className="size-4 text-primary" />
            Rota options
          </h3>
          <div className="space-y-2.5 text-sm">
            {(
              [
                ['checkClashes', 'Check for scheduling clashes'],
                ['addMissingStaff', 'Add staff not on this rota yet'],
                ['showHours', 'Show total hours summary'],
              ] as const
            ).map(([k, label]) => (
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
        </div>
      </div>

      {rows ? (
        <div className={cn(card, 'mt-4')}>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
            <h3 className={cardTitle}>
              <CheckCircle2 className="size-4 text-primary" />
              Review shifts
            </h3>
            <span className="text-sm text-muted-foreground">
              {rows.length} found · <span className="text-emerald-700 dark:text-emerald-400">{readyCount} ready</span>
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
            <div className="max-h-[45vh] overflow-auto rounded-lg border">
              <table className="w-full text-sm">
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
                          {r.guard_id && r.guard_options.length <= 1 ? (
                            <span className="font-medium">{r.guard_name}</span>
                          ) : (
                            <SearchableSelect
                              value={r.guard_id ? String(r.guard_id) : ''}
                              onChange={(v) => pickGuard(r, v)}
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
                              Ready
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
            <p className="py-6 text-center text-sm text-muted-foreground">No shifts found. See the examples below.</p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {chosen.length} shift{chosen.length === 1 ? '' : 's'} ticked
              {opts.showHours && chosen.length ? ` · ${fmtHours(totalHours)} in total` : ''}. Rows with a clash can still
              be ticked; rows with a problem need it fixing first.
            </p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={reset}>
                Cancel
              </Button>
              <Button type="button" onClick={apply} disabled={!chosen.length}>
                Add {chosen.length || ''} shift{chosen.length === 1 ? '' : 's'} to rota
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className={card}>
          <h3 className={cn(cardTitle, 'mb-3')}>
            <Lightbulb className="size-4 text-primary" />
            How to use
          </h3>
          <ol className="space-y-2 text-sm">
            {STEPS.map((s, i) => (
              <li key={i} className="flex gap-2.5">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                  {i + 1}
                </span>
                <span className="text-muted-foreground">{s}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className={card}>
          <h3 className={cn(cardTitle, 'mb-3')}>
            <Sparkles className="size-4 text-primary" />
            Example prompts
          </h3>
          <ul className="space-y-2">
            {EXAMPLES.map(({ icon: Icon, title, text: ex }) => (
              <li key={title} className="flex items-start gap-2.5 rounded-lg border bg-background p-2.5">
                <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-primary">{title}</div>
                  <div className="text-xs text-muted-foreground">{ex}</div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  aria-label={`Use the ${title} example`}
                  title="Use this example"
                  onClick={() => setText((t) => (t.trim() ? `${t.trimEnd()}\n${ex}` : ex))}
                >
                  <Copy className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">Replace the sample names with people and sites from your company.</p>
        </div>
      </div>
    </section>
  );
}
