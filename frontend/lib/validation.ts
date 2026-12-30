import { z } from 'zod';
import { TEXT_LIMITS, tooLongMessage } from '@/lib/text-limits';
import { CONTACT_NUMBER_MSG, CONTACT_NUMBER_RE } from '@/lib/phone';

export const PASSWORD_REQUIREMENTS_MSG =
  'Password must be at least 9 characters and include uppercase, lowercase, number, and special character';

const passwordPattern = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{9,}$/;

export const passwordFieldSchema = z
  .string()
  .min(9, PASSWORD_REQUIREMENTS_MSG)
  .max(TEXT_LIMITS.text, tooLongMessage('Password', TEXT_LIMITS.text))
  .regex(passwordPattern, PASSWORD_REQUIREMENTS_MSG);

/**
 * A text field the user must actually fill in.
 *
 * `.trim()` runs before the length checks, so a value of spaces fails `min` instead of
 * satisfying it — `z.string().min(2)` alone accepts "  " and stores a blank record.
 * Trimming also means the value sent matches what the server stores, since the
 * matching Pydantic types strip too.
 *
 * Deliberately no character allow-list: names legitimately contain apostrophes and
 * ampersands, and output is escaped where it is rendered rather than filtered here.
 */
export function requiredText(
  label: string,
  { min = 1, max = TEXT_LIMITS.text }: { min?: number; max?: number } = {}
) {
  return z
    .string()
    .trim()
    .min(min, min > 1 ? `${label} must be at least ${min} characters` : `${label} is required`)
    .max(max, tooLongMessage(label, max));
}

/** Every email field shares the RFC ceiling so none of them is unbounded. */
const emailFieldSchema = z
  .string()
  .email('Invalid email address')
  .max(TEXT_LIMITS.email, tooLongMessage('Email', TEXT_LIMITS.email));

/** Sign-in accepts an email address or a mobile number (staff who log in by phone). */
const emailOrPhoneFieldSchema = z
  .string()
  .trim()
  .min(1, 'Enter your email address or mobile number')
  .max(TEXT_LIMITS.email, tooLongMessage('Email', TEXT_LIMITS.email))
  .refine(
    (v) => (v.includes('@') ? z.string().email().safeParse(v).success : /^\+?[\d\s().-]{9,20}$/.test(v)),
    'Enter a valid email address or mobile number'
  );

export const loginSchema = z.object({
  company_id: z
    .string()
    .trim()
    .min(3, 'Company ID is required')
    .max(32, tooLongMessage('Company ID', 32)),
  email: emailOrPhoneFieldSchema,
  password: z
    .string()
    .min(6, 'Password must be at least 6 characters')
    .max(TEXT_LIMITS.text, tooLongMessage('Password', TEXT_LIMITS.text)),
  remember_me: z.boolean().optional().default(true),
});

export const superAdminLoginSchema = z.object({
  email: emailFieldSchema,
  password: z
    .string()
    .min(6, 'Password must be at least 6 characters')
    .max(TEXT_LIMITS.text, tooLongMessage('Password', TEXT_LIMITS.text)),
  remember_me: z.boolean().optional().default(true),
});

export const forgotPasswordSchema = z.object({
  email: emailFieldSchema,
});

export const resetPasswordSchema = z
  .object({
    password: passwordFieldSchema,
    confirm: z.string(),
  })
  .refine((d) => d.password === d.confirm, {
    message: 'Passwords do not match',
    path: ['confirm'],
  });

// The API requires client_id for the Client role and guard_id for Staff, and rejects the
// request without them. They stay optional here because the requirement depends on which
// role is selected; the page checks that before submitting.
const userLinkFields = {
  client_id: z.number().int().positive().optional().nullable(),
  guard_id: z.number().int().positive().optional().nullable(),
  /** Restricts a Client login to these sites. Empty means all sites of its client. */
  site_ids: z.array(z.number().int().positive()).optional(),
};

