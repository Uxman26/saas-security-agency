'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/auth-context';
import { storageGet } from '@/lib/safe-storage';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

/** The signed-in company's logo as an image source, or null while loading or when none is set. */
export function useCompanyLogo(): string | null {
  const { user } = useAuth();
  const [logoSrc, setLogoSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.logo_url) {
      setLogoSrc(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    const token = storageGet('token')?.trim();
    void (async () => {
      try {
        const res = await fetch(`${API_URL}${user.logo_url}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: 'no-store',
        });
        if (!res.ok) return;
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setLogoSrc(objectUrl);
      } catch {
        if (!cancelled) setLogoSrc(null);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [user?.logo_url]);

  return logoSrc;
}
