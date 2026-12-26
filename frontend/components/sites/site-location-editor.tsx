'use client';

import { useId, useState } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import type { GeocodeResult } from '@/lib/types';
import { DEFAULT_RADIUS_M, MAX_RADIUS_M, MIN_RADIUS_M, SiteMap } from './site-map';

export type SiteLocationValue = {
  latitude?: number | null;
  longitude?: number | null;
  geofence_radius_m?: number | null;
};

const SLIDER_MAX_M = 1000;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

export const radiusIsValid = (r?: number | null) =>
  r == null || (Number.isFinite(r) && r >= MIN_RADIUS_M && r <= MAX_RADIUS_M);

/** Search, pin and radius for one site. The caller holds the value and saves it. */
export function SiteLocationEditor({
  value,
  onChange,
  siteAddress,
  mapClassName,
}: {
  value: SiteLocationValue;
  onChange: (v: SiteLocationValue) => void;
  /** Parts of the site's own address, for "Find from site address". */
  siteAddress?: { postcode?: string | null; full?: string | null };
  mapClassName?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [message, setMessage] = useState('');

  const { latitude: lat, longitude: lng } = value;
  const hasPin = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng);
  const radius = value.geofence_radius_m ?? DEFAULT_RADIUS_M;
  const radiusOk = radiusIsValid(value.geofence_radius_m);

  const place = (latitude: number, longitude: number) =>
    onChange({ ...value, latitude: round(latitude), longitude: round(longitude), geofence_radius_m: radius });

  const pick = (r: GeocodeResult) => {
    place(r.latitude, r.longitude);
    setResults([]);
    setMessage('Check the pin is on the building, and drag it if not.');
  };

  const search = async (...attempts: (string | null | undefined)[]) => {
    const queries = attempts.map((q) => (q ?? '').trim().slice(0, 200)).filter((q) => q.length >= 3);
    if (!queries.length) {
      setMessage('Enter an address or postcode.');
      return;
    }
    setBusy(true);
    setMessage('');
    setResults([]);
    try {
      for (const q of queries) {
        const found = await api.sites.geocode(q);
        if (found.length === 1) return pick(found[0]);
        if (found.length) return setResults(found);
      }
      setMessage('Nothing found. Try the postcode, or click the map to place the pin.');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Address search failed.');
    } finally {
      setBusy(false);
    }
  };

  const setCoord = (key: 'latitude' | 'longitude', raw: string) =>
    onChange({ ...value, [key]: raw.trim() === '' ? null : Number(raw) });

  const canUseAddress = Boolean(siteAddress?.postcode?.trim() || siteAddress?.full?.trim());

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor={`${id}-q`}>Find the site</Label>
        <div className="flex gap-2">
          <Input
            id={`${id}-q`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // This box sits inside the site form, which Enter would otherwise submit.
              e.preventDefault();
              void search(query);
            }}
            placeholder="Address or postcode"
          />
          <Button type="button" variant="outline" disabled={busy} onClick={() => void search(query)}>
            <Search className="size-4" />
            {busy ? 'Searching…' : 'Search'}
          </Button>
        </div>
        {canUseAddress ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0"
            disabled={busy}
            onClick={() => void search(siteAddress?.postcode, siteAddress?.full)}
          >
            <MapPin className="size-3.5" />
            Find from site address
          </Button>
        ) : null}
      </div>

      {results.length ? (
        <ul className="divide-y rounded-md border text-sm">
          {results.map((r) => (
            <li key={`${r.latitude},${r.longitude}`}>
              <button type="button" className="w-full px-3 py-2 text-start hover:bg-accent" onClick={() => pick(r)}>
                {r.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {message}
      </p>

      <SiteMap
        className={mapClassName}
        draft={hasPin ? { lat, lng, radius: radiusOk ? radius : DEFAULT_RADIUS_M } : null}
        onPlace={place}
      />

      {hasPin ? (
        <div className="space-y-1">
          <Label htmlFor={`${id}-r`}>Clock-in radius (metres)</Label>
          <div className="flex items-center gap-4">
            <Input
              id={`${id}-r`}
              type="number"
              step="1"
              min={MIN_RADIUS_M}
              max={MAX_RADIUS_M}
              className="w-28"
              aria-invalid={!radiusOk}
              value={value.geofence_radius_m ?? ''}
              placeholder={String(DEFAULT_RADIUS_M)}
              onChange={(e) =>
                onChange({ ...value, geofence_radius_m: e.target.value === '' ? null : Number(e.target.value) })
              }
            />
            <input
              type="range"
              aria-label="Clock-in radius"
              className="h-2 flex-1 cursor-pointer accent-primary"
              min={MIN_RADIUS_M}
              max={SLIDER_MAX_M}
              value={Math.min(radius, SLIDER_MAX_M)}
              onChange={(e) => onChange({ ...value, geofence_radius_m: Number(e.target.value) })}
            />
          </div>
          {radiusOk ? null : (
            <p className="text-xs text-destructive">
              Enter a radius from {MIN_RADIUS_M} to {MAX_RADIUS_M} metres.
            </p>
          )}
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0 text-destructive"
            onClick={() => {
              onChange({ latitude: null, longitude: null, geofence_radius_m: null });
              setMessage('Pin removed. Clock-ins at this site will not be checked against a location.');
            }}
          >
            <X className="size-3.5" />
            Remove pin
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No location yet. Search, or click the map to place the pin.</p>
      )}

      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground">Advanced: enter coordinates</summary>
        <div className="mt-2 grid grid-cols-2 gap-3">
          {(['latitude', 'longitude'] as const).map((key) => (
            <div key={key} className="space-y-1">
              <Label htmlFor={`${id}-${key}`} className="capitalize">
                {key}
              </Label>
              <Input
                id={`${id}-${key}`}
                type="number"
                step="any"
                value={value[key] ?? ''}
                onChange={(e) => setCoord(key, e.target.value)}
              />
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
