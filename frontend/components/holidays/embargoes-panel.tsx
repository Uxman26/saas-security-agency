'use client';

import { useCallback, useEffect, useState } from 'react';
import { Ban, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import type { LeaveEmbargo } from '@/lib/types';

type Draft = { name: string; start_date: string; end_date: string; rule: 'none' | 'cap'; max_off: string; notes: string };

const blank = (): Draft => ({
  name: '',
  start_date: localDateKey(),
  end_date: localDateKey(),
  rule: 'none',
  max_off: '1',
  notes: '',
});

function ruleText(e: LeaveEmbargo) {
  if (e.max_off == null || e.max_off <= 0) return 'No leave allowed';
  return `Max ${e.max_off} staff off a day`;
}

/** Date ranges where leave is barred or capped. Booking and approving check these. */
export function EmbargoesPanel({
  canEdit,
  canDelete,
  onChanged,
}: {
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<LeaveEmbargo[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<LeaveEmbargo | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(blank());
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api.holidays
      .embargoes()
      .then(setRows)
      .catch(() => toast.error('Could not load embargoes'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openNew = () => {
    setEditing(null);
    setDraft(blank());
    setOpen(true);
  };

  const openEdit = (e: LeaveEmbargo) => {
    setEditing(e);
    setDraft({
      name: e.name,
      start_date: e.start_date,
      end_date: e.end_date,
      rule: e.max_off ? 'cap' : 'none',
      max_off: String(e.max_off ?? 1),
      notes: e.notes ?? '',
    });
    setOpen(true);
  };

  const save = async () => {
    if (!draft.name.trim()) {
      toast.error('Give the embargo a name');
      return;
    }
    if (draft.end_date < draft.start_date) {
      toast.error('End date cannot be before start date');
      return;
    }
    const body = {
      name: draft.name.trim(),
      start_date: draft.start_date,
      end_date: draft.end_date,
      max_off: draft.rule === 'cap' ? Math.max(1, parseInt(draft.max_off, 10) || 1) : null,
      notes: draft.notes.trim() || null,
    };
    setSaving(true);
    try {
      if (editing) await api.holidays.updateEmbargo(editing.id, body);
      else await api.holidays.createEmbargo(body);
      toast.success(editing ? 'Embargo updated' : 'Embargo added');
      setOpen(false);
      load();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save the embargo');
    } finally {
      setSaving(false);
    }
  };

  const remove = (e: LeaveEmbargo) =>
    toast.confirm(`Delete the embargo “${e.name}”?`, async () => {
      try {
        await api.holidays.deleteEmbargo(e.id);
        setRows((r) => r.filter((x) => x.id !== e.id));
        onChanged();
        toast.success('Embargo deleted');
      } catch {
        toast.error('Could not delete the embargo');
      }
    }, { label: 'Delete' });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Block or cap holiday on busy dates. Booking or approving leave that breaks a rule needs confirming.
        </p>
        {canEdit ? (
          <Button size="sm" onClick={openNew}>
            <Plus className="mr-1.5 size-4" />
            Add embargo
          </Button>
        ) : null}
      </div>

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Dates</TableHead>
              <TableHead>Rule</TableHead>
              <TableHead>Notes</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center">
                  <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" />
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  No embargoes yet.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="font-medium">
                    <span className="flex items-center gap-2">
                      <Ban className="size-4 text-red-500" />
                      {e.name}
                    </span>
                  </TableCell>
                  <TableCell>
                    {formatDateUK(e.start_date)}
                    {e.end_date !== e.start_date ? ` – ${formatDateUK(e.end_date)}` : ''}
                  </TableCell>
                  <TableCell>{ruleText(e)}</TableCell>
                  <TableCell className="max-w-64 truncate text-muted-foreground">{e.notes || '—'}</TableCell>
                  <TableCell className="text-right">
                    {canEdit ? (
                      <Button variant="ghost" size="icon" className="size-8" aria-label="Edit" onClick={() => openEdit(e)}>
                        <Pencil className="size-4" />
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button variant="ghost" size="icon" className="size-8" aria-label="Delete" onClick={() => remove(e)}>
                        <Trash2 className="size-4" />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit embargo' : 'Add embargo'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Name</Label>
              <Input
                value={draft.name}
                placeholder="e.g. Christmas, New Year's Eve"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>From</Label>
                <Input
                  type="date"
                  value={draft.start_date}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      start_date: e.target.value,
                      end_date: draft.end_date < e.target.value ? e.target.value : draft.end_date,
                    })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label>To</Label>
                <Input
                  type="date"
                  value={draft.end_date}
                  min={draft.start_date}
                  onChange={(e) => setDraft({ ...draft, end_date: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Rule</Label>
                <Select value={draft.rule} onValueChange={(v) => setDraft({ ...draft, rule: v as Draft['rule'] })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No leave allowed</SelectItem>
                    <SelectItem value="cap">Limit staff off per day</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {draft.rule === 'cap' ? (
                <div className="space-y-1.5">
                  <Label>Max staff off a day</Label>
                  <Input
                    type="number"
                    min={1}
                    value={draft.max_off}
                    onChange={(e) => setDraft({ ...draft, max_off: e.target.value })}
                  />
                </div>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea rows={2} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                Save
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
