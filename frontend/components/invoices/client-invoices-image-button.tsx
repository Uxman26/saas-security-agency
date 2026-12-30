'use client';

import { useMemo, useState } from 'react';
import { ImageDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/contexts/auth-context';
import { downloadBlob } from '@/lib/download-blob';
import {
  clientImageFilename,
  groupOpenInvoicesByClient,
  invoiceBalance,
  renderClientInvoicesImage,
  sumByCurrency,
  type ClientInvoiceGroup,
} from '@/lib/invoice-list-image';
import { storageGet } from '@/lib/safe-storage';
import { toast } from '@/lib/toast';
import type { Invoice } from '@/lib/types';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

/** The company logo as a data: URL, so the canvas can draw it (the logo URL needs a login). */
async function fetchLogo(path?: string | null): Promise<string | null> {
  if (!path) return null;
  try {
    const token = storageGet('token')?.trim();
    const res = await fetch(`${API_URL}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * "Download image": a PNG of one client's sent / overdue invoices from the list as
 * filtered, ready to send by WhatsApp or text. With several clients in the list, a
 * picker offers one image per client.
 */
export function ClientInvoicesImageButton({
  rows,
  customerLabel,
}: {
  rows: Invoice[];
  customerLabel: (inv: Invoice) => string | undefined | null;
}) {
  const { user } = useAuth();
  const groups = useMemo(() => groupOpenInvoicesByClient(rows, customerLabel), [rows, customerLabel]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const download = async (g: ClientInvoiceGroup) => {
    setBusy(g.key);
    try {
      const logoSrc = await fetchLogo(user?.logo_url);
      const blob = await renderClientInvoicesImage(g, { companyName: user?.company_name, logoSrc });
      downloadBlob(blob, clientImageFilename(g));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create the image');
    } finally {
      setBusy(null);
    }
  };

  const onClick = () => {
    if (groups.length === 0) {
      toast.error('No sent or overdue invoices in this list to put in an image.');
      return;
    }
    if (groups.length === 1) void download(groups[0]);
    else setOpen(true);
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={onClick}
        disabled={busy != null}
        title="Download an image of each client's sent and overdue invoices"
      >
        {busy != null && !open ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageDown className="h-4 w-4" />}
        Download image
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Download invoice image</DialogTitle>
            <DialogDescription>
              One image per client, listing their sent and overdue invoices from the current list.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] divide-y overflow-y-auto rounded-md border">
            {groups.map((g) => (
              <div key={g.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate font-medium">{g.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {g.invoices.length} invoice{g.invoices.length === 1 ? '' : 's'} ·{' '}
                    {sumByCurrency(g.invoices, invoiceBalance)} due
                  </div>
                </div>
                <Button size="sm" variant="outline" disabled={busy != null} onClick={() => void download(g)}>
                  {busy === g.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageDown className="h-4 w-4" />}
                  Download
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