export const companyUserSchema = z.object({
  email: emailFieldSchema,
  password: passwordFieldSchema,
  full_name: requiredText('Name', { min: 2, max: TEXT_LIMITS.companyName }),
  role_id: z.number().int().positive('Select a role'),
  ...userLinkFields,
});

export const companyUserUpdateSchema = z.object({
  email: emailFieldSchema,
  full_name: requiredText('Name', { min: 2, max: TEXT_LIMITS.companyName }),
  password: z.union([z.literal(''), passwordFieldSchema]).optional(),
  role_id: z.number().int().positive('Select a role'),
  ...userLinkFields,
});

export const signupSchema = z.object({
  email: emailFieldSchema,
  password: passwordFieldSchema,
  full_name: requiredText('Name', { min: 2, max: TEXT_LIMITS.companyName }),
  company_name: requiredText('Company name', { min: 2, max: TEXT_LIMITS.companyName }),
  industry: z.string().min(1, 'Select an industry'),
  workforce_size: z.string().min(1, 'Select workforce size'),
});

const optPosInt = z.preprocess(
  (v) => (v === '' || v === null || v === undefined || Number(v) === 0 ? undefined : Number(v)),
  z.number().int().positive().optional()
);

const optUuid = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.string().uuid().optional()
);

const optStr = z.string().max(200).optional().or(z.literal(''));

/** Contact number on sites and clients: digits only, optional leading +. Blank allowed. */
export const contactNumber = z
  .string()
  .trim()
  .regex(CONTACT_NUMBER_RE, CONTACT_NUMBER_MSG)
  .optional()
  .or(z.literal(''));

/** Optional international phone stored as +{dial}{nationalDigits}. */
export const optPhone = z.string().superRefine((val, ctx) => {
  if (!val) return;
  if (!val.startsWith('+')) {
    ctx.addIssue({ code: 'custom', message: 'Select a country code and enter a valid number' });
    return;
  }
  const digits = val.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    ctx.addIssue({
      code: 'custom',
      message: 'Enter a valid phone number for the selected country',
    });
  }
});

const optDate = z.string().optional().or(z.literal(''));
const toOptInt = (v: unknown) => {
  if (v === '' || v === null || v === undefined) return 0;
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(999, Math.trunc(n)));
};
// Empty, hidden or half-typed number inputs arrive as '' or NaN (valueAsNumber); both mean "not set".
const toOptNum = (v: unknown) => {
  if (v === '' || v == null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const optInt = z.preprocess(toOptInt, z.number().int().min(0).max(999));
const toOptDay = (v: unknown) => {
  if (v === '' || v === null || v === undefined) return 1;
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(31, Math.trunc(n)));
};
const toOptMonth = (v: unknown) => {
  if (v === '' || v === null || v === undefined) return 1;
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(12, Math.trunc(n)));
};

