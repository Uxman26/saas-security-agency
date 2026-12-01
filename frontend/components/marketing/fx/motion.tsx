'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';

const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*+<>/';
const reduce = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Strip the <hl>/<b> markup used in our copy. */
export const plain = (s: string) => s.replace(/<\/?(hl|b)>/g, '');

/* ------------------------------------------------------------ ScrambleText */

/**
 * Text that "decodes" from random glyphs when it scrolls into view (Halcyon-style).
 * Server-rendered with the real text, so SEO and no-JS readers get the final copy.
 */
export function ScrambleText({
  text,
  as = 'span',
  className,
  duration = 900,
}: {
  text: string;
  as?: 'span' | 'h1' | 'h2' | 'h3' | 'p';
  className?: string;
  duration?: number;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    // Write into React's own text node so later React updates still land.
    const node = el?.firstChild;
    if (!el || !node || node.nodeType !== Node.TEXT_NODE || reduce()) return;
    const set = (v: string) => {
      node.nodeValue = v;
    };
    let raf = 0;
    const run = () => {
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        let out = '';
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          const reveal = i / text.length < t * 1.15 - 0.1;
          out += reveal || ch === ' ' ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0];
        }
        set(out);
        if (t < 1) raf = requestAnimationFrame(step);
        else set(text);
      };
      raf = requestAnimationFrame(step);
    };
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          run();
          io.disconnect();
        }
      },
      { threshold: 0.4 }
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
      set(text);
    };
  }, [text, duration]);
  const Tag = as as 'span';
  return (
    <Tag ref={ref as React.RefObject<HTMLSpanElement>} className={className}>
      {text}
    </Tag>
  );
}

/* -------------------------------------------------------------- WordReveal */

/**
 * Manifesto paragraph whose words light up as it scrolls through the viewport.
 * Words wrapped in <hl> pick up the theme accent once lit.
 */
export function WordReveal({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const tokens: { w: string; hl: boolean }[] = [];
  text.split(/(<hl>.*?<\/hl>)/g).forEach((chunk) => {
    const hl = chunk.startsWith('<hl>');
    plain(chunk)
      .split(/\s+/)
      .filter(Boolean)
      .forEach((w) => tokens.push({ w, hl }));
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const words = Array.from(el.querySelectorAll<HTMLSpanElement>('[data-w]'));
    if (reduce()) {
      words.forEach((w) => w.setAttribute('data-on', 'true'));
      return;
    }
    let raf = 0;
    const paint = () => {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const p = Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (r.height + vh * 0.35)));
      const lit = Math.round(p * words.length);
      words.forEach((w, i) => w.setAttribute('data-on', String(i < lit)));
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(paint);
    };
    paint();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
  }, [text]);

  return (
    <p ref={ref} className={cn('fx-words', className)}>
      {tokens.map((t, i) => (
        <span key={i} data-w data-hl={t.hl || undefined}>
          {t.w}{' '}
        </span>
      ))}
    </p>
  );
}

/* ------------------------------------------------------------ ScrambleStat */

export function ScrambleStat({ value, label, className }: { value: string; label: string; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <ScrambleText text={value} as="p" duration={1200} className="fx-stat-value tabular-nums" />
      <p className="mt-2 text-sm text-muted-foreground">{label}</p>
    </div>
  );
}

/* ---------------------------------------------------------------- FxButton */

export function FxButton({
  href,
  children,
  variant = 'primary',
  className,
}: {
  href: string;
  children: React.ReactNode;
  variant?: 'primary' | 'ghost' | 'light';
  className?: string;
}) {
  return (
    <Link href={href} className={cn('fx-btn group', `fx-btn-${variant}`, className)}>
      {children}
      {variant !== 'ghost' && (
        <ArrowRight className="size-4 transition-transform duration-300 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" />
      )}
    </Link>
  );
}

/** Small mono label used above sections: "01 — The platform". */
export function FxKicker({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cn('mb-5 inline-flex items-center gap-3 font-mono text-xs uppercase tracking-[0.26em] text-primary', className)}>
      <span className="h-px w-8 bg-current opacity-60" aria-hidden />
      {children}
    </p>
  );
}
