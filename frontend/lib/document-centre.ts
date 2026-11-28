/**
 * Document Centre ("Documents & Forms") client, types and shared labels.
 *
 * One store for Readable documents, Fillable forms, Read & Sign and Fillable & Sign,
 * filed under Sites / Employees / Clients / Company. The backend lives at
 * /document-centre (see backend/app/routers/document_centre.py).
 */
import { apiRequest, apiRequestBlob, API_BASE_URL, ApiError } from '@/lib/api';
import { storageGet, storageRemove } from '@/lib/safe-storage';
import { loginPathForSession } from '@/lib/auth-routes';

export type CentreDocType = 'readable' | 'fillable' | 'read_sign' | 'fill_sign';
export type CentreCategory = 'site' | 'employee' | 'client' | 'company';
export type CentreStatus = 'draft' | 'published' | 'archived';
export type SubmissionStatus =
  | 'not_started'
  | 'viewed'
  | 'draft'
  | 'acknowledged'
  | 'completed'
  | 'signed'
  | 'submitted'
  | 'approved'
  | 'returned';

export type FormFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'date'
  | 'time'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'checkboxes'
  | 'file'
  | 'heading';

export type FormField = {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options: string[];
  help?: string | null;
  step?: string | null;
  show_if?: { key: string; equals: string } | null;
};

export type AssignmentTarget = { target_kind: 'all' | 'role' | 'site' | 'guard'; target_id?: number | null; due_date?: string | null };

export type CentreDocument = {
  id: number;
  doc_type: CentreDocType;
  doc_type_label: string;
  category: CentreCategory;
  category_label: string;
  site_id: number | null;
  client_id: number | null;
  guard_id: number | null;
  entity_name: string | null;
  title: string;
  description: string | null;
  version: number;
  status: CentreStatus;
  file_name: string | null;
  mime_type: string | null;
  file_size: number | null;
  has_file: boolean;
  previewable: boolean;
  form_schema: FormField[];
  declaration_text: string | null;
  requires_signature: boolean;
  requires_countersign: boolean;
  requires_approval: boolean;
  allow_download: boolean;
  mandatory: boolean;
  notify_users: boolean;
  reminders_enabled: boolean;
  effective_date: string | null;
  due_date: string | null;
  expiry_date: string | null;
  created_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  assignments: AssignmentTarget[];
  assigned_label: string;
  stats?: { audience: number; viewed: number; completed: number; awaiting_approval: number; returned: number };
  my_status?: SubmissionStatus | null;
  my_submission_id?: number | null;
  versions?: { version: number; file_name: string | null; note: string | null; created_at: string }[];
};

export type CentreSubmission = {
  id: number;
  document_id: number;
  document_title: string | null;
  doc_type: CentreDocType | null;
  category: CentreCategory | null;
  user_id: number;
  user_name: string | null;
  user_email: string | null;
  guard_id: number | null;
  status: SubmissionStatus;
  document_version: number;
  viewed_at: string | null;
  declaration_accepted: boolean;
  signature_name: string | null;
  signed_at: string | null;
  submitted_at: string | null;
  countersign_name: string | null;
  countersigned_at: string | null;
  countersigned_by: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  locked: boolean;
  updated_at: string;
  answers?: Record<string, unknown>;
  attachments?: { index: number; name: string; field: string | null; size: number }[];
  signature_data?: string | null;
  countersign_data?: string | null;
  document?: CentreDocument;
};

export type CentreProgressRow = {
  user_id: number;
  user_name: string | null;
  user_email: string | null;
  submission_id: number | null;
  status: SubmissionStatus;
  viewed_at: string | null;
  signed_at: string | null;
  submitted_at: string | null;
};

export type CentreStats = {
  total: number;
  published: number;
  drafts: number;
  expiring_soon: number;
  expired: number;
  pending_signatures: number;
  overdue_signatures: number;
  pending_approvals: number;
  signed_today: number;
  submissions_today: number;
  completed_total: number;
  staff_files: number;
  by_type: Record<CentreDocType, { total: number; published: number; drafts: number }>;
};

/** Everything the editor sends; dates as yyyy-mm-dd. */
export type CentreDocumentInput = Partial<
  Pick<
    CentreDocument,
    | 'title'
    | 'description'
    | 'doc_type'
    | 'category'
    | 'site_id'
    | 'client_id'
    | 'guard_id'
    | 'declaration_text'
    | 'requires_signature'
    | 'requires_countersign'
    | 'requires_approval'
    | 'allow_download'
    | 'mandatory'
    | 'notify_users'
    | 'reminders_enabled'
    | 'effective_date'
    | 'due_date'
    | 'expiry_date'
  >
> & { form_schema?: FormField[]; publish?: boolean; version_note?: string };

