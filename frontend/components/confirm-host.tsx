'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle } from 'lucide-react';
import { confirmStore } from '@/lib/confirm-store';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const DESTRUCTIVE = /\b(delete|remove|archive|void|deactivate|discard|cancel shift|revoke|clear|reset|unpublish)\b/i;

/**
 * Renders toast.confirm() requests as a centred modal: the page behind is dimmed and
 * blocked until the user confirms or cancels. Mounted once in providers.
 */
export function ConfirmHost() {
  const { current, nudge } = useSyncExternalStore(
    confirmStore.subscribe,
    confirmStore.getSnapshot,
    confirmStore.getSnapshot
  );
  const contentRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const lastNudge = useRef(nudge);

  // Pulse the open dialog when something tries to open another one / clicks outside.
  useEffect(() => {
    if (nudge === lastNudge.current) return;
    lastNudge.current = nudge;
    const el = contentRef.current;
    if (!el || typeof el.animate !== 'function') return;
    el.animate(
      [
        { scale: '1', boxShadow: '0 0 0 0 rgba(239,68,68,0)' },
        { scale: '1.04', boxShadow: '0 0 0 6px rgba(239,68,68,0.45)' },
        { scale: '1', boxShadow: '0 0 0 0 rgba(239,68,68,0)' },
      ],
      { duration: 380, easing: 'ease-out' }
    );
    el.focus();
  }, [nudge]);

  useEffect(() => {
    if (!current) setBusy(false);
  }, [current]);

  const destructive = current ? DESTRUCTIVE.test(`${current.label} ${current.message}`) : false;

  const onConfirm = async () => {
    if (!current || busy) return;
    const req = current;
    setBusy(true);
    confirmStore.close(req.id);
    try {
      await req.onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={!!current}
      onOpenChange={(open) => {
        if (!open) confirmStore.close();
      }}
    >
      {current && (
        <DialogContent
          ref={contentRef}
          showCloseButton={false}
          overlayClassName="z-[100000] backdrop-blur-[2px]"
          className="z-[100001] sm:max-w-md"
          onPointerDownOutside={(e) => {
            e.preventDefault();
            confirmStore.nudge();
          }}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <div className="flex items-start gap-3">
              {destructive && (
                <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                  <AlertTriangle className="size-5" />
                </div>
              )}
              <div className="flex flex-col gap-1.5 text-left">
                <DialogTitle className="text-base leading-snug">{current.message}</DialogTitle>
                {current.description ? (
                  <DialogDescription>{current.description}</DialogDescription>
                ) : (
                  <DialogDescription className="sr-only">Please confirm this action.</DialogDescription>
                )}
              </div>
            </div>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => confirmStore.close(current.id)}>
              Cancel
            </Button>
            <Button
              variant={destructive ? 'destructive' : 'default'}
              onClick={() => void onConfirm()}
              disabled={busy}
              autoFocus
            >
              {current.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
