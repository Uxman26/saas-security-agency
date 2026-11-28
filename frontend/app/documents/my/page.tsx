'use client';

import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { DashboardHeader } from '@/components/module-dashboard';
import { CentreNav } from '@/components/documents/centre-nav';
import { MyDocumentsList } from '@/components/documents/my-documents-list';

export default function MyDocumentsPage() {
  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-6 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            title="My documents & forms"
            description="Documents assigned to you to read, complete or sign."
          />
          <CentreNav />
          <MyDocumentsList />
        </div>
      </AppShell>
    </ProtectedRoute>
  );
}
