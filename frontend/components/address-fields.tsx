'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { COUNTRIES } from '@/lib/countries';
import type { AddressKeys, AddressValue } from '@/lib/address';

const COUNTRY_OPTIONS = COUNTRIES.map((c) => ({ value: c, label: c }));

type Props = {
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  /** Prefix for input ids, so two address blocks on one form stay distinct. */
  idPrefix?: string;
  disabled?: boolean;
  /** Asterisk on line 1 and postcode, or on the postcode alone. */
  required?: boolean | 'postcode';
  /** Per-field errors, keyed like AddressValue. */
  errors?: Partial<Record<keyof AddressValue, string | undefined>>;
};

/**
 * The one address layout used everywhere:
 * first line, second line, town/city, county, postcode, country (dropdown).
 */
export function AddressFields({ value, onChange, idPrefix = 'addr', disabled, required, errors }: Props) {
  const set = (k: keyof AddressValue) => (v: string) => onChange({ ...value, [k]: v });
  const field = (k: keyof AddressValue, label: string, placeholder: string, extra?: { autoComplete?: string; upper?: boolean }) => (
    <div className="space-y-1.5">
      <Label htmlFor={`${idPrefix}-${k}`}>
        {label}
        {(required === true && k === 'line1') || (required && k === 'postcode') ? <span className="text-destructive"> *</span> : null}
      </Label>
      <Input
        id={`${idPrefix}-${k}`}
        value={value[k] ?? ''}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete={extra?.autoComplete}
        aria-invalid={!!errors?.[k]}
        onChange={(e) => set(k)(extra?.upper ? e.target.value.toUpperCase() : e.target.value)}
      />
      {errors?.[k] ? <p className="text-xs text-destructive">{errors[k]}</p> : null}
    </div>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">{field('line1', 'First line of address', 'e.g. 12 High Street', { autoComplete: 'address-line1' })}</div>
      <div className="sm:col-span-2">{field('line2', 'Second line of address', 'e.g. Unit 4 (optional)', { autoComplete: 'address-line2' })}</div>
      {field('town', 'Town/City', 'e.g. Harrow', { autoComplete: 'address-level2' })}
      {field('county', 'County', 'e.g. Middlesex', { autoComplete: 'address-level1' })}
      {field('postcode', 'Post Code', 'e.g. HA7 1NP', { autoComplete: 'postal-code', upper: true })}
      <div className="space-y-1.5">
        <Label>Country</Label>
        <SearchableSelect
          value={value.country || ''}
          onChange={set('country')}
          options={COUNTRY_OPTIONS}
          placeholder="Select country"
          searchPlaceholder="Search countries…"
          disabled={disabled}
        />
      </div>
    </div>
  );
}

/**
 * AddressFields bound to a react-hook-form form, by field names, e.g.
 * `<FormAddressFields form={form} keys={STD_ADDRESS_KEYS} />`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function FormAddressFields({ form, keys, idPrefix, disabled, required }: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  form: { watch: (name: any) => any; setValue: (name: any, value: any, opts?: any) => void; formState: { errors: any } };
  keys: AddressKeys;
  idPrefix?: string;
  disabled?: boolean;
  required?: boolean;
}) {
  const value = Object.fromEntries(
    (Object.keys(keys) as (keyof AddressValue)[]).map((k) => [k, (form.watch(keys[k]) as string | null | undefined) ?? ''])
  ) as AddressValue;
  const errs = form.formState.errors ?? {};
  const errors = Object.fromEntries(
    (Object.keys(keys) as (keyof AddressValue)[]).map((k) => [k, errs[keys[k]]?.message as string | undefined])
  ) as Partial<Record<keyof AddressValue, string | undefined>>;
  return (
    <AddressFields
      value={value}
      idPrefix={idPrefix}
      disabled={disabled}
      required={required}
      errors={errors}
      onChange={(next) => {
        (Object.keys(keys) as (keyof AddressValue)[]).forEach((k) => {
          if (next[k] !== value[k]) form.setValue(keys[k], next[k], { shouldDirty: true, shouldValidate: !!errs[keys[k]] });
        });
      }}
    />
  );
}
