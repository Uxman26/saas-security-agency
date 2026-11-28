'use client';

import { Suspense } from 'react';
import { CentreTypePage } from '@/components/documents/centre-type-page';

export default function ReadSignPage() {
  return (
    <Suspense fallback={null}>
      <CentreTypePage docType="read_sign" />
    </Suspense>
  );
}