export const guardSchema = z.object({
  title: optStr,
  first_name: requiredText('First name', { max: TEXT_LIMITS.name }),
  middle_name: optStr,
  last_name: requiredText('Last name', { max: TEXT_LIMITS.name }),
  gender: optStr,
  ethnicity: optStr,
  date_of_birth: optDate,
  email: optStr,
  phone: optPhone,
  work_phone: optPhone,
  job_title: optStr,
  employment_start_date: optDate,
  probation_end_date: optDate,
  address_line_1: optStr,
  address_line_2: optStr,
  address_line_3: optStr,
  town_city: optStr,
  county: optStr,
  postcode: optStr,
  country: optStr,
  address: optStr,
  service_area: optStr,
  nearby_areas: optStr,
  has_car: z.coerce.boolean().optional().default(false),
  available_days: optStr,
  availability_timing: optStr,
  pay_frequency: z.preprocess(
    (v) => (v === 'monthly' ? 'monthly' : 'weekly'),
    z.enum(['weekly', 'monthly'])
  ),
  emergency_first_name: optStr,
  emergency_last_name: optStr,
  emergency_mobile: optPhone,
  emergency_home_phone: optPhone,
  emergency_work_phone: optPhone,
  emergency_relationship: optStr,
  emergency_address_line_1: optStr,
  emergency_address_line_2: optStr,
  emergency_address_line_3: optStr,
  emergency_town_city: optStr,
  emergency_county: optStr,
  emergency_postcode: optStr,
  emergency_country: optStr,
  bank_account_name: z.string().max(60).optional().or(z.literal('')),
  bank_name: z.string().max(60).optional().or(z.literal('')),
  bank_branch: optStr,
  bank_account_number: optStr,
  bank_sort_code: optStr,
  tax_code: optStr,
  ni_number: optStr,
  passport_number: optStr,
  passport_country: optStr,
  passport_expiry_date: optDate,
  license_number: optStr,
  driving_licence_country: optStr,
  driving_licence_class: optStr,
  driving_licence_expiry_date: optDate,
  holiday_jurisdiction: optStr,
  employee_type: optStr,
  employment_pay_type: z.enum(['salaried', 'non_salaried']).optional().or(z.literal('')),
  pay_method: z.enum(['per_hour', 'per_job']).optional().or(z.literal('')),
  hourly_rate: z.preprocess(
    toOptNum,
    z.number().min(0).optional()
  ),
  per_job_rate: z.preprocess(
    toOptNum,
    z.number().min(0).optional()
  ),
  salary_amount: z.preprocess(
    toOptNum,
    z.number().min(0).optional()
  ),
  working_time_pattern: optStr,
  company_full_time_week_hrs: optInt,
  company_full_time_week_mins: optInt,
  entitlement_unit: optStr,
  contracted_week_hrs: optInt,
  contracted_week_mins: optInt,
  average_day_hrs: optInt,
  average_day_mins: optInt,
  annual_leave_equivalent_hrs: optInt,
  annual_leave_equivalent_mins: optInt,
  leave_year_start_day: z.preprocess(toOptDay, z.number().int().min(1).max(31)),
  leave_year_start_month: z.preprocess(toOptMonth, z.number().int().min(1).max(12)),
  leave_entitlement_hrs: optInt,
  leave_entitlement_mins: optInt,
  leave_allowance_hrs: optInt,
  leave_allowance_mins: optInt,
  badge_number: z.string().max(50).optional().or(z.literal('')),
  sia_number: z.string().max(50).optional().or(z.literal('')),
  sia_expiry_date: optDate,
  visa_status: z.string().max(100).optional().or(z.literal('')),
  visa_expiry_date: optDate,
  share_code: z.string().max(50).optional().or(z.literal('')),
  share_code_expiry_date: optDate,
  rtw_status: z.string().max(100).optional().or(z.literal('')),
  employment_history: z.string().max(10000).optional().or(z.literal('')),
  dbs_status: z.string().max(100).optional().or(z.literal('')),
  weekly_contracted_hours: z.preprocess(
    toOptNum,
    z.number().min(0).max(168).optional()
  ),
  contractor_id: optUuid,
  main_contractor_id: optPosInt,
  sub_contractor_id: optPosInt,
  create_login: z.boolean().default(false),
  login_password: z.string().optional().or(z.literal('')),
  // What a new portal login signs in with: the email or the mobile number.
  login_with: z.enum(['email', 'phone']).default('email'),
});

