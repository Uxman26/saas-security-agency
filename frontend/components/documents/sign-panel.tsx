'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SignaturePad } from '@/components/signature-pad';
import { PenLine } from 'lucide-react';

export type SignState = { declaration: boolean; name: string; signature: string | null };

/** Declaration tick, typed full name and drawn signature — the "Acknowledge & Sign" box. */
export function SignPanel({
  declarationText,
  value,
  onChange,
  title = 'Declaration & electronic signature',
  disabled = false,
}: {
  declarationText?: string | null;
  value: SignState;
  onChange: (v: SignState) => void;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <PenLine className="size-4" />
        </span>
        <h3 className="font-semibold">{title}</h3>
      </div>
      {declarationText ? (
        <label className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-[var(--primary)]"
            checked={value.declaration}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, declaration: e.target.checked })}
          />
          <span>{declarationText}</span>
        </label>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor="sign-name">
          Type your full name to sign <span className="text-destructive">*</span>
        </Label>
        <Input
          id="sign-name"
          value={value.name}
          disabled={disabled}
          placeholder="Full name"
          onChange={(e) => onChange({ ...value, name: e.target.value })}
        />
      </div>
      {!disabled ? (
        <SignaturePad
          label="Signature (draw, then Confirm)"
          value={value.signature}
          onChange={(sig) => onChange({ ...value, signature: sig })}
          height={160}
        />
      ) : null}
      <p className="text-xs text-muted-foreground">
        By signing you confirm you have read, understood and agree to this document. Your name, signature, the
        date/time and your IP address are recorded.
      </p>
    </div>
  );
}

export const EMPTY_SIGN: SignState = { declaration: false, name: '', signature: null };
