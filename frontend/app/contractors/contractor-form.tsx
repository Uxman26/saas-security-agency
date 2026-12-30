'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PhoneInput } from '@/components/ui/phone-input';
import { AddressFields } from '@/components/address-fields';
import { DEFAULT_SITE_COLOR, SiteColorPicker } from '@/components/site-color-picker';
import { CLIENT_BILLING_KEYS, STD_ADDRESS_KEYS, readAddress, writeAddressStrings } from '@/lib/address';
import { DEFAULT_COUNTRY } from '@/lib/countries';
import type { ContractorExtraFields, DirectoryContractor } from '@/lib/types';

/** Every field is text while editing; contractorPayload turns it into the API shape. */
export type ContractorFormValues = {
  name: string;
  type: 'main' | 'sub';
  contact_email: string;
  contact_phone: string;
  address: string;
  address_line_2: string;
  town_city: string;
  county: string;
  postcode: string;
  country: string;
} & { [K in keyof ContractorExtraFields]: string };

const EXTRA_KEYS: (keyof ContractorExtraFields)[] = [
  'contact_person',
  'mobile',
  'website',
  'reference',
  'vat_number',
  'company_number',
  'billing_name',
  'billing_address',
  'billing_address_line_2',
  'billing_town_city',
  'billing_county',
  'billing_postcode',
  'billing_country',
  'payment_terms_days',
  'contract_start_date',
  'contract_end_date',
  'color',
  'notes',
];

const empty: ContractorFormValues = {
  name: '',
  type: 'main',
  contact_email: '',
  contact_phone: '',
  address: '',
  address_line_2: '',
  town_city: '',
  county: '',
  postcode: '',
  country: DEFAULT_COUNTRY,
  ...(Object.fromEntries(EXTRA_KEYS.map((k) => [k, ''])) as { [K in keyof ContractorExtraFields]: string }),
};

/** Form values for an existing contractor. */
export function contractorInitial(row: DirectoryContractor): ContractorFormValues {
  const out: ContractorFormValues = {
    ...empty,
    name: row.name,
    type: row.type,
    contact_email: row.contact_email || '',
    contact_phone: row.contact_phone || '',
    ...(writeAddressStrings(readAddress(row, STD_ADDRESS_KEYS), STD_ADDRESS_KEYS) as Partial<ContractorFormValues>),
  };
  for (const k of EXTRA_KEYS) {
    const v = row[k];
    out[k] = v == null ? '' : String(v);
  }
  return out;
}

const clean = (v: string) => v.trim().replace(/[<>]/g, '');

/** The general (client-style) fields as the API takes them: blanks become null. */
export function contractorExtras(v: ContractorFormValues): ContractorExtraFields {
  const out = {} as Record<string, string | number | null>;
  for (const k of EXTRA_KEYS) {
    const s = k === 'notes' ? v[k].trim() : clean(v[k]);
    out[k] = s === '' ? null : s;
  }
  out.payment_terms_days = out.payment_terms_days == null ? null : Number(out.payment_terms_days);
  if (out.billing_postcode) out.billing_postcode = String(out.billing_postcode).toUpperCase();
  return out as unknown as ContractorExtraFields;
}

