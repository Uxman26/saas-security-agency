import type { Metadata } from 'next';
import { SITE_URL } from '@/lib/site';

export const OG_ALT = 'ControlOps (Control Operations) — workforce operations and rota management software';

const abs = (title: string, description: string, path = '/'): Metadata => {
  const url = `${SITE_URL}${path === '/' ? '' : path}`;
  return {
    title: { absolute: title },
    description,
    metadataBase: new URL(SITE_URL),
    // Locale is a cookie, not a URL prefix, so every public URL serves English to crawlers.
    // One canonical per page; hreflang would need separate /ar URLs (see docs/seo/AUDIT.md).
    alternates: { canonical: url },
    robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
    openGraph: {
      type: 'website',
      locale: 'en_GB',
      url,
      siteName: 'ControlOps',
      title,
      description,
      // Explicit so pages that set their own openGraph still carry the share card.
      images: [{ url: '/opengraph-image.png', width: 1200, height: 630, alt: OG_ALT }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: ['/opengraph-image.png'],
    },
  };
};

export const homeMetadata = abs(
  'Workforce Management & Rota Software UK | ControlOps',
  'UK workforce operations software for shift-based teams: staff rotas and scheduling, attendance, sites, compliance records, payroll preparation and invoicing.',
  '/'
);

export const aboutMetadata = abs(
  'About ControlOps | Workforce Operations Software',
  'Learn how ControlOps helps shift-based service businesses manage workforces, rotas, sites, operational records, payroll preparation and billing.',
  '/about'
);

export const pricingMetadata = abs(
  'ControlOps Pricing | Workforce and Rota Software Plans',
  'Compare ControlOps Basic, Standard, Premium and Enterprise plans for rota scheduling, workforce records, payroll preparation and invoicing. 6-month free trial.',
  '/pricing'
);

export const bookDemoMetadata = abs(
  'Book a Demo | ControlOps Workforce & Rota Software',
  'Book a tailored demonstration of ControlOps workforce, rota, attendance, records, payroll preparation and client billing workflows for your operation.',
  '/book-demo'
);

export const platformMetadata = abs(
  'Platform Features | ControlOps Workforce Operations Software',
  'Workforce management, staff rotas and shifts, sites, workforce documents, rates and allowances, payroll preparation and client invoicing in one platform.',
  '/platform'
);

export const industriesMetadata = abs(
  'Workforce Software by Industry | Control Operations',
  'ControlOps for security companies, cleaning and facilities, event staffing, temporary staffing and other multi-site, shift-based service businesses.',
  '/industries'
);

export const securityIndustryMetadata = abs(
  'Security Workforce Management Software UK | Control Operations',
  'Manage guards, sites, rotas, SIA records, subcontractors, payroll information and client invoices with ControlOps.',
  '/industries/security'
);

export const cleaningIndustryMetadata = abs(
  'Cleaning & Facilities Workforce Software | Control Operations',
  'Schedule cleaning and facilities teams across client locations while managing workforce records, rates, payroll preparation and billing.',
  '/industries/cleaning-facilities'
);

export const eventIndustryMetadata = abs(
  'Event Staffing & Rota Management Software | Control Operations',
  'Organise temporary workers, venues, assignments, documents, rates, payroll information and client billing.',
  '/industries/event-staffing'
);

export const staffingIndustryMetadata = abs(
  'Temporary Staffing Operations Software | Control Operations',
  'Manage workers, client assignments, pay and charge rates, payroll preparation and invoices in one operational platform.',
  '/industries/temporary-staffing'
);

export const privacyMetadata = abs(
  'Privacy Notice | Control Operations',
  'How ControlOps collects, uses and protects personal data for its UK workforce operations website and SaaS platform.',
  '/privacy'
);

export const termsMetadata = abs(
  'Terms of Service | Control Operations',
  'Terms governing use of the ControlOps workforce operations SaaS platform and public website for UK business customers.',
  '/terms'
);

export const cookiesMetadata = abs(
  'Cookie Policy | Control Operations',
  'How ControlOps uses cookies and similar technologies on controlops.co.uk and the ControlOps Service.',
  '/cookies'
);

export const contactMetadata = abs(
  'Contact ControlOps | Control Operations',
  'Contact ControlOps for demos, sales questions and support with our UK workforce operations, rota and payroll-preparation software.',
  '/contact'
);

export const helpMetadata = abs(
  'Help Centre | Control Operations',
  'ControlOps Help Centre guides: getting started, staff and documents, sites, rotas and shifts, payroll and invoices, reports, settings, FAQ and support.',
  '/help'
);

export const securityPageMetadata = abs(
  'Security & Data Protection | Control Operations',
  'How ControlOps approaches application security, access control and operational safeguards for workforce and client data.',
  '/security'
);

export const dpaMetadata = abs(
  'Data Processing Agreement | Control Operations',
  'Data Processing Agreement for ControlOps SaaS customers processing personal data in the UK.',
  '/dpa'
);

export const accessibilityMetadata = abs(
  'Accessibility Statement | Control Operations',
  'Accessibility statement for the ControlOps public website and SaaS application.',
  '/accessibility'
);

export const noIndexFollow: Metadata = {
  robots: { index: false, follow: true },
};

export const indexFollow: Metadata = {
  robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
};
