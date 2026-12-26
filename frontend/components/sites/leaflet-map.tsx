'use client';

/** The Leaflet map itself. Import it through ./site-map: Leaflet needs a browser. */

import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

const DEFAULT_RADIUS_M = 150;

export type MapPin = { id: number; name: string; lat: number; lng: number; radius?: number | null };
export type DraftPin = { lat: number; lng: number; radius: number };

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const UK_CENTRE: L.LatLngTuple = [52.8, -1.6];

const pinIcon = (active: boolean) =>
  L.divIcon({
    className: '',
    iconSize: [28, 36],
    iconAnchor: [14, 35],
    html: `<svg viewBox="0 0 28 36" width="28" height="36" class="${active ? 'text-primary' : 'text-slate-500'} drop-shadow"><path fill="currentColor" stroke="#fff" stroke-width="1.5" d="M14 1C6.8 1 1 6.8 1 14c0 9.4 13 21 13 21s13-11.6 13-21C27 6.8 21.2 1 14 1z"/><circle cx="14" cy="14" r="4.5" fill="#fff"/></svg>`,
  });

const circleStyle = (active: boolean): L.PathOptions => ({
  weight: 1.5,
  fillOpacity: active ? 0.2 : 0.12,
  className: active ? 'stroke-primary fill-primary' : 'stroke-slate-500 fill-slate-500',
});

export default function LeafletMap({
  pins = [],
  activeId,
  onSelect,
  draft,
  onPlace,
  className,
}: {
  pins?: MapPin[];
  activeId?: number | null;
  onSelect?: (id: number) => void;
  /** The pin being placed. Setting `onPlace` makes the map editable. */
  draft?: DraftPin | null;
  onPlace?: (lat: number, lng: number) => void;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pinLayer = useRef<L.LayerGroup | null>(null);
  const draftLayer = useRef<{ marker: L.Marker; circle: L.Circle } | null>(null);
  /** Where the user themselves last put the pin, so the view does not jump after a drag. */
  const placed = useRef('');
  const callbacks = useRef({ onSelect, onPlace });
  useEffect(() => {
    callbacks.current = { onSelect, onPlace };
  });

  useEffect(() => {
    if (!host.current) return;
    const m = L.map(host.current, { scrollWheelZoom: false }).setView(UK_CENTRE, 6);
    L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    }).addTo(m);
    // The wheel scrolls the page until the map has been clicked.
    m.on('focus', () => m.scrollWheelZoom.enable());
    m.on('blur', () => m.scrollWheelZoom.disable());
    m.on('click', (e) => {
      if (!callbacks.current.onPlace) return;
      const { lat, lng } = e.latlng.wrap();
      placed.current = `${lat},${lng}`;
      callbacks.current.onPlace(lat, lng);
    });
    pinLayer.current = L.layerGroup().addTo(m);
    map.current = m;
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(host.current);
    return () => {
      resize.disconnect();
      m.remove();
      map.current = null;
      draftLayer.current = null;
    };
  }, []);

  const pinsKey = JSON.stringify(pins);
  useEffect(() => {
    const layer = pinLayer.current;
    if (!layer) return;
    layer.clearLayers();
    for (const p of JSON.parse(pinsKey) as MapPin[]) {
      const active = p.id === activeId;
      L.circle([p.lat, p.lng], {
        radius: p.radius ?? DEFAULT_RADIUS_M,
        interactive: false,
        ...circleStyle(active),
      }).addTo(layer);
      const tip = document.createElement('span');
      tip.textContent = p.name;
      L.marker([p.lat, p.lng], { icon: pinIcon(active), alt: p.name, zIndexOffset: active ? 1000 : 0 })
        .bindTooltip(tip, { direction: 'top', offset: [0, -32] })
        .on('click', () => callbacks.current.onSelect?.(p.id))
        .addTo(layer);
    }
  }, [pinsKey, activeId]);

  // Show the chosen site, or every pin when none is chosen.
  const editing = Boolean(onPlace);
  useEffect(() => {
    const m = map.current;
    if (!m || editing) return;
    const all = JSON.parse(pinsKey) as MapPin[];
    const active = all.find((p) => p.id === activeId);
    const show = active ? [active] : all;
    if (!show.length) return;
    const bounds = L.latLngBounds([]);
    for (const p of show) bounds.extend(L.latLng(p.lat, p.lng).toBounds((p.radius ?? DEFAULT_RADIUS_M) * 3));
    // Leave room for the site card that sits over the right of a wide map.
    const card = active && m.getSize().x > 560 ? 270 : 0;
    m.fitBounds(bounds, { maxZoom: 17, paddingBottomRight: [card, 0] });
  }, [pinsKey, activeId, editing]);

  const lat = draft?.lat;
  const lng = draft?.lng;
  const radius = draft?.radius ?? DEFAULT_RADIUS_M;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (lat == null || lng == null) {
      draftLayer.current?.marker.remove();
      draftLayer.current?.circle.remove();
      draftLayer.current = null;
      return;
    }
    if (!draftLayer.current) {
      const circle = L.circle([lat, lng], { radius, interactive: false, ...circleStyle(true) }).addTo(m);
      const marker = L.marker([lat, lng], { icon: pinIcon(true), draggable: true, alt: 'Site location' }).addTo(m);
      marker.on('drag', () => circle.setLatLng(marker.getLatLng()));
      marker.on('dragend', () => {
        const at = marker.getLatLng().wrap();
        placed.current = `${at.lat},${at.lng}`;
        callbacks.current.onPlace?.(at.lat, at.lng);
      });
      draftLayer.current = { marker, circle };
    }
    draftLayer.current.marker.setLatLng([lat, lng]);
    draftLayer.current.circle.setLatLng([lat, lng]).setRadius(radius);
  }, [lat, lng, radius]);

  // Follow a pin that came from a search or from typed coordinates.
  useEffect(() => {
    const m = map.current;
    if (!m || lat == null || lng == null || placed.current === `${lat},${lng}`) return;
    m.fitBounds(L.latLng(lat, lng).toBounds(Math.max(radius * 3, 400)), { maxZoom: 18 });
    // Changing only the radius must not move the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng]);

  return (
    <div
      ref={host}
      role="region"
      aria-label="Map"
      // isolate keeps Leaflet's own z-indexes under dialogs and menus.
      className={cn(
        'isolate h-80 w-full overflow-hidden rounded-lg border bg-muted dark:[&_.leaflet-tile-pane]:brightness-75 dark:[&_.leaflet-tile-pane]:contrast-110',
        onPlace && '[&.leaflet-grab]:cursor-crosshair',
        className
      )}
    />
  );
}
