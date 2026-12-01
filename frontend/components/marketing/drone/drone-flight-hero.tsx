'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ShieldCheck, TriangleAlert, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DroneFrame, DroneSceneHandle } from './drone-scene';

export type FlightChapter = { kicker: string; title: string; accent: string; text: string };

export type FlightCopy = {
  trust: string;
  scroll: string;
  rec: string;
  live: string;
  unit: string;
  lockGuard: string;
  lockSite: string;
  lockIncident: string;
  lockHq: string;
  guardTitle: string;
  guardName: string;
  guardMeta: string;
  guardBadge: string;
  alertTitle: string;
  alertText: string;
  chapters: FlightChapter[];
  nav: string[];
};

type Props = {
  copy: FlightCopy;
  stats: { value: string; label: string }[];
  primaryCta: { label: string; href: string };
  secondaryCta: { label: string; href: string };
  finalCta: { label: string; href: string };
  finalSecondaryCta: { label: string; href: string };
};

const CHAPTERS = 6;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const bump = (c: number, i: number, w = 0.75) => clamp01(1 - Math.abs(c - i) / w);

/* --------------------------------------------------------------- buttons */

export function NoirButton({
  href,
  children,
  variant = 'primary',
  className,
}: {
  href: string;
  children: React.ReactNode;
  variant?: 'primary' | 'ghost';
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cn(
        'group inline-flex h-12 items-center justify-center gap-2 rounded-full px-6 text-sm font-semibold transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFB000] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060605]',
        variant === 'primary'
          ? 'bg-gradient-to-b from-[#FFB000] to-[#FF7700] text-[#140A00] shadow-[0_0_0_1px_rgba(255,217,133,0.55)_inset,0_10px_40px_-10px_rgba(255,136,0,0.8)] hover:shadow-[0_0_0_1px_rgba(255,217,133,0.8)_inset,0_14px_50px_-8px_rgba(255,136,0,0.95)] hover:brightness-110'
          : 'border border-[#FFD985]/25 bg-white/[0.04] text-[#F5F1EA] backdrop-blur-md hover:border-[#FFD985]/50 hover:bg-white/[0.08]',
        className
      )}
    >
      {children}
      {variant === 'primary' && (
        <ArrowRight className="size-4 transition-transform duration-300 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" />
      )}
    </Link>
  );
}

/* ------------------------------------------------------------------- HUD */

function Corner({ className }: { className: string }) {
  return <span className={cn('absolute size-7 border-[#FFD985]/50', className)} aria-hidden />;
}

