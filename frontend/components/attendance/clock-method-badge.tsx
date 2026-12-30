import { Building2, CircleHelp, MapPin, QrCode } from 'lucide-react';
import { Pill } from '@/components/module-dashboard';

const METHODS = {
  gps: { label: 'GPS', tone: 'positive', icon: MapPin, title: 'Inside the site boundary by GPS' },
  qr: { label: 'QR', tone: 'info', icon: QrCode, title: 'Scanned the QR code at the site' },
  office: { label: 'Office', tone: 'muted', icon: Building2, title: 'Recorded by the office' },
  unverified: { label: 'Not verified', tone: 'warning', icon: CircleHelp, title: 'Location was not confirmed' },
} as const;

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

/** How a clock in or out was accepted, and how far from the site's pin it was. */
export function ClockMethodBadge({
  method,
  distance,
  event,
}: {
  method?: string | null;
  distance?: number | null;
  event?: 'In' | 'Out';
}) {
  const spec = METHODS[method as keyof typeof METHODS];
  if (!spec) return null;
  const Icon = spec.icon;
  return (
    <span title={spec.title}>
      <Pill tone={spec.tone}>
        <Icon className="size-3" />
        {event ? `${event}: ` : ''}
        {spec.label}
        {distance != null ? ` · ${formatDistance(distance)}` : ''}
      </Pill>
    </span>
  );
}
