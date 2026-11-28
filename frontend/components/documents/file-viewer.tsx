'use client';

import { useEffect, useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Shows a document in the page: PDFs and text in a frame, images inline, anything else
 * as a "download to view" card. `load` fetches the bytes with the user's token.
 */
export function FileViewer({
  load,
  fileName,
  mimeType,
  previewable,
  onDownload,
  height = 520,
}: {
  load: () => Promise<Blob>;
  fileName?: string | null;
  mimeType?: string | null;
  previewable: boolean;
  onDownload?: () => void;
  height?: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!previewable) return;
    let revoked: string | null = null;
    let cancelled = false;
    setLoading(true);
    setError(null);
    load()
      .then((blob) => {
        if (cancelled) return;
        const typed = mimeType ? new Blob([blob], { type: mimeType }) : blob;
        revoked = URL.createObjectURL(typed);
        setUrl(revoked);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : 'Could not load the document'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewable, fileName, mimeType]);

  if (!previewable) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border bg-muted/30 p-10 text-center">
        <FileText className="size-10 text-muted-foreground" />
        <div>
          <p className="font-medium">{fileName || 'Document'}</p>
          <p className="text-sm text-muted-foreground">This file type can’t be shown in the page.</p>
        </div>
        {onDownload ? (
          <Button variant="outline" onClick={onDownload}>
            Download to view
          </Button>
        ) : null}
      </div>
    );
  }
  if (loading || (!url && !error)) {
    return (
      <div className="flex items-center justify-center rounded-xl border bg-muted/30" style={{ height }}>
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (error) {
    return <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">{error}</div>;
  }
  if (mimeType?.startsWith('image/')) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url!} alt={fileName || 'Document'} className="mx-auto max-h-[70vh] rounded-xl border object-contain" />;
  }
  return <iframe title={fileName || 'Document'} src={url!} className="w-full rounded-xl border bg-white" style={{ height }} />;
}
