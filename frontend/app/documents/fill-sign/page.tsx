'use client';

import { Suspense } from 'react';
import { CentreTypePage } from '@/components/documents/centre-type-page';

export default function FillSignPage() {
  return (
    <Suspense fallback={null}>
      <CentreTypePage docType="fill_sign" />
    </Suspense>
  );
}
