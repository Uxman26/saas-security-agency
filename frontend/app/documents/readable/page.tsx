'use client';

import { Suspense } from 'react';
import { CentreTypePage } from '@/components/documents/centre-type-page';

export default function ReadableDocumentsPage() {
  return (
    <Suspense fallback={null}>
      <CentreTypePage docType="readable" />
    </Suspense>
  );
}
