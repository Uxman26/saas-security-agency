'use client';

import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { FormRenderer } from '@/components/documents/form-renderer';
import { api } from '@/lib/api';
import {
  CATEGORY_META,
  DOC_TYPE_META,
  FIELD_TYPE_LABELS,
  documentCentre,
  errMsg,
  hasFile,
  hasForm,
  type AssignmentTarget,
  type CentreCategory,
  type CentreDocType,
  type CentreDocument,
  type CentreDocumentInput,
  type FormField,
  type FormFieldType,
} from '@/lib/document-centre';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ClipboardList,
  Eye,
  FileSignature,
  Loader2,
  PenLine,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

type Option = { value: string; label: string };

export type EditorDefaults = {
  doc_type?: CentreDocType;
  category?: CentreCategory;
  site_id?: number | null;
  client_id?: number | null;
  guard_id?: number | null;
};

const TYPE_ICONS: Record<CentreDocType, React.ComponentType<{ className?: string }>> = {
  readable: BookOpen,
  fillable: ClipboardList,
  read_sign: PenLine,
  fill_sign: FileSignature,
};

const FIELD_PRESETS: { label: string; field: Omit<FormField, 'key'> }[] = [
  { label: 'Full name', field: { label: 'Full name', type: 'text', required: true, options: [] } },
  { label: 'Date', field: { label: 'Date', type: 'date', required: true, options: [] } },
  { label: 'Time', field: { label: 'Time', type: 'time', required: false, options: [] } },
  { label: 'Site / location', field: { label: 'Site / location', type: 'text', required: true, options: [] } },
  { label: 'Details', field: { label: 'Details', type: 'textarea', required: true, options: [] } },
  { label: 'Evidence upload', field: { label: 'Supporting evidence', type: 'file', required: false, options: [] } },
];

const EMPTY_FIELD: Omit<FormField, 'key'> = { label: '', type: 'text', required: false, options: [] };

function newKey(fields: FormField[]) {
  let n = fields.length + 1;
  const used = new Set(fields.map((f) => f.key));
  while (used.has(`field_${n}`)) n++;
  return `field_${n}`;
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className={cn('flex items-start gap-2.5 text-sm', disabled && 'opacity-60')}>
      <input
        type="checkbox"
        className="mt-0.5 size-4 accent-[var(--primary)]"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </label>
  );
}

