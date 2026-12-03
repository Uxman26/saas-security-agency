'use client';

import { AddressFields } from '@/components/address-fields';
import { EMPTY_ADDRESS, STD_ADDRESS_KEYS, readAddress, writeAddress, type AddressValue } from '@/lib/address';
import { DEFAULT_COUNTRY } from '@/lib/countries';
import { useCallback, useEffect, useState, useMemo } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ModuleHeader, ModulePage } from '@/components/module-layout';
import { api } from '@/lib/api';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import type { Vendor } from '@/lib/types';
import Link from 'next/link';
import { Plus, Pencil, ReceiptText, Trash2 } from 'lucide-react';
import { toast } from '@/lib/toast';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';

const empty = () => ({ name: '', email: '', phone: '', notes: '', status: 'active', address: { ...EMPTY_ADDRESS, country: DEFAULT_COUNTRY } as AddressValue });

export default function VendorsPage() {
  const { user } = useAuth();
  const canWrite = canModule(user, 'vendors', 'create');
  const canEdit = canModule(user, 'vendors', 'edit');
  const canDelete = canModule(user, 'vendors', 'delete');
  const [rows, setRows] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState(empty());

  const openEditVendor = (v: Vendor) => {
    setEditId(v.id);
    setForm({
      name: v.name,
      email: v.email || '',
      phone: v.phone || '',
      address: readAddress(v, STD_ADDRESS_KEYS),
      notes: v.notes || '',
      status: v.status,
    });
    setOpen(true);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await api.vendors.list());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load vendors');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const submit = async () => {
    if (!form.name.trim()) {
      toast.error('Name is required');
      return;
    }
    try {
      const { address, ...rest } = form;
      const body = { ...rest, ...writeAddress(address, STD_ADDRESS_KEYS) } as Partial<Vendor>;
      if (editId) await api.vendors.update(editId, body);
      else await api.vendors.create(body);
      setOpen(false);
      setEditId(null);
      setForm(empty());
      await load();
      toast.success(editId ? 'Vendor updated' : 'Vendor created');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    }
  };

  const canBulk = canDelete;
  const bulkAllIds = useMemo(() => rows.map((v) => v.id), [rows]);
  const bulkPageIds = useMemo(() => rows.map((v) => v.id), [rows]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <ModuleHeader
            title="Vendors / Suppliers"
            description="Manage suppliers used on expenses and fixed monthly costs."
            actions={
              canWrite ? (
                <Dialog
                  open={open}
                  onOpenChange={(v) => {
                    setOpen(v);
                    if (!v) {
                      setEditId(null);
                      setForm(empty());
                    }
                  }}
                >
                  <DialogTrigger asChild>
                    <Button>
                      <Plus className="size-4 me-1" /> Add vendor
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>{editId ? 'Edit vendor' : 'New vendor'}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3">
                      <div>
                        <Label>Name</Label>
                        <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
                      </div>
                      <div>
                        <Label>Email</Label>
                        <Input value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
                      </div>
                      <div>
                        <Label>Phone</Label>
                        <Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} />
                      </div>
                      <AddressFields idPrefix="vendor" value={form.address} onChange={(a) => setForm((f) => ({ ...f, address: a }))} />
                      <div>
                        <Label>Notes</Label>
                        <Input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
                      </div>
                      <Button onClick={submit} className="w-full">
                        Save
                      </Button>
                    </div>
                  </DialogContent>
                </Dialog>
              ) : null
            }
          />
          {canBulk ? (
            <BulkActionBar selection={selection} noun="vendor" allIds={bulkAllIds}>
              <BulkDeleteButton
                selection={selection}
                noun="vendor"
                deleteOne={(id) => api.vendors.delete(id)}
                onDone={() => { void load(); }}
                description="Any the server won’t allow are skipped and listed afterwards. This cannot be undone."
              />
            </BulkActionBar>
          ) : null}
          <div className="rounded-lg border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {canBulk ? (
                    <TableHead className="w-8">
                      <SelectAllCheckbox selection={selection} ids={bulkPageIds} />
                    </TableHead>
                  ) : null}
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-32" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={canBulk ? 6 : 5}>Loading…</TableCell>
                  </TableRow>
                ) : rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={canBulk ? 6 : 5}>No vendors yet.</TableCell>
                  </TableRow>
                ) : (
                  rows.map((v) => (
                    <TableRow key={v.id} onRowClick={canEdit ? () => openEditVendor(v) : undefined}>
                      {canBulk ? (
                        <TableCell className="w-8">
                          <RowCheckbox selection={selection} id={v.id} label={`Select ${v.name ?? v.id}`} />
                        </TableCell>
                      ) : null}
                      <TableCell className="font-medium">{v.name}</TableCell>
                      <TableCell>{v.email || '—'}</TableCell>
                      <TableCell>{v.phone || '—'}</TableCell>
                      <TableCell>{v.status}</TableCell>
                      <TableCell className="flex gap-1">
                        <Button size="icon" variant="ghost" asChild title="Payments and remittances">
                          <Link href={`/expenses?vendor=${encodeURIComponent(v.name)}`}>
                            <ReceiptText className="size-4" />
                          </Link>
                        </Button>
                        {canEdit ? (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => openEditVendor(v)}
                          >
                            <Pencil className="size-4" />
                          </Button>
                        ) : null}
                        {canDelete ? (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={async () => {
                              try {
                                await api.vendors.delete(v.id);
                                await load();
                              } catch (e) {
                                toast.error(e instanceof Error ? e.message : 'Delete failed');
                              }
                            }}
                          >
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </ModulePage>
      </AppShell>
    </ProtectedRoute>
  );
}
