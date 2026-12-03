/** The standard address: first line, second line, town/city, county, postcode, country. */
export type AddressValue = {
  line1: string;
  line2: string;
  town: string;
  county: string;
  postcode: string;
  country: string;
};

export const EMPTY_ADDRESS: AddressValue = { line1: '', line2: '', town: '', county: '', postcode: '', country: '' };

/**
 * Read an address off a record by its column names, e.g.
 * `readAddress(client, { line1: 'address', line2: 'address_line_2', ... })`.
 */
export type AddressKeys = Record<keyof AddressValue, string>;

export function readAddress(row: object | null | undefined, keys: AddressKeys): AddressValue {
  const r = (row ?? {}) as Record<string, unknown>;
  const get = (k: string) => (r[k] == null ? '' : String(r[k]));
  return {
    line1: get(keys.line1),
    line2: get(keys.line2),
    town: get(keys.town),
    county: get(keys.county),
    postcode: get(keys.postcode),
    country: get(keys.country),
  };
}

/** The record fields for an address; blank parts are sent as null so they clear. */
export function writeAddress(v: AddressValue, keys: AddressKeys): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  (Object.keys(keys) as (keyof AddressValue)[]).forEach((k) => {
    const s = (v[k] ?? '').trim();
    out[keys[k]] = s ? (k === 'postcode' ? s.toUpperCase() : s) : null;
  });
  return out;
}

/** Column names used by most records (clients, sites, contractors, vendors, company). */
export const STD_ADDRESS_KEYS: AddressKeys = {
  line1: 'address',
  line2: 'address_line_2',
  town: 'town_city',
  county: 'county',
  postcode: 'postcode',
  country: 'country',
};

/**
 * An address the way it is printed: first line, second line, town, county, postcode and
 * country, each on its own line (join with whitespace-pre-line to show it). Mirrors the
 * backend's invoice_billto.address_block, so a preview matches the PDF.
 */
export function addressLines(
  street?: string | null,
  town?: string | null,
  county?: string | null,
  postcode?: string | null,
  line2?: string | null,
  country?: string | null
): string {
  const streetLines = [street, line2]
    .flatMap((s) => (s ?? '').split('\n'))
    .map((l) => l.trim())
    .filter(Boolean);
  const rest = [town, county, postcode, country].map((v) => (v ?? '').trim()).filter(Boolean);
  return [...streetLines, ...rest].join('\n');
}

export function formatAddress(v: AddressValue): string {
  return addressLines(v.line1, v.town, v.county, v.postcode, v.line2, v.country);
}

/** A client's registered / billing address. */
export const CLIENT_BILLING_KEYS: AddressKeys = {
  line1: 'billing_address',
  line2: 'billing_address_line_2',
  town: 'billing_town_city',
  county: 'billing_county',
  postcode: 'billing_postcode',
  country: 'billing_country',
};

/** A site's registered / billing (invoice) address. */
export const SITE_BILLING_KEYS: AddressKeys = { ...CLIENT_BILLING_KEYS, line1: 'invoice_address' };

/** A staff member's home address. */
export const GUARD_ADDRESS_KEYS: AddressKeys = {
  line1: 'address_line_1',
  line2: 'address_line_2',
  town: 'town_city',
  county: 'county',
  postcode: 'postcode',
  country: 'country',
};

/** The emergency contact address kept on the staff record itself. */
export const GUARD_EMERGENCY_KEYS: AddressKeys = {
  line1: 'emergency_address_line_1',
  line2: 'emergency_address_line_2',
  town: 'emergency_town_city',
  county: 'emergency_county',
  postcode: 'emergency_postcode',
  country: 'emergency_country',
};

/** A lead's address (town is stored as `city`). */
export const LEAD_ADDRESS_KEYS: AddressKeys = { ...STD_ADDRESS_KEYS, town: 'city' };

/** Like writeAddress, but keeps blanks as '' (for local form state rather than an API body). */
export function writeAddressStrings(v: AddressValue, keys: AddressKeys): Record<string, string> {
  const out: Record<string, string> = {};
  (Object.keys(keys) as (keyof AddressValue)[]).forEach((k) => {
    out[keys[k]] = v[k] ?? '';
  });
  return out;
}