function Section({ title, children, description }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div>
        <h3 className="font-semibold">{title}</h3>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Create or edit a Document Centre item: details, file, form builder, signature
 * settings and assignment — the administrator's creation panel.
 */
export function DocumentEditorDialog({
  open,
  onOpenChange,
  documentId,
  defaults,
  lockEntity = false,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  documentId?: number | null;
  defaults?: EditorDefaults;
  /** Hide the category / entity pickers (opened from a site, client, staff or company page). */
  lockEntity?: boolean;
  onSaved?: (doc: CentreDocument) => void;
}) {
  const editing = Boolean(documentId);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<'draft' | 'publish' | null>(null);
  const [existing, setExisting] = useState<CentreDocument | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [docType, setDocType] = useState<CentreDocType>('readable');
  const [category, setCategory] = useState<CentreCategory>('company');
  const [siteId, setSiteId] = useState('');
  const [clientId, setClientId] = useState('');
  const [guardId, setGuardId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState<FormField[]>([]);
  const [previewForm, setPreviewForm] = useState(false);
  const [declaration, setDeclaration] = useState('');
  const [requiresSignature, setRequiresSignature] = useState(false);
  const [requiresCountersign, setRequiresCountersign] = useState(false);
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [allowDownload, setAllowDownload] = useState(true);
  const [mandatory, setMandatory] = useState(false);
  const [notifyUsers, setNotifyUsers] = useState(true);
  const [reminders, setReminders] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [versionNote, setVersionNote] = useState('');
  const [assignAll, setAssignAll] = useState(false);
  const [targets, setTargets] = useState<AssignmentTarget[]>([]);

  const [sites, setSites] = useState<Option[]>([]);
  const [clients, setClients] = useState<Option[]>([]);
  const [guards, setGuards] = useState<Option[]>([]);
  const [roles, setRoles] = useState<Option[]>([]);

  useEffect(() => {
    if (!open) return;
    Promise.allSettled([api.sites.list(), api.clients.list(), api.guards.list(), api.roles.list()]).then(
      ([s, c, g, r]) => {
        if (s.status === 'fulfilled') setSites(s.value.map((x) => ({ value: String(x.id), label: x.name })));
        if (c.status === 'fulfilled') setClients(c.value.map((x) => ({ value: String(x.id), label: x.name })));
        if (g.status === 'fulfilled') setGuards(g.value.map((x) => ({ value: String(x.id), label: x.full_name })));
        if (r.status === 'fulfilled') setRoles(r.value.map((x) => ({ value: String(x.id), label: x.name })));
      }
    );
  }, [open]);

  const reset = (d?: CentreDocument | null) => {
    setExisting(d || null);
    setTitle(d?.title || '');
    setDescription(d?.description || '');
    setDocType(d?.doc_type || defaults?.doc_type || 'readable');
    setCategory(d?.category || defaults?.category || 'company');
    setSiteId(String(d?.site_id ?? defaults?.site_id ?? '') || '');
    setClientId(String(d?.client_id ?? defaults?.client_id ?? '') || '');
    setGuardId(String(d?.guard_id ?? defaults?.guard_id ?? '') || '');
    setFile(null);
    setFields(d?.form_schema || []);
    setPreviewForm(false);
    setDeclaration(d?.declaration_text || '');
    setRequiresSignature(Boolean(d?.requires_signature));
    setRequiresCountersign(Boolean(d?.requires_countersign));
    setRequiresApproval(Boolean(d?.requires_approval));
    setAllowDownload(d ? d.allow_download : true);
    setMandatory(Boolean(d?.mandatory));
    setNotifyUsers(d ? d.notify_users : true);
    setReminders(Boolean(d?.reminders_enabled));
    setEffectiveDate(d?.effective_date || '');
    setDueDate(d?.due_date || '');
    setExpiryDate(d?.expiry_date || '');
    setVersionNote('');
    const a = d?.assignments || [];
    setAssignAll(a.some((x) => x.target_kind === 'all'));
    setTargets(a.filter((x) => x.target_kind !== 'all'));
  };

  useEffect(() => {
    if (!open) return;
    if (!documentId) {
      reset(null);
      // A document for one employee is, by default, for that employee.
      if (defaults?.guard_id) setTargets([{ target_kind: 'guard', target_id: defaults.guard_id }]);
      return;
    }
    setLoading(true);
    documentCentre
      .get(documentId)
      .then((d) => reset(d))
      .catch((e) => toast.error(errMsg(e, 'Could not load the document')))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, documentId]);

  const isSignType = docType === 'read_sign' || docType === 'fill_sign';
  const showForm = hasForm(docType);
  const fileRequired = hasFile(docType);

  // ------------------------------------------------------------- form builder ops
  const updateField = (i: number, patch: Partial<FormField>) =>
    setFields((prev) => prev.map((f, idx) => (idx === i ? { ...f, ...patch } : f)));
  const addField = (base: Omit<FormField, 'key'> = EMPTY_FIELD) =>
    setFields((prev) => [...prev, { ...base, key: newKey(prev) }]);
  const removeField = (i: number) => setFields((prev) => prev.filter((_, idx) => idx !== i));
  const moveField = (i: number, dir: -1 | 1) =>
    setFields((prev) => {
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const copy = [...prev];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });

  // ------------------------------------------------------------- assignment ops
  const addTarget = (kind: AssignmentTarget['target_kind'], id: string) => {
    if (!id) return;
    const tid = Number(id);
    setTargets((prev) => (prev.some((t) => t.target_kind === kind && t.target_id === tid) ? prev : [...prev, { target_kind: kind, target_id: tid }]));
  };
  const targetLabel = (t: AssignmentTarget) => {
    const list = t.target_kind === 'role' ? roles : t.target_kind === 'site' ? sites : guards;
    const name = list.find((o) => o.value === String(t.target_id))?.label || `#${t.target_id}`;
    return t.target_kind === 'role' ? `Role: ${name}` : t.target_kind === 'site' ? `Site: ${name}` : name;
  };

  const entityOptions = category === 'site' ? sites : category === 'client' ? clients : category === 'employee' ? guards : [];

  const payload = (publish: boolean): CentreDocumentInput => ({
    title: title.trim(),
    description: description.trim() || null,
    doc_type: docType,
    category,
    site_id: category === 'site' && siteId ? Number(siteId) : null,
    client_id: category === 'client' && clientId ? Number(clientId) : null,
    guard_id: category === 'employee' && guardId ? Number(guardId) : null,
    form_schema: showForm ? fields : [],
    declaration_text: isSignType || requiresSignature ? declaration.trim() || null : null,
    requires_signature: isSignType || requiresSignature,
    requires_countersign: requiresCountersign,
    requires_approval: requiresApproval || requiresCountersign,
    allow_download: allowDownload,
    mandatory,
    notify_users: notifyUsers,
    reminders_enabled: reminders,
    effective_date: effectiveDate || null,
    due_date: dueDate || null,
    expiry_date: expiryDate || null,
    ...(editing ? { version_note: versionNote || undefined } : { publish }),
  });

  const assignments = (): AssignmentTarget[] => [
    ...(assignAll ? [{ target_kind: 'all' as const }] : []),
    ...targets.map((t) => ({ ...t, due_date: dueDate || null })),
  ];

  const save = async (publish: boolean) => {
    if (!title.trim()) return toast.error('Enter a document name');
    if (category === 'site' && !siteId) return toast.error('Choose the site');
    if (category === 'client' && !clientId) return toast.error('Choose the client');
    if (publish && fileRequired && !file && !existing?.has_file) return toast.error('Upload the document before publishing');
    if (showForm && fields.some((f) => !f.label.trim())) return toast.error('Every form field needs a label');
    if (publish && showForm && !fields.length) return toast.error('Add at least one field to the form');
    setSaving(publish ? 'publish' : 'draft');
    try {
      let doc: CentreDocument;
      if (editing && documentId) {
        doc = await documentCentre.update(documentId, payload(false), file, assignments());
        if (publish && doc.status !== 'published') doc = await documentCentre.setStatus(doc.id, 'published');
      } else {
        doc = await documentCentre.create(payload(publish), file, assignments());
      }
      toast.success(publish ? 'Document published' : editing ? 'Changes saved' : 'Saved as draft');
      onSaved?.(doc);
      onOpenChange(false);
    } catch (e) {
      toast.error(errMsg(e, 'Could not save the document'));
    } finally {
      setSaving(null);
    }
  };

  const fieldKeys = useMemo(() => fields.filter((f) => f.type !== 'heading' && f.type !== 'file'), [fields]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit document' : 'Create new document'}</DialogTitle>
          <DialogDescription>
            {editing && existing?.status === 'published'
              ? `Published · version ${existing.version}. Replacing the file or changing the form starts version ${existing.version + 1}; earlier signatures stay tied to the version they signed.`
              : 'Set up the document, then save it as a draft or publish it to the people it is assigned to.'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex h-60 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            <Section title="Document details">
              <div className="space-y-1.5">
                <Label htmlFor="doc-title">
                  Document name <span className="text-destructive">*</span>
                </Label>
                <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Site Induction Declaration" />
              </div>
              <div className="space-y-1.5">
                <Label>
                  Document type <span className="text-destructive">*</span>
                </Label>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {(Object.keys(DOC_TYPE_META) as CentreDocType[]).map((t) => {
                    const Icon = TYPE_ICONS[t];
                    return (
                      <button
                        key={t}
                        type="button"
                        disabled={editing && existing?.status === 'published'}
                        onClick={() => setDocType(t)}
                        className={cn(
                          'flex flex-col items-start gap-1 rounded-xl border p-3 text-left text-sm transition-colors disabled:cursor-not-allowed',
                          docType === t ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50'
                        )}
                      >
                        <Icon className="size-5 text-primary" />
                        <span className="font-medium">{DOC_TYPE_META[t].label}</span>
                        <span className="text-xs text-muted-foreground">{DOC_TYPE_META[t].description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {!lockEntity ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label>
                      Category <span className="text-destructive">*</span>
                    </Label>
                    <Select value={category} onValueChange={(v) => setCategory(v as CentreCategory)}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(CATEGORY_META) as CentreCategory[]).map((c) => (
                          <SelectItem key={c} value={c}>
                            {CATEGORY_META[c].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {category !== 'company' ? (
                    <div className="space-y-1.5">
                      <Label>
                        {CATEGORY_META[category].singular}
                        {category !== 'employee' ? <span className="text-destructive"> *</span> : null}
                      </Label>
                      <SearchableSelect
                        value={category === 'site' ? siteId : category === 'client' ? clientId : guardId}
                        onChange={(v) => (category === 'site' ? setSiteId(v) : category === 'client' ? setClientId(v) : setGuardId(v))}
                        options={entityOptions}
                        placeholder={category === 'employee' ? 'All employees (optional)' : `Select ${CATEGORY_META[category].singular.toLowerCase()}`}
                        noneOption={category === 'employee' ? { value: '', label: 'Not for one employee' } : undefined}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="doc-desc">Description / instructions</Label>
                <Textarea id="doc-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
            </Section>

            <Section
              title={fileRequired ? 'Upload original document' : 'Reference document (optional)'}
              description="PDF, Word or image, up to 5 MB. PDFs and images can be read in the page."
            >
              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-6 text-center hover:bg-muted/40">
                <Upload className="size-6 text-primary" />
                <span className="text-sm">
                  {file ? file.name : existing?.file_name ? `Current: ${existing.file_name} — choose a file to replace it` : 'Click to choose a file'}
                </span>
                <input
                  type="file"
                  className="hidden"
                  accept=".pdf,.doc,.docx,image/*"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
              </label>
              {editing && existing?.status === 'published' && file ? (
                <Input placeholder="What changed in this version? (optional)" value={versionNote} onChange={(e) => setVersionNote(e.target.value)} />
              ) : null}
            </Section>

            {showForm ? (
              <Section
                title="Form builder"
                description="Add the fields people fill in. Give fields a step name to split the form into steps; use “Show only if” for conditional questions."
              >
                <div className="flex flex-wrap gap-2">
                  {FIELD_PRESETS.map((p) => (
                    <Button key={p.label} type="button" size="sm" variant="outline" onClick={() => addField(p.field)}>
                      <Plus className="mr-1 size-3.5" /> {p.label}
                    </Button>
                  ))}
                  <Button type="button" size="sm" onClick={() => addField()}>
                    <Plus className="mr-1 size-3.5" /> Add field
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setPreviewForm((v) => !v)} disabled={!fields.length}>
                    <Eye className="mr-1 size-3.5" /> {previewForm ? 'Hide preview' : 'Preview'}
                  </Button>
                </div>
                {previewForm ? (
                  <div className="rounded-xl border bg-muted/20 p-4">
                    <FormRenderer fields={fields} answers={{}} onChange={() => undefined} />
                  </div>
                ) : null}
                <div className="space-y-2">
                  {fields.map((f, i) => (
                    <div key={f.key} className="space-y-2 rounded-lg border bg-card p-3">
                      <div className="grid gap-2 sm:grid-cols-[1fr_170px_auto]">
                        <Input placeholder="Field label" value={f.label} onChange={(e) => updateField(i, { label: e.target.value })} />
                        <Select value={f.type} onValueChange={(v) => updateField(i, { type: v as FormFieldType })}>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(Object.keys(FIELD_TYPE_LABELS) as FormFieldType[]).map((t) => (
                              <SelectItem key={t} value={t}>
                                {FIELD_TYPE_LABELS[t]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <div className="flex items-center gap-1">
                          <Button type="button" size="icon" variant="ghost" onClick={() => moveField(i, -1)} disabled={i === 0} aria-label="Move up">
                            <ArrowUp className="size-4" />
                          </Button>
                          <Button type="button" size="icon" variant="ghost" onClick={() => moveField(i, 1)} disabled={i === fields.length - 1} aria-label="Move down">
                            <ArrowDown className="size-4" />
                          </Button>
                          <Button type="button" size="icon" variant="ghost" onClick={() => removeField(i)} aria-label="Remove field">
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        </div>
                      </div>
                      {['select', 'radio', 'checkboxes'].includes(f.type) ? (
                        <Input
                          placeholder="Options, separated by commas"
                          value={f.options.join(', ')}
                          onChange={(e) => updateField(i, { options: e.target.value.split(',').map((x) => x.trim()) })}
                          onBlur={(e) => updateField(i, { options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })}
                        />
                      ) : null}
                      <div className="grid gap-2 sm:grid-cols-3">
                        <Input placeholder="Help text (optional)" value={f.help || ''} onChange={(e) => updateField(i, { help: e.target.value })} />
                        <Input placeholder="Step name (optional)" value={f.step || ''} onChange={(e) => updateField(i, { step: e.target.value })} />
                        <div className="flex gap-1">
                          <Select
                            value={f.show_if?.key || '__none'}
                            onValueChange={(v) => updateField(i, { show_if: v === '__none' ? null : { key: v, equals: f.show_if?.equals || '' } })}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder="Always show" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none">Always show</SelectItem>
                              {fieldKeys
                                .filter((o) => o.key !== f.key)
                                .map((o) => (
                                  <SelectItem key={o.key} value={o.key}>
                                    Show only if “{o.label || o.key}”
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                          {f.show_if ? (
                            <Input
                              className="w-28"
                              placeholder="equals…"
                              value={f.show_if.equals}
                              onChange={(e) => updateField(i, { show_if: { key: f.show_if!.key, equals: e.target.value } })}
                            />
                          ) : null}
                        </div>
                      </div>
                      {f.type !== 'heading' ? (
                        <Toggle checked={f.required} onChange={(v) => updateField(i, { required: v })} label="Required" />
                      ) : null}
                    </div>
                  ))}
                  {!fields.length ? (
                    <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                      No fields yet — use the buttons above to add some.
                    </p>
                  ) : null}
                </div>
              </Section>
            ) : null}

            <Section title="Signature & approval settings">
              <div className="grid gap-3 sm:grid-cols-2">
                <Toggle
                  checked={isSignType || requiresSignature}
                  disabled={isSignType}
                  onChange={setRequiresSignature}
                  label="Require electronic signature"
                  hint={isSignType ? 'Always on for Read & Sign and Fillable & Sign' : undefined}
                />
                <Toggle checked={requiresApproval || requiresCountersign} disabled={requiresCountersign} onChange={setRequiresApproval} label="Require manager approval" hint="Submissions wait for a manager to approve or return them" />
                <Toggle checked={requiresCountersign} onChange={setRequiresCountersign} label="Require manager countersignature" hint="The approving manager signs too" />
                <Toggle checked={allowDownload} onChange={setAllowDownload} label="Allow PDF download" />
              </div>
              {isSignType || requiresSignature ? (
                <div className="space-y-1.5">
                  <Label htmlFor="doc-decl">Declaration text</Label>
                  <Textarea
                    id="doc-decl"
                    rows={2}
                    value={declaration}
                    placeholder={
                      docType === 'fill_sign'
                        ? 'I confirm that the information provided is accurate and complete.'
                        : 'I confirm that I have read and understood this document.'
                    }
                    onChange={(e) => setDeclaration(e.target.value)}
                  />
                </div>
              ) : null}
            </Section>

            <Section title="Assignment & permissions" description="Who must read, complete or sign it. Staff see assigned documents in their portal.">
              <Toggle checked={assignAll} onChange={setAssignAll} label="All employees" />
              <div className="grid gap-2 sm:grid-cols-3">
                <SearchableSelect value="" onChange={(v) => addTarget('guard', v)} options={guards} placeholder="Add employee…" />
                <SearchableSelect value="" onChange={(v) => addTarget('site', v)} options={sites} placeholder="Add staff at site…" />
                <SearchableSelect value="" onChange={(v) => addTarget('role', v)} options={roles} placeholder="Add role…" />
              </div>
              {targets.length ? (
                <div className="flex flex-wrap gap-2">
                  {targets.map((t, i) => (
                    <span key={`${t.target_kind}-${t.target_id}`} className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2.5 py-1 text-xs">
                      {targetLabel(t)}
                      <button type="button" aria-label="Remove" onClick={() => setTargets((prev) => prev.filter((_, idx) => idx !== i))}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : !assignAll ? (
                <p className="text-xs text-muted-foreground">Not assigned yet — it will be stored and visible to managers only.</p>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="doc-eff">Effective date</Label>
                  <Input id="doc-eff" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doc-due">Due date</Label>
                  <Input id="doc-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doc-exp">Expiry / review date</Label>
                  <Input id="doc-exp" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Toggle checked={mandatory} onChange={setMandatory} label="Mandatory completion" />
                <Toggle checked={notifyUsers} onChange={setNotifyUsers} label="Notify assigned users" />
                <Toggle checked={reminders} onChange={setReminders} label="Enable reminders" />
              </div>
            </Section>

            <div className="sticky -bottom-4 -mx-4 flex flex-wrap justify-between gap-2 border-t bg-background px-4 py-3 sm:-bottom-6 sm:-mx-6 sm:px-6">
              <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving !== null}>
                Cancel
              </Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => save(false)} disabled={saving !== null}>
                  {saving === 'draft' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                  {editing ? 'Save changes' : 'Save as draft'}
                </Button>
                {!editing || existing?.status !== 'published' ? (
                  <Button onClick={() => save(true)} disabled={saving !== null}>
                    {saving === 'publish' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                    {editing ? 'Save & publish' : 'Publish document'}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