export function ContractorForm({
  initial,
  onSubmit,
  loading,
  allowSubContractors: _allowSubContractors,
  submitLabel,
}: {
  initial?: Partial<ContractorFormValues>;
  onSubmit: (v: ContractorFormValues) => void | Promise<void>;
  loading: boolean;
  allowSubContractors: boolean;
  submitLabel: string;
}) {
  const [form, setForm] = useState<ContractorFormValues>({ ...empty, ...initial });
  const [phoneError, setPhoneError] = useState('');
  const [termsError, setTermsError] = useState('');

  useEffect(() => {
    setForm({ ...empty, ...initial });
    setPhoneError('');
    setTermsError('');
  }, [initial]);

  const set = (k: keyof ContractorFormValues, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const text = (k: keyof ContractorFormValues) => ({
    value: form[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(k, e.target.value),
  });

  return (
    <form
      className="min-w-0 max-w-full space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const name = clean(form.name);
        if (!name) return;
        const phone = form.contact_phone.trim();
        if (phone && !/^\+[0-9]{7,15}$/.test(phone)) {
          setPhoneError('Enter a valid phone number (digits only)');
          return;
        }
        const terms = form.payment_terms_days.trim();
        if (terms && !(/^\d+$/.test(terms) && Number(terms) <= 365)) {
          setTermsError('Enter a whole number of days, 0 to 365');
          return;
        }
        setPhoneError('');
        setTermsError('');
        void onSubmit({
          ...form,
          name,
          contact_email: clean(form.contact_email),
          contact_phone: phone,
          address: clean(form.address),
          address_line_2: clean(form.address_line_2),
          town_city: clean(form.town_city),
          county: clean(form.county),
          postcode: clean(form.postcode).toUpperCase(),
          country: form.country.trim(),
        });
      }}
    >
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>
            Name <span className="text-destructive">*</span>
          </Label>
          <Input className="min-w-0" {...text('name')} required maxLength={120} />
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>Type</Label>
          <Select value={form.type} onValueChange={(v) => set('type', v as 'main' | 'sub')}>
            <SelectTrigger className="min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="main">Main contractor</SelectItem>
              <SelectItem value="sub">Sub-contractor</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>
            Reference <span className="text-muted-foreground font-normal">(optional)</span>
          </Label>
          <Input {...text('reference')} maxLength={200} placeholder="Who referred this contractor?" />
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Contract start</Label>
          <Input type="date" {...text('contract_start_date')} />
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Contract expiry</Label>
          <Input type="date" {...text('contract_end_date')} />
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>Payment terms (days)</Label>
          <Input
            type="number"
            min={0}
            max={365}
            step={1}
            className="sm:max-w-[200px]"
            value={form.payment_terms_days}
            onChange={(e) => {
              set('payment_terms_days', e.target.value);
              if (termsError) setTermsError('');
            }}
            placeholder="e.g. 30"
          />
          {termsError ? <p className="text-xs text-destructive">{termsError}</p> : null}
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>Contractor colour</Label>
          <SiteColorPicker value={form.color || DEFAULT_SITE_COLOR} onChange={(c) => set('color', c)} />
        </div>
        <div className="min-w-0 sm:col-span-2">
          <AddressFields
            idPrefix="contractor"
            value={readAddress(form, STD_ADDRESS_KEYS)}
            onChange={(a) => setForm((f) => ({ ...f, ...(writeAddressStrings(a, STD_ADDRESS_KEYS) as Partial<ContractorFormValues>) }))}
          />
        </div>

        <div className="sm:col-span-2 border-t pt-3">
          <p className="text-sm font-semibold">Registered company / billing details</p>
          <p className="text-xs text-muted-foreground">
            The contractor&rsquo;s legal name and registered address, if different from the above.
          </p>
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>Registered company name</Label>
          <Input {...text('billing_name')} maxLength={200} placeholder="e.g. ABC Holdings Limited" />
        </div>
        <div className="space-y-1 min-w-0">
          <Label>VAT number</Label>
          <Input {...text('vat_number')} maxLength={50} placeholder="GB123456789" />
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Company registration no.</Label>
          <Input {...text('company_number')} maxLength={50} placeholder="12345678" />
        </div>
        <div className="min-w-0 sm:col-span-2 space-y-2">
          <Label className="text-sm font-medium">Registered / billing address</Label>
          <AddressFields
            idPrefix="contractor-billing"
            value={readAddress(form, CLIENT_BILLING_KEYS)}
            onChange={(a) => setForm((f) => ({ ...f, ...(writeAddressStrings(a, CLIENT_BILLING_KEYS) as Partial<ContractorFormValues>) }))}
          />
        </div>

        <div className="sm:col-span-2 border-t pt-3">
          <p className="text-sm font-semibold">Contact</p>
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Contact Person</Label>
          <Input {...text('contact_person')} maxLength={100} placeholder="John Smith" />
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Contact Email</Label>
          <Input className="min-w-0" type="email" {...text('contact_email')} maxLength={254} placeholder="john@example.com" />
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Contact Phone</Label>
          <PhoneInput
            value={form.contact_phone}
            onChange={(v) => {
              set('contact_phone', v);
              if (phoneError) setPhoneError('');
            }}
          />
          {phoneError ? <p className="text-xs text-destructive">{phoneError}</p> : null}
        </div>
        <div className="space-y-1 min-w-0">
          <Label>Mobile</Label>
          <Input {...text('mobile')} maxLength={50} placeholder="+44 7000 000000" />
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>Website</Label>
          <Input {...text('website')} maxLength={255} placeholder="www.example.com" />
        </div>
        <div className="space-y-1 min-w-0 sm:col-span-2">
          <Label>Notes</Label>
          <Textarea rows={3} {...text('notes')} maxLength={5000} placeholder="Anything worth knowing about this contractor" />
        </div>
      </div>
      <Button type="submit" disabled={loading} className="w-full">
        {loading ? 'Saving…' : submitLabel}
      </Button>
    </form>
  );
}
