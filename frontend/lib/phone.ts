/** Dial codes and phone helpers for staff contact fields. Stored value is E.164-ish: +{dial}{national}. */

export type CountryDial = {
  code: string; // ISO 3166-1 alpha-2
  name: string;
  dial: string; // without +
  nationalLength: number; // expected digit count after dial code
  /** Drop a leading 0 from national numbers when composing E.164 (UK mobiles). */
  dropLeadingZero?: boolean;
};

export const PHONE_COUNTRIES: CountryDial[] = [
  { code: 'GB', name: 'United Kingdom', dial: '44', nationalLength: 10, dropLeadingZero: true },
  { code: 'IE', name: 'Ireland', dial: '353', nationalLength: 9, dropLeadingZero: true },
  { code: 'US', name: 'United States', dial: '1', nationalLength: 10 },
  { code: 'CA', name: 'Canada', dial: '1', nationalLength: 10 },
  { code: 'AE', name: 'United Arab Emirates', dial: '971', nationalLength: 9, dropLeadingZero: true },
  { code: 'SA', name: 'Saudi Arabia', dial: '966', nationalLength: 9, dropLeadingZero: true },
  { code: 'PK', name: 'Pakistan', dial: '92', nationalLength: 10, dropLeadingZero: true },
  { code: 'IN', name: 'India', dial: '91', nationalLength: 10 },
  { code: 'NG', name: 'Nigeria', dial: '234', nationalLength: 10, dropLeadingZero: true },
  { code: 'AU', name: 'Australia', dial: '61', nationalLength: 9, dropLeadingZero: true },
  { code: 'DE', name: 'Germany', dial: '49', nationalLength: 11, dropLeadingZero: true },
  { code: 'FR', name: 'France', dial: '33', nationalLength: 9, dropLeadingZero: true },
  { code: 'ES', name: 'Spain', dial: '34', nationalLength: 9 },
  { code: 'IT', name: 'Italy', dial: '39', nationalLength: 10 },
  { code: 'NL', name: 'Netherlands', dial: '31', nationalLength: 9, dropLeadingZero: true },
  { code: 'PL', name: 'Poland', dial: '48', nationalLength: 9 },
  { code: 'RO', name: 'Romania', dial: '40', nationalLength: 9, dropLeadingZero: true },
  { code: 'PT', name: 'Portugal', dial: '351', nationalLength: 9 },
  { code: 'BD', name: 'Bangladesh', dial: '880', nationalLength: 10, dropLeadingZero: true },
  { code: 'PH', name: 'Philippines', dial: '63', nationalLength: 10, dropLeadingZero: true },
];

export const DEFAULT_PHONE_COUNTRY = PHONE_COUNTRIES[0]; // GB +44

export function digitsOnly(value: string): string {
  return (value || '').replace(/\D/g, '');
}

export function composePhone(dial: string, national: string, dropLeadingZero?: boolean): string {
  let n = digitsOnly(national);
  if (dropLeadingZero && n.startsWith('0')) n = n.slice(1);
  if (!n) return '';
  return `+${digitsOnly(dial)}${n}`;
}

/**
 * Splits whatever was typed or pasted in the number box. A whole number ("+44 7344 833580",
 * "0044…", "447344833580") gives up its country code; anything else is the national part.
 */
export function splitPhoneEntry(raw: string, current: CountryDial): { country: CountryDial; national: string } {
  const text = (raw || '').trim().replace(/\(0\)/g, '');
  const max = (c: CountryDial) => c.nationalLength + (c.dropLeadingZero ? 1 : 0);
  const fit = (country: CountryDial, d: string) => ({ country, national: d.slice(0, max(country)) });
  let digits = digitsOnly(text);
  const international = text.startsWith('+') || digits.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  // The country already chosen wins, so a +1 number stays Canadian when Canada is picked.
  if ((international || digits.length > max(current)) && digits.startsWith(current.dial)) {
    return fit(current, digits.slice(current.dial.length));
  }
  if (international) {
    const c = [...PHONE_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length).find((x) => digits.startsWith(x.dial));
    if (c) return fit(c, digits.slice(c.dial.length));
  }
  return fit(current, digits);
}

export function parseStoredPhone(stored: string | null | undefined): {
  country: CountryDial;
  national: string;
} {
  const raw = (stored || '').trim();
  if (!raw) {
    return { country: DEFAULT_PHONE_COUNTRY, national: '' };
  }
  const digits = digitsOnly(raw.startsWith('+') ? raw : raw);
  // Longest dial match first
  const sorted = [...PHONE_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length);
  for (const c of sorted) {
    if (digits.startsWith(c.dial) && digits.length > c.dial.length) {
      return { country: c, national: digits.slice(c.dial.length) };
    }
  }
  // Local number without country — assume default country
  return { country: DEFAULT_PHONE_COUNTRY, national: digits };
}

export function validatePhoneValue(
  stored: string,
  required = false
): { ok: boolean; message?: string } {
  const v = (stored || '').trim();
  if (!v) {
    if (required) return { ok: false, message: 'Phone number is required' };
    return { ok: true };
  }
  if (!v.startsWith('+')) {
    return { ok: false, message: 'Select a country code and enter a valid number' };
  }
  const { country, national } = parseStoredPhone(v);
  const n = digitsOnly(national);
  if (!n) return { ok: false, message: 'Enter the phone number' };
  if (!/^\d+$/.test(n)) return { ok: false, message: 'Phone number must be digits only' };
  // Allow slight variance (±1) for some countries, but enforce a sensible band
  const min = Math.max(6, country.nationalLength - 1);
  const max = country.nationalLength + 1;
  if (n.length < min || n.length > max) {
    return {
      ok: false,
      message: `Enter ${country.nationalLength} digits for ${country.name} (+${country.dial})`,
    };
  }
  return { ok: true };
}

/**
 * Contact numbers on staff, sites and clients: digits only, with an optional leading +
 * for the country code. No letters, spaces, dashes or brackets.
 */
export const CONTACT_NUMBER_RE = /^\+?\d{7,15}$/;
export const CONTACT_NUMBER_MSG = 'Numbers only (7–15 digits, + allowed at the start)';

/** Strips everything but digits as the user types, keeping a leading +. */
export function sanitizeContactNumber(raw: string): string {
  const s = (raw || '').trim().replace(/\(0\)/g, '');
  const d = digitsOnly(s).slice(0, 15);
  return s.startsWith('+') ? `+${d}` : d;
}

/** Error message for a contact number, or null when it is blank or valid. */
export function contactNumberError(value: string | null | undefined): string | null {
  const v = (value || '').trim();
  if (!v) return null;
  return CONTACT_NUMBER_RE.test(v) ? null : CONTACT_NUMBER_MSG;
}
