'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { fieldVisible, type FormField } from '@/lib/document-centre';
import { cn } from '@/lib/utils';
import { Paperclip } from 'lucide-react';

export type FormAnswers = Record<string, unknown>;

/**
 * Renders a Document Centre form schema. Used by the signer (editable), by the editor's
 * preview, and read-only in the submission review.
 */
export function FormRenderer({
  fields,
  answers,
  onChange,
  files,
  onFileChange,
  existingFiles,
  readOnly = false,
  className,
}: {
  fields: FormField[];
  answers: FormAnswers;
  onChange?: (next: FormAnswers) => void;
  files?: Record<string, File | null | undefined>;
  onFileChange?: (key: string, file: File | null) => void;
  /** Already uploaded attachments by field key (name only). */
  existingFiles?: Record<string, string>;
  readOnly?: boolean;
  className?: string;
}) {
  const set = (key: string, value: unknown) => onChange?.({ ...answers, [key]: value });

  return (
    <div className={cn('grid gap-4 sm:grid-cols-2', className)}>
      {fields.map((f) => {
        if (!fieldVisible(f, answers)) return null;
        const id = `ff-${f.key}`;
        const value = answers[f.key];
        const wide = ['textarea', 'heading', 'checkboxes', 'radio', 'file', 'checkbox'].includes(f.type);
        if (f.type === 'heading') {
          return (
            <div key={f.key} className="sm:col-span-2 border-b pb-1 pt-2">
              <h4 className="text-sm font-semibold">{f.label}</h4>
              {f.help ? <p className="text-xs text-muted-foreground">{f.help}</p> : null}
            </div>
          );
        }
        const label = (
          <Label htmlFor={id} className="text-sm">
            {f.label}
            {f.required ? <span className="text-destructive"> *</span> : null}
          </Label>
        );
        let control: React.ReactNode = null;
        switch (f.type) {
          case 'textarea':
            control = (
              <Textarea
                id={id}
                rows={4}
                value={String(value ?? '')}
                disabled={readOnly}
                onChange={(e) => set(f.key, e.target.value)}
              />
            );
            break;
          case 'select':
            control = (
              <Select value={value ? String(value) : undefined} onValueChange={(v) => set(f.key, v)} disabled={readOnly}>
                <SelectTrigger id={id} className="w-full">
                  <SelectValue placeholder="Select…" />
                </SelectTrigger>
                <SelectContent>
                  {f.options.map((o) => (
                    <SelectItem key={o} value={o}>
                      {o}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            );
            break;
          case 'radio':
            control = (
              <div className="flex flex-wrap gap-x-5 gap-y-2" role="radiogroup" aria-labelledby={id}>
                {f.options.map((o) => (
                  <label key={o} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={id}
                      className="size-4 accent-[var(--primary)]"
                      checked={value === o}
                      disabled={readOnly}
                      onChange={() => set(f.key, o)}
                    />
                    {o}
                  </label>
                ))}
              </div>
            );
            break;
          case 'checkboxes': {
            const arr = Array.isArray(value) ? (value as string[]) : [];
            control = (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {f.options.map((o) => (
                  <label key={o} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--primary)]"
                      checked={arr.includes(o)}
                      disabled={readOnly}
                      onChange={(e) => set(f.key, e.target.checked ? [...arr, o] : arr.filter((x) => x !== o))}
                    />
                    {o}
                  </label>
                ))}
              </div>
            );
            break;
          }
          case 'checkbox':
            return (
              <label key={f.key} className="sm:col-span-2 flex items-start gap-2 text-sm">
                <input
                  id={id}
                  type="checkbox"
                  className="mt-0.5 size-4 accent-[var(--primary)]"
                  checked={Boolean(value)}
                  disabled={readOnly}
                  onChange={(e) => set(f.key, e.target.checked)}
                />
                <span>
                  {f.label}
                  {f.required ? <span className="text-destructive"> *</span> : null}
                  {f.help ? <span className="block text-xs text-muted-foreground">{f.help}</span> : null}
                </span>
              </label>
            );
          case 'file': {
            const picked = files?.[f.key];
            const existing = existingFiles?.[f.key];
            control = readOnly ? (
              <p className="flex items-center gap-2 text-sm">
                <Paperclip className="size-4 text-muted-foreground" />
                {existing || '—'}
              </p>
            ) : (
              <div className="rounded-lg border border-dashed p-3">
                <Input
                  id={id}
                  type="file"
                  accept=".pdf,.doc,.docx,image/*"
                  onChange={(e) => onFileChange?.(f.key, e.target.files?.[0] || null)}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {picked ? `Selected: ${picked.name}` : existing ? `Uploaded: ${existing}` : 'PDF, Word or image, up to 5 MB'}
                </p>
              </div>
            );
            break;
          }
          default:
            control = (
              <Input
                id={id}
                type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'time' ? 'time' : 'text'}
                value={String(value ?? '')}
                disabled={readOnly}
                onChange={(e) => set(f.key, e.target.value)}
              />
            );
        }
        return (
          <div key={f.key} className={cn('space-y-1.5', wide && 'sm:col-span-2')}>
            {label}
            {control}
            {f.help ? <p className="text-xs text-muted-foreground">{f.help}</p> : null}
          </div>
        );
      })}
      {fields.length === 0 ? <p className="text-sm text-muted-foreground sm:col-span-2">This form has no fields yet.</p> : null}
    </div>
  );
}

/** Split a schema into steps: a field's `step` starts a new step; headings also do. */
export function groupSteps(fields: FormField[]): { title: string; fields: FormField[] }[] {
  const steps: { title: string; fields: FormField[] }[] = [];
  let current: { title: string; fields: FormField[] } | null = null;
  for (const f of fields) {
    const startNew = f.step && (!current || current.title !== f.step);
    if (!current || startNew) {
      current = { title: f.step || 'Details', fields: [] };
      steps.push(current);
    }
    current.fields.push(f);
  }
  return steps.length ? steps : [{ title: 'Details', fields: [] }];
}
