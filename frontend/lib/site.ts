export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://controlops.co.uk').replace(/\/$/, '');

export const GA_MEASUREMENT_ID = (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || '').trim();

/** Brand facts used by metadata, JSON-LD and llms.txt. Keep in line with the visible site copy. */
export const SITE_NAME = 'ControlOps';
export const SITE_LEGAL_NAME = 'Control Operations';
export const SITE_EMAIL = 'info@controlops.co.uk';
export const SITE_TAGLINE = 'Command with Clarity';
export const SITE_SUMMARY =
  'ControlOps (Control Operations) is UK workforce operations software for shift-based service businesses: staff and contractor records, client sites, rotas and shifts, attendance, patrols, incidents, payroll preparation and client invoicing in one platform.';
export const SITE_SAME_AS = [
  'https://www.linkedin.com/showcase/control-operations',
  'https://www.facebook.com/people/Control-Operations/61591486731565/',
  'https://apps.apple.com/us/app/controlops/id6826312490',
  'https://play.google.com/store/apps/details?id=uk.co.controlops',
] as const;

/** Search-engine ownership tokens. Empty by default; set at build time (NEXT_PUBLIC_* are inlined). */
export const SITE_VERIFICATION = {
  google: (process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION || '').trim(),
  bing: (process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION || '').trim(),
  yandex: (process.env.NEXT_PUBLIC_YANDEX_VERIFICATION || '').trim(),
};

export const PUBLIC_SITEMAP_PATHS = [
  '/',
  '/platform',
  '/pricing',
  '/about',
  '/industries',
  '/industries/security',
  '/industries/cleaning-facilities',
  '/industries/event-staffing',
  '/industries/temporary-staffing',
  '/book-demo',
  '/contact',
  '/help',
  '/privacy',
  '/terms',
  '/cookies',
  '/security',
  '/dpa',
  '/accessibility',
] as const;

/**
 * Logged-in app, auth and API paths. Shared by robots.txt (Disallow) and next.config
 * (X-Robots-Tag: noindex + no-store), so the two lists cannot drift apart.
 */
export const PRIVATE_ROOTS = [
  'clock',
  'dashboard',
  'admin',
  'settings',
  'guards',
  'sites',
  'clients',
  'contractors',
  'sub-contractors',
  'vendors',
  'assignments',
  'rota',
  'upcoming-bookings',
  'payroll',
  'allowances',
  'invoices',
  'custom-invoices',
  'receipts',
  'custom-receipts',
  'recurring-invoices',
  'statements',
  'payments',
  'accounts',
  'expenses',
  'fixed-expenses',
  'documents',
  'reports',
  'tasks',
  'requests',
  'incidents',
  'accident-reports',
  'occurrence-sheets',
  'patrol',
  'lone-worker',
  'leads',
  'attendance',
  'absence',
  'holidays',
  'client-portal',
  'my-portal',
  'signup',
  'login',
  'secret',
  'forgot-password',
  'reset-password',
  'verify-email',
  'payment-pending',
  'auth',
  'help-assistant',
] as const;
