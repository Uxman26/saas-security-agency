'use client';

import dynamic from 'next/dynamic';

/** The site map, loaded in the browser only and only when a screen shows one. */
export const SiteMap = dynamic(() => import('./leaflet-map'), {
  ssr: false,
  loading: () => <div className="h-80 w-full animate-pulse rounded-lg border bg-muted" />,
});

export type { MapPin } from './leaflet-map';

/** Used when a site has a pin but no radius of its own (the API's default). */
export const DEFAULT_RADIUS_M = 150;
export const MIN_RADIUS_M = 20;
export const MAX_RADIUS_M = 5000;