// .partial() drops the base object's own refinements, so the login cross-field rules are
// attached here — this is the schema the wizard actually validates on save.
export const guardSubmitSchema = guardSchema
  .partial()
  .required({
    first_name: true,
    last_name: true,
  })
  .superRefine((v, ctx) => {
    if (!v.create_login) return;
    if (v.login_with === 'phone') {
      if (!/^\+?[\d\s().-]{9,20}$/.test(String(v.phone ?? '').trim())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['phone'],
          message: 'A valid mobile number is required to sign in with it',
        });
      }
    } else if (!v.email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['email'],
        message: 'Email is required to create a portal login',
      });
    }
    const pw = passwordFieldSchema.safeParse(v.login_password ?? '');
    if (!pw.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['login_password'],
        message: pw.error.issues[0]?.message ?? PASSWORD_REQUIREMENTS_MSG,
      });
    }
  })
  .superRefine((v, ctx) => {
    const payType = v.employment_pay_type;
    if (!payType) return;
    if (payType === 'salaried') {
      if (v.salary_amount == null || Number.isNaN(Number(v.salary_amount))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['salary_amount'], message: 'Salary is required' });
      }
      const hrs =
        v.weekly_contracted_hours ?? ((Number(v.contracted_week_hrs) || 0) + (Number(v.contracted_week_mins) || 0) / 60);
      if (hrs == null || Number(hrs) <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['contracted_week_hrs'],
          message: 'Weekly hours are required for salaried staff',
        });
      }
    }
    if (payType === 'non_salaried') {
      if (!v.pay_method) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pay_method'], message: 'Payment method is required' });
      } else if (v.pay_method === 'per_hour' && (v.hourly_rate == null || Number.isNaN(Number(v.hourly_rate)))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hourly_rate'], message: 'Hourly rate is required' });
      } else if (v.pay_method === 'per_job' && (v.per_job_rate == null || Number.isNaN(Number(v.per_job_rate)))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['per_job_rate'], message: 'Per job rate is required' });
      }
    }
  });

export type GuardFormData = z.infer<typeof guardSchema>;

const isBlank = (v: unknown) => v == null || String(v).trim() === '';

/**
 * The save schema with mobile and/or email made mandatory. New staff need both; an edit
 * requires each one only when it is already on file (legacy staff saved without one can
 * still be edited), matching the API rule.
 */
export function guardSchemaRequiring(req: { phone?: boolean; email?: boolean }) {
  return guardSubmitSchema.superRefine((v, ctx) => {
    if (req.phone && isBlank(v.phone)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: 'Mobile number is required' });
    }
    if (req.email && isBlank(v.email)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email'], message: 'Email address is required' });
    } else if (!isBlank(v.email) && !emailFieldSchema.safeParse(String(v.email).trim()).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email'], message: 'Invalid email address' });
    }
  });
}

export type GuardSaveSchema = ReturnType<typeof guardSchemaRequiring>;

/** New staff must have a mobile number and an email address. */
export const guardCreateSchema = guardSchemaRequiring({ phone: true, email: true });

/** Comma/semicolon separated CC addresses for invoice emails (blank allowed, max 10). */
const ccEmailsSchema = z
  .string()
  .max(1000)
  .optional()
  .or(z.literal(''))
  .refine(
    (v) => {
      const list = (v ?? '').split(/[,;\s]+/).filter(Boolean);
      return list.length <= 10 && list.every((a) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(a));
    },
    { message: 'Enter valid email addresses separated by commas (up to 10)' }
  );