export const DOC_TYPE_META: Record<
  CentreDocType,
  { label: string; plural: string; short: string; description: string; href: string }
> = {
  readable: {
    label: 'Readable Document',
    plural: 'Readable Documents',
    short: 'Readable',
    description: 'View-only policies, procedures, guidance and reference material.',
    href: '/documents/readable',
  },
  fillable: {
    label: 'Fillable Form',
    plural: 'Fillable Forms',
    short: 'Fillable',
    description: 'Online forms people complete and submit (reports, requests, registers).',
    href: '/documents/forms',
  },
  read_sign: {
    label: 'Read & Sign',
    plural: 'Read & Sign Documents',
    short: 'Read & Sign',
    description: 'Documents that must be read and electronically signed (policies, contracts).',
    href: '/documents/read-sign',
  },
  fill_sign: {
    label: 'Fillable & Sign',
    plural: 'Fillable & Sign Forms',
    short: 'Fill & Sign',
    description: 'Forms completed and signed with a declaration (inductions, risk assessments).',
    href: '/documents/fill-sign',
  },
};

export const CATEGORY_META: Record<CentreCategory, { label: string; singular: string }> = {
  site: { label: 'Sites', singular: 'Site' },
  employee: { label: 'Employees', singular: 'Employee' },
  client: { label: 'Clients', singular: 'Client' },
  company: { label: 'Company', singular: 'Company' },
};

export const SUBMISSION_STATUS_META: Record<
  SubmissionStatus,
  { label: string; tone: 'neutral' | 'positive' | 'warning' | 'danger' | 'info' | 'muted' }
> = {
  not_started: { label: 'Not started', tone: 'muted' },
  viewed: { label: 'Viewed', tone: 'info' },
  draft: { label: 'In progress', tone: 'warning' },
  acknowledged: { label: 'Acknowledged', tone: 'positive' },
  completed: { label: 'Completed', tone: 'positive' },
  signed: { label: 'Signed', tone: 'positive' },
  submitted: { label: 'Awaiting approval', tone: 'warning' },
  approved: { label: 'Approved', tone: 'positive' },
  returned: { label: 'Returned', tone: 'danger' },
};

export const DOC_STATUS_META: Record<CentreStatus, { label: string; tone: 'positive' | 'warning' | 'muted' }> = {
  draft: { label: 'Draft', tone: 'warning' },
  published: { label: 'Published', tone: 'positive' },
  archived: { label: 'Archived', tone: 'muted' },
};

export const FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  text: 'Short text',
  textarea: 'Long text',
  number: 'Number',
  date: 'Date',
  time: 'Time',
  select: 'Dropdown',
  radio: 'Single choice',
  checkbox: 'Tick box',
  checkboxes: 'Multiple choice',
  file: 'File upload',
  heading: 'Section heading',
};

export const DONE_STATUSES: SubmissionStatus[] = ['acknowledged', 'completed', 'signed', 'approved'];

export function hasForm(t: CentreDocType) {
  return t === 'fillable' || t === 'fill_sign';
}
export function hasFile(t: CentreDocType) {
  return t === 'readable' || t === 'read_sign';
}
export function needsSignature(doc: Pick<CentreDocument, 'doc_type' | 'requires_signature'>) {
  return doc.doc_type === 'read_sign' || doc.doc_type === 'fill_sign' || doc.requires_signature;
}

export function fieldVisible(field: FormField, answers: Record<string, unknown>) {
  const c = field.show_if;
  if (!c || !c.key) return true;
  const v = answers[c.key];
  if (Array.isArray(v)) return v.includes(c.equals);
  if (typeof v === 'boolean') return v === ['1', 'true', 'yes', 'on'].includes(String(c.equals).toLowerCase());
  return String(v ?? '') === String(c.equals ?? '');
}

export function fmtBytes(n?: number | null) {
  if (!n && n !== 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// --------------------------------------------------------------------- transport

async function sendForm<T>(path: string, method: 'POST' | 'PATCH', form: FormData): Promise<T> {
  const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: { 'X-Client-App': 'web', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the API server. Check your connection and try again.');
  }
  if (res.status === 401) {
    if (token && typeof window !== 'undefined') {
      storageRemove('token');
      window.location.href = loginPathForSession();
    }
    throw new ApiError(401, 'Unauthorized');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: 'Request failed' }));
    const d = body?.detail;
    const msg =
      typeof d === 'string'
        ? d
        : Array.isArray(d) && d[0]?.msg
          ? String(d[0].msg)
          : 'Request failed';
    throw new ApiError(res.status, msg, d);
  }
  return res.json();
}

function docForm(data: CentreDocumentInput, file?: File | null, assignments?: AssignmentTarget[]) {
  const form = new FormData();
  form.append('data', JSON.stringify(data));
  if (file) form.append('file', file);
  if (assignments) form.append('assignments', JSON.stringify(assignments));
  return form;
}

