'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { ModuleHeader, ModulePage } from '@/components/module-layout';
import { Button } from '@/components/ui/button';

/** Opens the custom receipt form on the Receipts page, as Custom Invoices does for invoices. */
export default function CustomReceiptsPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/receipts?custom=1');
  }, [router]);
  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <ModuleHeader
            title="Custom Receipts"
            description="Create a receipt for a payment taken without an invoice."
            actions={
              <Button asChild>
                <Link href="/receipts?custom=1">Open custom receipt</Link>
              </Button>
            }
          />
        </ModulePage>
      </AppShell>
    </ProtectedRoute>
  );
}
