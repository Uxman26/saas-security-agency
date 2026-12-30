'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/report-client-error';

/** Last-resort boundary for crashes in the root layout itself; it replaces the whole page. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportClientError(error, 'render', error.digest);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 16 }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 600 }}>Something went wrong</h1>
          <p style={{ color: '#666', maxWidth: 420 }}>
            An unexpected error occurred and it has been logged for our team. Please try again.
          </p>
          <button onClick={reset} style={{ marginTop: 12, padding: '8px 16px', borderRadius: 6, border: '1px solid #ccc', cursor: 'pointer' }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
