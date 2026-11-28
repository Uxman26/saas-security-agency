'use client';

import { Suspense } from 'react';
import { CentreTypePage } from '@/components/documents/centre-type-page';

export default function FillableFormsPage() {
  return (
    <Suspense fallback={null}>
      <CentreTypePage docType="fillable" />
    </Suspense>
  );
}
