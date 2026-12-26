'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Printer, RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Pill } from '@/components/module-dashboard';
import { radiusIsValid, SiteLocationEditor, type SiteLocationValue } from '@/components/sites/site-location-editor';
import { DEFAULT_RADIUS_M, SiteMap } from '@/components/sites/site-map';
import { useSites } from '@/hooks/use-sites';
import { formatAddress, readAddress, STD_ADDRESS_KEYS } from '@/lib/address';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { Site } from '@/lib/types';
import { cn } from '@/lib/utils';

const addressOf = (s: Site) => formatAddress(readAddress(s, STD_ADDRESS_KEYS)).replace(/\n/g, ', ');
const hasPin = (s: Site): s is Site & { latitude: number; longitude: number } =>
  s.latitude != null && s.longitude != null;

function SiteQr({ site }: { site: Site }) {
  const [src, setSrc] = useState('');
  const [version, setVersion] = useState(0);
  const [failed, setFailed] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let url = '';
    let live = true;
    api.sites
      .clockQr(site.id, 'png')
      .then((blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
        setFailed('');
      })
      .catch((e) => live && setFailed(e instanceof Error ? e.message : 'Could not load the QR code.'));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [site.id, version]);

  const print = async () => {
    // Opened before the download: browsers block a window opened after a wait.
    const tab = window.open('', '_blank');
    try {
      const url = URL.createObjectURL(await api.sites.clockQr(site.id, 'pdf'));
      if (tab) tab.location.href = url;
      else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      tab?.close();
      toast.error(e instanceof Error ? e.message : 'Could not open the QR code.');
    }
  };

  const rotate = async () => {
    setBusy(true);
    try {
      await api.sites.rotateClockQr(site.id);
      setVersion((v) => v + 1);
      setConfirming(false);
      toast.success('New QR code created. Print it and replace the old one.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create a new QR code.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {failed ? (
        <p className="text-sm text-destructive">{failed}</p>
      ) : src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={`Clock-in QR code for ${site.name}`} className="mx-auto size-44 rounded-md bg-white p-1" />
      ) : (
        <div className="mx-auto size-44 animate-pulse rounded-md bg-muted" />
      )}
      <p className="text-xs text-muted-foreground">
        Put this up by the door. Staff scan it with their phone to clock in or out when GPS does not register.
      </p>
      {confirming ? (
        <div className="space-y-2 rounded-md border border-destructive/40 p-2 text-sm">
          <p>Printed copies of the current code will stop working.</p>
          <div className="flex gap-2">
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void rotate()}>
              {busy ? 'Creating…' : 'Replace code'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          <Button size="sm" onClick={() => void print()}>
            <Printer className="size-4" /> Print QR code
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
            <RefreshCw className="size-4" /> New QR code
          </Button>
        </div>
      )}
    </div>
  );
}

