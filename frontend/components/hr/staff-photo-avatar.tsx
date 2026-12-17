'use client';

/**
 * Circular staff avatar that prefers the authenticated photo blob, falling back
 * to initials when no photo_url is set or the fetch fails.
 */

import { useAuthBlobUrl } from '@/lib/use-auth-blob-url';
import { cn } from '@/lib/utils';

function initialsOf(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function StaffPhotoAvatar({
  name,
  photoUrl,
  className,
  textClassName,
}: {
  name: string;
  photoUrl?: string | null;
  className?: string;
  textClassName?: string;
}) {
  const src = useAuthBlobUrl(photoUrl);

  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- blob URL from authenticated fetch
      <img
        src={src}
        alt=""
        className={cn('size-7 shrink-0 rounded-full object-cover bg-muted', className)}
      />
    );
  }

  return (
    <span
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary',
        className,
        textClassName,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
