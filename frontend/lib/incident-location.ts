import { api } from '@/lib/api';

const cache = new Map<string, string>();

function key(lat: number, lng: number) {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

/** Resolve a recorded incident fix to a street address. Coordinates stay unchanged. */
export async function incidentLocationName(
  lat?: number | null,
  lng?: number | null,
): Promise<string | null> {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const cacheKey = key(lat, lng);
  const hit = cache.get(cacheKey);
  if (hit) return hit;
  try {
    const result = await api.incidents.locationName(lat, lng);
    const name = (result.location_name || '').trim();
    if (!name) return null;
    cache.set(cacheKey, name);
    return name;
  } catch {
    return null;
  }
}