export const siteSchema = z
  .object({
    name: z
      .string()
      .min(2, 'Name must be at least 2 characters')
      .max(TEXT_LIMITS.siteName, tooLongMessage('Site name', TEXT_LIMITS.siteName)),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    client_id: z.number().int().optional().nullable(),
    address: z.string().max(200).optional().or(z.literal('')),
    assignment_instructions: z.string().max(20000).optional().or(z.literal('')),
    town_city: z.string().max(200).optional().or(z.literal('')),
    county: z.string().max(100).optional().or(z.literal('')),
    postcode: z.string().max(20).optional().or(z.literal('')),
    address_line_2: z.string().max(200).optional().or(z.literal('')),
    country: z.string().max(100).optional().or(z.literal('')),
    billing_name: z.string().max(200).optional().or(z.literal('')),
    invoice_address: z.string().max(500).optional().or(z.literal('')),
    billing_town_city: z.string().max(200).optional().or(z.literal('')),
    billing_county: z.string().max(100).optional().or(z.literal('')),
    billing_postcode: z.string().max(20).optional().or(z.literal('')),
    billing_address_line_2: z.string().max(200).optional().or(z.literal('')),
    billing_country: z.string().max(100).optional().or(z.literal('')),
    contact_person: z.string().max(100).optional().or(z.literal('')),
    contact_email: emailFieldSchema.optional().or(z.literal('')),
    invoice_cc_emails: ccEmailsSchema,
    contact_phone: contactNumber,
    contract_start_date: z.string().optional().or(z.literal('')),
    contract_end_date: z.string().optional().or(z.literal('')),
    site_type: z.union([z.literal(1), z.literal(2)], {
      error: 'Select Regular or Ad-hoc',
    }),
    reference: z.string().max(200).optional().or(z.literal('')),
    default_hourly_rate: z.number().min(0).optional().nullable(),
    staff_hourly_rate: z.number().min(0).optional().nullable(),
    latitude: z.number().min(-90).max(90).optional().nullable(),
    longitude: z.number().min(-180).max(180).optional().nullable(),
    geofence_radius_m: z.number().min(20).max(5000).optional().nullable(),
    contractor_id: optUuid,
    main_contractor_id: optPosInt,
    sub_contractor_id: optPosInt,
    create_login: z.boolean().default(false),
    login_email: emailFieldSchema.optional().or(z.literal('')),
    login_full_name: z.string().max(100).optional().or(z.literal('')),
    login_password: z.string().optional().or(z.literal('')),
  })
  // These only bind when a login is actually being created, so editing a site without
  // touching them stays valid — same shape as clientSchema's login refinement.
  .superRefine((v, ctx) => {
    if ((v.latitude == null) !== (v.longitude == null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [v.latitude == null ? 'latitude' : 'longitude'],
        message: 'Enter both latitude and longitude, or neither',
      });
    }
    if (!v.create_login) return;
    // No client requirement: a site with no client yields a standalone site login.
    if (!v.login_email && !v.contact_email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['login_email'],
        message: 'Email is required to create a portal login',
      });
    }
    const pw = passwordFieldSchema.safeParse(v.login_password ?? '');
    if (!pw.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['login_password'],
        message: pw.error.issues[0]?.message ?? PASSWORD_REQUIREMENTS_MSG,
      });
    }
  })
  .refine(
    (d) => {
      const hasDir = Boolean(d.contractor_id);
      const hasLegacy = Boolean(d.main_contractor_id) !== Boolean(d.sub_contractor_id);
      return (hasDir && !d.main_contractor_id && !d.sub_contractor_id) || (!hasDir && hasLegacy);
    },
    {
      message: 'Select a main contractor or a sub contractor (exactly one).',
      path: ['main_contractor_id'],
    }
  )
;
export type SiteFormData = z.infer<typeof siteSchema>;