function qs(params: Record<string, string | number | undefined | null>) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.append(k, String(v));
  });
  const s = q.toString();
  return s ? `?${s}` : '';
}

export type SubmitPayload = {
  answers?: Record<string, unknown>;
  declaration_accepted?: boolean;
  signature_name?: string;
  signature_data?: string | null;
};

function submitForm(payload: SubmitPayload, files?: Record<string, File | null | undefined>) {
  const form = new FormData();
  form.append('data', JSON.stringify(payload));
  Object.entries(files || {}).forEach(([key, f]) => {
    if (f) form.append(`file__${key}`, f);
  });
  return form;
}

export const documentCentre = {
  stats: () => apiRequest<CentreStats>('/document-centre/stats'),
  list: (params?: {
    doc_type?: string;
    category?: string;
    site_id?: number;
    client_id?: number;
    guard_id?: number;
    status?: string;
    q?: string;
  }) => apiRequest<CentreDocument[]>(`/document-centre${qs(params || {})}`),
  get: (id: number) => apiRequest<CentreDocument>(`/document-centre/${id}`),
  create: (data: CentreDocumentInput, file?: File | null, assignments?: AssignmentTarget[]) =>
    sendForm<CentreDocument>('/document-centre', 'POST', docForm(data, file, assignments)),
  update: (id: number, data: CentreDocumentInput, file?: File | null, assignments?: AssignmentTarget[]) =>
    sendForm<CentreDocument>(`/document-centre/${id}`, 'PATCH', docForm(data, file, assignments)),
  setStatus: (id: number, status: CentreStatus) =>
    apiRequest<CentreDocument>(`/document-centre/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  duplicate: (id: number) => apiRequest<CentreDocument>(`/document-centre/${id}/duplicate`, { method: 'POST' }),
  remove: (id: number) => apiRequest<void>(`/document-centre/${id}`, { method: 'DELETE' }),
  setAssignments: (id: number, assignments: AssignmentTarget[]) =>
    apiRequest<CentreDocument>(`/document-centre/${id}/assignments`, {
      method: 'PUT',
      body: JSON.stringify({ assignments }),
    }),
  progress: (id: number) => apiRequest<CentreProgressRow[]>(`/document-centre/${id}/progress`),
  preview: (id: number) => apiRequestBlob(`/document-centre/${id}/preview`),
  download: (id: number) => apiRequestBlob(`/document-centre/${id}/file`),

  submissions: (params?: { document_id?: number; status?: string; guard_id?: number }) =>
    apiRequest<CentreSubmission[]>(`/document-centre/submissions${qs(params || {})}`),
  submission: (id: number) => apiRequest<CentreSubmission>(`/document-centre/submissions/${id}`),
  review: (
    id: number,
    body: { action: 'approve' | 'return'; note?: string; signature_name?: string; signature_data?: string | null }
  ) =>
    apiRequest<CentreSubmission>(`/document-centre/submissions/${id}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  submissionPdf: (id: number) => apiRequestBlob(`/document-centre/submissions/${id}/pdf`),
  submissionAttachment: (id: number, index: number) =>
    apiRequestBlob(`/document-centre/submissions/${id}/attachments/${index}`),

  my: {
    list: (doc_type?: string) => apiRequest<CentreDocument[]>(`/document-centre/my${qs({ doc_type })}`),
    submissions: () => apiRequest<CentreSubmission[]>('/document-centre/my/submissions'),
    get: (id: number) =>
      apiRequest<{ document: CentreDocument; submission: CentreSubmission | null }>(`/document-centre/my/${id}`),
    preview: (id: number) => apiRequestBlob(`/document-centre/my/${id}/preview`),
    download: (id: number) => apiRequestBlob(`/document-centre/my/${id}/file`),
    view: (id: number) => apiRequest<CentreSubmission>(`/document-centre/my/${id}/view`, { method: 'POST' }),
    saveDraft: (id: number, answers: Record<string, unknown>, files?: Record<string, File | null | undefined>) =>
      sendForm<CentreSubmission>(`/document-centre/my/${id}/draft`, 'POST', submitForm({ answers }, files)),
    submit: (id: number, payload: SubmitPayload, files?: Record<string, File | null | undefined>) =>
      sendForm<CentreSubmission>(`/document-centre/my/${id}/submit`, 'POST', submitForm(payload, files)),
    submissionPdf: (id: number) => apiRequestBlob(`/document-centre/my/submissions/${id}/pdf`),
    attachment: (subId: number, index: number) =>
      apiRequestBlob(`/document-centre/my/submissions/${subId}/attachments/${index}`),
  },
};

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function errMsg(e: unknown, fallback = 'Something went wrong') {
  if (e instanceof Error && e.message) return e.message;
  return fallback;
}
