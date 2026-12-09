'use client';

import * as React from 'react';
import { Input } from '@/components/ui/input';
import { sanitizeContactNumber } from '@/lib/phone';

/**
 * Text box for a contact number: letters, spaces and symbols are dropped as they are
 * typed or pasted, so only digits (and a leading +) reach the form. Works with
 * react-hook-form's register() as well as a controlled value/onChange.
 */
export function ContactNumberInput({ onChange, ...props }: React.ComponentProps<typeof Input>) {
  return (
    <Input
      type="tel"
      inputMode="tel"
      autoComplete="tel"
      maxLength={16}
      {...props}
      onChange={(e) => {
        const clean = sanitizeContactNumber(e.target.value);
        if (clean !== e.target.value) e.target.value = clean;
        onChange?.(e);
      }}
    />
  );
}