export const assignmentSchema = z.object({
  guard_id: z.number().int().positive('Staff member is required'),
  site_id: z.number().int().positive('Site is required'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format'),
  shift_start: z.string().regex(/^([0-1][0-9]|2[0-3]):[0-5][0-9]$/, 'Invalid time format').optional().or(z.literal('')),
  shift_end: z.string().regex(/^([0-1][0-9]|2[0-3]):[0-5][0-9]$/, 'Invalid time format').optional().or(z.literal('')),
  break_minutes: z.number().int().min(0).optional(),
  shift_type: z.enum(['morning', 'afternoon', 'evening', 'night', 'weekend']).optional(),
});
export type AssignmentFormData = z.infer<typeof assignmentSchema>;

export const clientSchema = z
  .object({
    name: z.string().min(2, 'Name must be at least 2 characters').max(TEXT_LIMITS.companyName),
    email: emailFieldSchema.optional().or(z.literal('')),
    invoice_cc_emails: ccEmailsSchema,
    phone: contactNumber,
    address: z.string().max(200).optional().or(z.literal('')),
    town_city: z.string().max(200).optional().or(z.literal('')),
    county: z.string().max(100).optional().or(z.literal('')),
    postcode: z.string().max(20).optional().or(z.literal('')),
    address_line_2: z.string().max(200).optional().or(z.literal('')),
    country: z.string().max(100).optional().or(z.literal('')),
    billing_name: z.string().max(200).optional().or(z.literal('')),
    billing_address: z.string().max(500).optional().or(z.literal('')),
    billing_town_city: z.string().max(200).optional().or(z.literal('')),
    billing_county: z.string().max(100).optional().or(z.literal('')),
    billing_postcode: z.string().max(20).optional().or(z.literal('')),
    billing_address_line_2: z.string().max(200).optional().or(z.literal('')),
    billing_country: z.string().max(100).optional().or(z.literal('')),
    contact_person: z.string().max(100).optional().or(z.literal('')),
    double_rate_special_days: z.boolean().default(false),
    contract_start_date: z.string().optional().or(z.literal('')),
    contract_end_date: z.string().optional().or(z.literal('')),
    status: z.enum(['active', 'inactive']).default('active'),
    customer_type: z.enum(['business', 'individual']).default('business'),
    mobile: contactNumber,
    website: z.string().max(255).optional().or(z.literal('')),
    vat_number: z.string().max(50).optional().or(z.literal('')),
    company_number: z.string().max(50).optional().or(z.literal('')),
    // Typed as text; blank means no terms set.
    payment_terms_days: z
      .union([z.string(), z.number(), z.null()])
      .optional()
      .transform((v) => (v === '' || v == null ? null : Number(v)))
      .refine((v) => v == null || (Number.isInteger(v) && v >= 0 && v <= 365), 'Enter a whole number of days, 0 to 365'),
    notes: z.string().max(5000).optional().or(z.literal('')),
    reference: z.string().max(200).optional().or(z.literal('')),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Pick a colour').optional().or(z.literal('')),
    create_login: z.boolean().default(false),
    login_password: z.string().optional().or(z.literal('')),
  })
  // The password only has to satisfy the strength rules when a login is actually being
  // created, so editing a client without touching these fields stays valid.
  .superRefine((v, ctx) => {
    if (!v.create_login) return;
    if (!v.email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['email'],
        message: 'Email is required to create a portal login',
      });
    }
    const pw = passwordFieldSchema.safeParse(v.login_password ?? '');
    if (!pw.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['login_password'],
        message: pw.error.issues[0]?.message ?? PASSWORD_REQUIREMENTS_MSG,
      });
    }
  });

export const clientRenewSchema = z.object({
  new_end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date'),
  note: z.string().max(2000).optional().or(z.literal('')),
});

export const mainContractorSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(TEXT_LIMITS.companyName),
  contact_person: z.string().max(TEXT_LIMITS.companyName).optional().or(z.literal('')),
  phone: z.string().regex(/^[+]?[(]?[0-9]{1,4}[)]?[-\s.]?[(]?[0-9]{1,4}[)]?[-\s.]?[0-9]{1,9}$/, 'Invalid phone number').optional().or(z.literal('')),
  email: emailFieldSchema.optional().or(z.literal('')),
  address: z.string().max(200).optional().or(z.literal('')),
  town_city: z.string().max(200).optional().or(z.literal('')),
  postcode: z.string().max(20).optional().or(z.literal('')),
  registration_number: z.string().max(80).optional().or(z.literal('')),
  contract_start_date: z.string().optional().or(z.literal('')),
  contract_end_date: z.string().optional().or(z.literal('')),
  status: z.enum(['active', 'inactive']),
});

export const subContractorSchema = mainContractorSchema.extend({
  main_contractor_id: z.number().int().positive('Select a main contractor'),
});

/** New sites must have a postcode. Edits use this only when one is already on file. */
export const siteCreateSchema = siteSchema.superRefine((v, ctx) => {
  if (v.postcode == null || String(v.postcode).trim() === '') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['postcode'], message: 'Postcode is required' });
  }
});

/** New clients must have an email. Edits use this only when one is already on file. */
export const clientCreateSchema = clientSchema.superRefine((v, ctx) => {
  if (v.email == null || String(v.email).trim() === '') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email'], message: 'Email is required' });
  }
});
