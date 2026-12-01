'use client';

import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils';
import type { Palette, SceneFactory, SceneHandle } from './run-scene';
import { LIGHT_FX } from './site-page';

export type FxKind = 'orb' | 'tunnel' | 'wire' | 'portal' | 'wave';

/** One chunk per scene; three.js itself is a shared chunk cached across pages. */
const LOADERS: Record<FxKind, () => Promise<{ default: SceneFactory }>> = {
  orb: () => import('./scenes/orb'),
  tunnel: () => import('./scenes/tunnel'),
  wire: () => import('./scenes/wire'),
  portal: () => import('./scenes/portal'),
  wave: () => import('./scenes/wave'),
};

type Props = {
  kind: FxKind;
  palette: Palette;
  className?: string;
  fov?: number;
};

/**
 * Lazy 3D backdrop. Renders nothing heavy until the browser is idle, runs only while
 * on screen, and quietly stays empty if WebGL is unavailable.
 */
export function FxCanvas({ kind, palette, className, fov }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  // Rebuild the scene when the light/dark toggle flips.
  const { resolvedTheme } = useTheme();
  const key = `${kind}|${palette.a}|${palette.b}|${palette.c ?? ''}|${resolvedTheme ?? ''}`;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowPower =
      window.matchMedia('(pointer: coarse)').matches ||
      (nav.hardwareConcurrency ?? 8) <= 4 ||
      (nav.deviceMemory ?? 8) <= 4;

    // Inside a dark section (or dark mode) keep the glow; on the light page draw with ink.
    const light = !host.closest('.dark');

    let handle: SceneHandle | null = null;
    let disposed = false;
    let visible = false;

    const start = async () => {
      try {
        const [{ runScene }, mod] = await Promise.all([import('./run-scene'), LOADERS[kind]()]);
        if (disposed) return;
        handle = runScene(host, mod.default, { palette: light ? LIGHT_FX : palette, reduceMotion, lowPower, light, fov });
        handle.setActive(visible);
        requestAnimationFrame(() => !disposed && setReady(true));
      } catch {
        /* No WebGL — the CSS backdrop carries the page. */
      }
    };

    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const idle = w.requestIdleCallback
      ? w.requestIdleCallback(() => void start(), { timeout: 900 })
      : window.setTimeout(() => void start(), 120);

    const io = new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        handle?.setActive(visible);
      },
      { rootMargin: '120px 0px' }
    );
    io.observe(host);

    return () => {
      disposed = true;
      if (w.cancelIdleCallback) w.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      io.disconnect();
      handle?.dispose();
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- palette/fov are captured by `key`
  }, [key]);

  return (
    <div
      ref={hostRef}
      aria-hidden
      className={cn('pointer-events-none transition-opacity duration-[1400ms]', ready ? 'opacity-100' : 'opacity-0', className)}
    />
  );
}