function LockBox({
  boxRef,
  label,
  tone = 'amber',
  size = 64,
}: {
  boxRef: React.RefObject<HTMLDivElement | null>;
  label: string;
  tone?: 'amber' | 'alert';
  size?: number;
}) {
  const color = tone === 'alert' ? 'border-[#FF3B14]' : 'border-[#FFB000]';
  return (
    <div
      ref={boxRef}
      className="pointer-events-none absolute start-0 top-0 opacity-0 will-change-transform"
      style={{ width: size, height: size }}
      aria-hidden
    >
      <div className="absolute inset-0 animate-[lock-in_1.6s_ease-in-out_infinite]">
        <span className={cn('absolute start-0 top-0 size-3 border-s border-t', color)} />
        <span className={cn('absolute end-0 top-0 size-3 border-e border-t', color)} />
        <span className={cn('absolute bottom-0 start-0 size-3 border-b border-s', color)} />
        <span className={cn('absolute bottom-0 end-0 size-3 border-b border-e', color)} />
      </div>
      <span
        className={cn(
          'absolute start-full top-0 ms-2 whitespace-nowrap rounded-sm px-1.5 py-0.5 font-mono text-xs tracking-wider',
          tone === 'alert' ? 'bg-[#FF3B14]/90 text-white' : 'bg-[#FFB000]/90 text-[#140A00]'
        )}
      >
        {label}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ hero */

export function DroneFlightHero({
  copy,
  stats,
  primaryCta,
  secondaryCta,
  finalCta,
  finalSecondaryCta,
}: Props) {
  const sectionRef = useRef<HTMLElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const chapterRefs = useRef<(HTMLDivElement | null)[]>([]);
  const navRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const cueRef = useRef<HTMLDivElement>(null);

  const altRef = useRef<HTMLSpanElement>(null);
  const spdRef = useRef<HTMLSpanElement>(null);
  const hdgRef = useRef<HTMLSpanElement>(null);
  const gpsRef = useRef<HTMLSpanElement>(null);
  const tcRef = useRef<HTMLSpanElement>(null);
  const tapeRef = useRef<HTMLDivElement>(null);

  const guardBoxRef = useRef<HTMLDivElement>(null);
  const siteBoxRef = useRef<HTMLDivElement>(null);
  const incidentBoxRef = useRef<HTMLDivElement>(null);
  const hqBoxRef = useRef<HTMLDivElement>(null);
  const guardCardRef = useRef<HTMLDivElement>(null);
  const alertCardRef = useRef<HTMLDivElement>(null);

  const [ready, setReady] = useState(false);

  const chapters = copy.chapters.slice(0, CHAPTERS);

  useEffect(() => {
    const section = sectionRef.current;
    const host = hostRef.current;
    if (!section || !host) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowPower =
      window.matchMedia('(pointer: coarse)').matches ||
      (nav.hardwareConcurrency ?? 8) <= 4 ||
      (nav.deviceMemory ?? 8) <= 4;
    const rtl = document.documentElement.dir === 'rtl';

    const getProgress = () => {
      const r = section.getBoundingClientRect();
      const total = r.height - window.innerHeight;
      return total > 0 ? clamp01(-r.top / total) : 0;
    };

    /* Chapter copy follows the raw scroll position so text never lags the finger. */
    const paintChapters = () => {
      const c = getProgress() * (CHAPTERS - 1);
      chapterRefs.current.forEach((el, i) => {
        if (!el) return;
        const o = clamp01(1 - Math.abs(c - i) * 1.9);
        el.style.opacity = String(o);
        el.style.transform = `translate3d(0, ${(i - c) * 56}px, 0)`;
        el.style.visibility = o < 0.01 ? 'hidden' : 'visible';
        el.style.pointerEvents = o > 0.6 ? 'auto' : 'none';
      });
      const active = Math.round(c);
      navRefs.current.forEach((el, i) => el?.setAttribute('data-active', String(i === active)));
      if (progressBarRef.current) progressBarRef.current.style.transform = `scaleY(${c / (CHAPTERS - 1)})`;
      if (cueRef.current) cueRef.current.style.opacity = String(clamp01(1 - c * 3));
    };

    let scrollRaf = 0;
    const onScroll = () => {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(paintChapters);
    };
    paintChapters();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    /* HUD: driven by the scene's eased camera so boxes stay glued to targets. */
    const started = performance.now();
    let firstFrame = true;
    const place = (
      el: HTMLDivElement | null,
      t: { x: number; y: number; visible: boolean },
      weight: number,
      dx = 0,
      dy = 0,
      clampWidth = 0
    ) => {
      if (!el) return;
      const o = t.visible ? weight : 0;
      let x = t.x + dx;
      const y = t.y + dy;
      if (clampWidth) {
        // Flip to the other side of the target rather than run under the chapter index.
        const limit = host.clientWidth - (host.clientWidth >= 1024 ? 230 : 12);
        if (x + clampWidth > limit) x = t.x - Math.abs(dx) - clampWidth;
        x = Math.max(12, x);
      }
      el.style.opacity = String(o);
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      el.style.visibility = o < 0.02 ? 'hidden' : 'visible';
    };
    const onFrame = (f: DroneFrame) => {
      if (firstFrame) {
        firstFrame = false;
        setReady(true);
      }
      const c = f.progress * (CHAPTERS - 1);
      if (altRef.current) altRef.current.textContent = `${f.altitude.toFixed(0).padStart(3, '0')} m`;
      if (spdRef.current) spdRef.current.textContent = `${f.speed.toFixed(1)} m/s`;
      if (hdgRef.current) hdgRef.current.textContent = `${f.heading.toFixed(0).padStart(3, '0')}°`;
      if (gpsRef.current)
        gpsRef.current.textContent = `${Math.abs(f.lat).toFixed(4)}° N  ${Math.abs(f.lon).toFixed(4)}° W`;
      if (tapeRef.current) tapeRef.current.style.transform = `translate3d(${-f.heading * 2}px,0,0)`;
      if (tcRef.current) {
        const s = (performance.now() - started) / 1000;
        const p = (n: number) => String(Math.floor(n)).padStart(2, '0');
        tcRef.current.textContent = `${p(s / 3600)}:${p((s / 60) % 60)}:${p(s % 60)}:${p((s * 25) % 25)}`;
      }
      const s = 32; // half lock-box size
      place(guardBoxRef.current, f.targets.guard, bump(c, 2), -s, -s);
      place(guardCardRef.current, f.targets.guard, bump(c, 2, 0.6), 48, -16, 232);
      place(siteBoxRef.current, f.targets.site, bump(c, 3), -48, -48);
      place(incidentBoxRef.current, f.targets.incident, bump(c, 4), -48, -48);
      place(alertCardRef.current, f.targets.incident, bump(c, 4, 0.6), -140, 64, 280);
      place(hqBoxRef.current, f.targets.hq, bump(c, 5, 1), -s, -s);
    };

    /* Load three.js after first paint, and only run while the section is on screen. */
    let scene: DroneSceneHandle | null = null;
    let disposed = false;
    let visible = true;
    const start = async () => {
      try {
        const { createDroneScene } = await import('./drone-scene');
        if (disposed) return;
        scene = createDroneScene(host, {
          getProgress,
          onFrame,
          reduceMotion,
          lowPower,
          shiftRight: () => (window.innerWidth >= 1024 ? (rtl ? -0.15 : 0.15) : 0),
        });
        scene.setActive(visible);
      } catch {
        /* No WebGL: the CSS poster stays up and the copy still works. */
      }
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const idleId = w.requestIdleCallback
      ? w.requestIdleCallback(() => void start(), { timeout: 900 })
      : window.setTimeout(() => void start(), 150);

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        scene?.setActive(visible);
      },
      { rootMargin: '100px 0px' }
    );
    io.observe(section);

    return () => {
      disposed = true;
      if (w.cancelIdleCallback) w.cancelIdleCallback(idleId);
      else window.clearTimeout(idleId);
      cancelAnimationFrame(scrollRaf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      io.disconnect();
      scene?.dispose();
    };
  }, []);

  const jumpTo = (i: number) => {
    const section = sectionRef.current;
    if (!section) return;
    const top = section.getBoundingClientRect().top + window.scrollY;
    const total = section.offsetHeight - window.innerHeight;
    window.scrollTo({ top: top + (total * i) / (CHAPTERS - 1), behavior: 'smooth' });
  };

  const [hero, ...rest] = chapters;

  return (
    <section
      ref={sectionRef}
      className="dark site-dark relative"
      style={{ height: `${CHAPTERS * 100}svh` }}
      aria-label={hero?.title}
    >
      <div className="sticky top-0 h-svh w-full overflow-hidden bg-[#060605] text-[#F5F1EA]">
        {/* Poster: shows instantly and stays if WebGL is unavailable. */}
        <div
          aria-hidden
          className={cn('drone-poster absolute inset-0 transition-opacity duration-[1200ms]', ready && 'opacity-0')}
        />
        <div ref={hostRef} className={cn('absolute inset-0 transition-opacity duration-[1200ms]', ready ? 'opacity-100' : 'opacity-0')} />

        {/* Lens: vignette, scanlines, grain. */}
        <div aria-hidden className="drone-lens pointer-events-none absolute inset-0" />

        {/* Legibility wash behind the copy. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(0deg,rgba(6,6,5,0.92)_0%,rgba(6,6,5,0.55)_38%,transparent_65%)] lg:bg-[linear-gradient(90deg,rgba(6,6,5,0.85)_0%,rgba(6,6,5,0.5)_32%,transparent_55%)] rtl:lg:bg-[linear-gradient(270deg,rgba(6,6,5,0.85)_0%,rgba(6,6,5,0.5)_32%,transparent_55%)]"
        />

        {/* Viewfinder frame. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-4 bottom-4 top-[5.25rem] md:inset-x-8 md:bottom-8 md:top-[6.5rem]">
          <Corner className="start-0 top-0 border-s border-t" />
          <Corner className="end-0 top-0 border-e border-t" />
          <Corner className="bottom-0 start-0 border-b border-s" />
          <Corner className="bottom-0 end-0 border-b border-e" />
          <div className="absolute left-1/2 top-1/2 hidden size-10 -translate-x-1/2 -translate-y-1/2 md:block">
            <span className="absolute start-1/2 top-0 h-3 w-px bg-[#FFD985]/40" />
            <span className="absolute bottom-0 start-1/2 h-3 w-px bg-[#FFD985]/40" />
            <span className="absolute start-0 top-1/2 h-px w-3 bg-[#FFD985]/40" />
            <span className="absolute end-0 top-1/2 h-px w-3 bg-[#FFD985]/40" />
          </div>

          {/* Top telemetry. */}
          <div className="absolute inset-x-6 top-4 flex items-start justify-between gap-4 font-mono text-xs uppercase tracking-[0.18em] text-[#F5F1EA]/75 md:inset-x-10">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-[#FF3B14]">
                <span className="size-2 animate-pulse rounded-full bg-[#FF3B14] shadow-[0_0_10px_#FF3B14]" />
                {copy.rec}
              </span>
              <span className="hidden sm:inline">{copy.unit}</span>
              <span ref={tcRef} className="tabular-nums text-[#FFD985]">
                00:00:00:00
              </span>
            </div>
            <div className="hidden items-center gap-4 md:flex">
              <span className="inline-flex items-center gap-1.5">
                <span className="rounded-sm border border-[#FFB000]/60 px-1 text-[#FFB000]">{copy.live}</span>4K · 60
              </span>
              <span className="inline-flex items-end gap-0.5" aria-hidden>
                {[4, 6, 8, 10].map((h) => (
                  <span key={h} className="w-1 bg-[#FFD985]/80" style={{ height: h }} />
                ))}
              </span>
              <span>BAT 87%</span>
            </div>
          </div>

          {/* Heading tape. */}
          <div className="absolute left-1/2 top-12 hidden h-6 w-72 -translate-x-1/2 overflow-hidden [mask-image:linear-gradient(90deg,transparent,black_25%,black_75%,transparent)] lg:block">
            <div ref={tapeRef} className="drone-tape absolute inset-y-0 left-[calc(50%-720px)] w-[2160px] will-change-transform" />
            <span className="absolute left-1/2 top-0 h-full w-px bg-[#FFB000]" />
          </div>

          {/* Bottom telemetry. */}
          <div className="absolute inset-x-6 bottom-4 hidden items-end justify-between font-mono text-xs uppercase tracking-[0.18em] text-[#F5F1EA]/75 md:inset-x-10 md:flex">
            <div className="flex gap-6">
              <span>
                ALT <span ref={altRef} className="tabular-nums text-[#FFD985]">— m</span>
              </span>
              <span>
                SPD <span ref={spdRef} className="tabular-nums text-[#FFD985]">— m/s</span>
              </span>
              <span>
                HDG <span ref={hdgRef} className="tabular-nums text-[#FFD985]">—°</span>
              </span>
            </div>
            <span ref={gpsRef} className="tabular-nums">
              51.5072° N 0.1276° W
            </span>
          </div>
        </div>

        {/* Target locks + anchored cards (positioned per frame). */}
        <div className="pointer-events-none absolute inset-0" aria-hidden>
          <LockBox boxRef={guardBoxRef} label={copy.lockGuard} />
          <LockBox boxRef={siteBoxRef} label={copy.lockSite} size={96} />
          <LockBox boxRef={incidentBoxRef} label={copy.lockIncident} tone="alert" size={96} />
          <LockBox boxRef={hqBoxRef} label={copy.lockHq} />

          <div
            ref={guardCardRef}
            className="absolute start-0 top-0 hidden w-[232px] rounded-2xl border border-white/10 bg-[#0d0c0a]/70 p-3 opacity-0 shadow-2xl backdrop-blur-xl will-change-transform sm:block"
          >
            <p className="text-xs uppercase tracking-[0.16em] text-[#FFD985]/80">{copy.guardTitle}</p>
            <div className="mt-2.5 flex items-center gap-3">
              <div className="relative flex size-12 items-center justify-center overflow-hidden rounded-lg bg-black/70 ring-1 ring-[#FFB000]/40">
                <UserRound className="size-7 text-[#FFB000]" strokeWidth={1.25} />
                <span className="drone-scanline absolute inset-x-0 h-px bg-[#FFD985]" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">{copy.guardName}</p>
                <p className="truncate text-xs text-white/60">{copy.guardMeta}</p>
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-1.5 rounded-md border border-[#FFB000]/40 bg-[#FFB000]/10 px-2 py-1 font-mono text-xs text-[#FFD985]">
              <ShieldCheck className="size-3.5" /> {copy.guardBadge}
            </div>
          </div>

          <div
            ref={alertCardRef}
            className="absolute start-0 top-0 flex w-[280px] items-center gap-3 rounded-2xl border border-white/10 bg-[#0d0c0a]/70 p-3 opacity-0 shadow-2xl backdrop-blur-xl will-change-transform"
          >
            <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-b from-[#FFB000] to-[#FF7700] shadow-[0_0_24px_-4px_rgba(255,120,0,0.9)]">
              <TriangleAlert className="size-5 text-[#140A00]" />
            </div>
            <div className="min-w-0">
              <p className="font-display text-xs uppercase tracking-wider text-white">{copy.alertTitle}</p>
              <p className="text-xs text-white/65">{copy.alertText}</p>
            </div>
          </div>
        </div>

        {/* Chapters. */}
        <div className="absolute inset-0 mx-auto w-full max-w-[1400px] px-6 md:px-12 lg:px-16">
          {hero && (
            <div
              ref={(el) => {
                chapterRefs.current[0] = el;
              }}
              className="absolute inset-x-6 bottom-20 will-change-transform md:inset-x-12 lg:bottom-auto lg:end-auto lg:top-1/2 lg:max-w-[46rem]"
            >
              <div className="lg:-translate-y-1/2">
                <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#FFB000]/30 bg-[#FFB000]/[0.08] px-3 py-1 text-xs text-[#FFD985] backdrop-blur-md">
                  <ShieldCheck className="size-3.5" />
                  {copy.trust}
                </div>
                <h1 className="font-display text-[clamp(2.1rem,6.2vw,5.4rem)] uppercase leading-[0.98] tracking-[-0.01em] text-[#F5F1EA]">
                  {hero.title}
                  <span className="block bg-gradient-to-r from-[#FFD985] via-[#FFB000] to-[#FF7700] bg-clip-text text-transparent">
                    {hero.accent}
                  </span>
                </h1>
                <p className="mt-5 max-w-xl text-base leading-relaxed text-[#F5F1EA]/75 md:text-lg">{hero.text}</p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <NoirButton href={primaryCta.href}>{primaryCta.label}</NoirButton>
                  <NoirButton href={secondaryCta.href} variant="ghost">
                    {secondaryCta.label}
                  </NoirButton>
                </div>
                <dl className="mt-8 hidden flex-wrap gap-3 sm:flex">
                  {stats.map((s) => (
                    <div
                      key={s.label}
                      className="rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 backdrop-blur-md"
                    >
                      <dt className="sr-only">{s.label}</dt>
                      <dd className="flex items-baseline gap-2">
                        <span className="font-display text-sm text-[#FFB000]">{s.value}</span>
                        <span className="text-xs text-[#F5F1EA]/65">{s.label}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          )}

          {rest.map((ch, idx) => {
            const i = idx + 1;
            const isLast = i === CHAPTERS - 1;
            return (
              <div
                key={ch.kicker}
                ref={(el) => {
                  chapterRefs.current[i] = el;
                }}
                className="invisible absolute inset-x-6 bottom-20 opacity-0 will-change-transform md:inset-x-12 lg:bottom-auto lg:end-auto lg:top-1/2 lg:max-w-[40rem]"
              >
                <div className="lg:-translate-y-1/2">
                  <p className="mb-4 font-mono text-xs uppercase tracking-[0.28em] text-[#FFB000]">{ch.kicker}</p>
                  <h2 className="font-display text-[clamp(1.6rem,3.4vw,3rem)] uppercase leading-[1.02] text-[#F5F1EA]">
                    {ch.title}{' '}
                    <span className="bg-gradient-to-r from-[#FFD985] to-[#FF7700] bg-clip-text text-transparent">
                      {ch.accent}
                    </span>
                  </h2>
                  <p className="mt-5 max-w-md text-base leading-relaxed text-[#F5F1EA]/75 md:text-lg">{ch.text}</p>
                  {isLast && (
                    <div className="mt-7 flex flex-wrap gap-3">
                      <NoirButton href={finalCta.href}>{finalCta.label}</NoirButton>
                      <NoirButton href={finalSecondaryCta.href} variant="ghost">
                        {finalSecondaryCta.label}
                      </NoirButton>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Chapter index. */}
        <nav
          aria-label={copy.scroll}
          className="absolute end-6 top-1/2 hidden -translate-y-1/2 items-stretch gap-4 md:end-12 lg:flex"
        >
          <div className="relative w-px bg-white/10">
            <div ref={progressBarRef} className="absolute inset-0 origin-top scale-y-0 bg-[#FFB000]" />
          </div>
          <ol className="flex flex-col gap-4">
            {copy.nav.slice(0, CHAPTERS).map((label, i) => (
              <li key={label}>
                <button
                  ref={(el) => {
                    navRefs.current[i] = el;
                  }}
                  type="button"
                  onClick={() => jumpTo(i)}
                  data-active={i === 0}
                  className="group flex items-center gap-2 font-mono text-xs uppercase tracking-[0.2em] text-[#F5F1EA]/40 transition-colors hover:text-[#F5F1EA]/80 data-[active=true]:text-[#FFD985]"
                >
                  <span className="tabular-nums">{String(i).padStart(2, '0')}</span>
                  <span>{label}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        {/* Scroll cue. */}
        <div
          ref={cueRef}
          aria-hidden
          className="absolute bottom-8 left-1/2 hidden -translate-x-1/2 flex-col items-center gap-2 font-mono text-xs uppercase tracking-[0.24em] text-[#F5F1EA]/60 md:flex"
        >
          {copy.scroll}
          <span className="relative h-10 w-px overflow-hidden bg-white/15">
            <span className="drone-cue absolute inset-x-0 top-0 h-4 bg-[#FFB000]" />
          </span>
        </div>
      </div>
    </section>
  );
}