function EditLocation({ site, onClose }: { site: Site; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState<SiteLocationValue>({
    latitude: site.latitude,
    longitude: site.longitude,
    geofence_radius_m: site.geofence_radius_m,
  });
  const [saving, setSaving] = useState(false);
  const onePart = (value.latitude == null) !== (value.longitude == null);

  const save = async () => {
    setSaving(true);
    try {
      await api.sites.updateLocation(site.id, {
        latitude: value.latitude ?? null,
        longitude: value.longitude ?? null,
        geofence_radius_m: value.geofence_radius_m ?? null,
      });
      await qc.refetchQueries({ queryKey: ['sites', 'list'] });
      toast.success(value.latitude == null ? 'Location removed' : 'Location saved');
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the location.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Clock-in location: {site.name}</DialogTitle>
        </DialogHeader>
        <SiteLocationEditor
          value={value}
          onChange={setValue}
          siteAddress={{ postcode: site.postcode, full: addressOf(site) }}
        />
        {hasPin(site) ? null : (
          <p className="text-xs text-muted-foreground">
            Once saved, your clock-in rules apply to staff at this site.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving || onePart || !radiusIsValid(value.geofence_radius_m)} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save location'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ClockLocations({ canEdit }: { canEdit: boolean }) {
  const { data: sites = [], isLoading } = useSites();
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [cardTab, setCardTab] = useState<'overview' | 'qr'>('overview');

  const listed = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sites
      .filter((s) => !q || `${s.name} ${addressOf(s)}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [sites, search]);
  const pins = useMemo(
    () =>
      sites
        .filter(hasPin)
        .map((s) => ({ id: s.id, name: s.name, lat: s.latitude, lng: s.longitude, radius: s.geofence_radius_m })),
    [sites]
  );
  const selected = sites.find((s) => s.id === selectedId);
  const editing = sites.find((s) => s.id === editingId);

  const select = (id: number) => {
    setSelectedId(id);
    setCardTab('overview');
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {pins.length} of {sites.length} sites have a location. Clock-in rules only apply to sites that have one.
      </p>
      <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="space-y-3">
          <Input
            aria-label="Search sites"
            placeholder="Search sites…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border lg:max-h-[34rem]">
            {listed.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  aria-pressed={s.id === selectedId}
                  onClick={() => select(s.id)}
                  className={cn(
                    'w-full space-y-1 px-3 py-2.5 text-start text-sm hover:bg-accent',
                    s.id === selectedId && 'bg-accent'
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{s.name}</span>
                    {hasPin(s) ? null : <Pill tone="warning">No location</Pill>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{addressOf(s) || 'No address'}</span>
                </button>
              </li>
            ))}
            {listed.length ? null : (
              <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                {isLoading ? 'Loading…' : 'No sites found.'}
              </li>
            )}
          </ul>
        </div>

        <div className="relative flex min-w-0 flex-col gap-4">
          {selected ? (
            <div className="z-10 w-full space-y-3 rounded-xl border bg-card p-4 shadow-card sm:absolute sm:end-3 sm:top-3 sm:w-64">
              <div className="flex items-start justify-between gap-2">
                <h2 className="min-w-0 break-words font-semibold">{selected.name}</h2>
                <button type="button" aria-label="Close" onClick={() => setSelectedId(null)}>
                  <X className="size-4 text-muted-foreground" />
                </button>
              </div>
              {canEdit ? (
                <div className="flex gap-4 border-b text-sm">
                  {(['overview', 'qr'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={cardTab === t}
                      onClick={() => setCardTab(t)}
                      className={cn(
                        '-mb-px border-b-2 pb-1.5',
                        cardTab === t ? 'border-primary font-medium' : 'border-transparent text-muted-foreground'
                      )}
                    >
                      {t === 'qr' ? 'QR code' : 'Overview'}
                    </button>
                  ))}
                </div>
              ) : null}
              {canEdit && cardTab === 'qr' ? (
                <SiteQr key={selected.id} site={selected} />
              ) : (
                <>
                  <dl className="space-y-2 text-sm">
                    <div>
                      <dt className="font-medium">Address</dt>
                      <dd className="text-muted-foreground">{addressOf(selected) || 'No address'}</dd>
                    </div>
                    <div>
                      <dt className="font-medium">Radius</dt>
                      <dd className="text-muted-foreground">
                        {hasPin(selected) ? `${selected.geofence_radius_m ?? DEFAULT_RADIUS_M} m` : 'No location set'}
                      </dd>
                    </div>
                  </dl>
                  {canEdit ? (
                    <Button size="sm" variant="outline" className="w-full" onClick={() => setEditingId(selected.id)}>
                      <Pencil className="size-4" /> {hasPin(selected) ? 'Edit location' : 'Set location'}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
          <SiteMap pins={pins} activeId={selectedId} onSelect={select} className="h-96 lg:h-[37rem]" />
        </div>
      </div>
      {editing ? <EditLocation key={editing.id} site={editing} onClose={() => setEditingId(null)} /> : null}
    </div>
  );
}
