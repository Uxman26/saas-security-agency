import Image from 'next/image';
import Link from 'next/link';
import { cn } from '@/lib/utils';

type Props = {
  className?: string;
  variant?: 'horizontal' | 'icon';
  linked?: boolean;
  size?: 'nav' | 'default';
};

const horizontalClass = {
  nav: 'h-10 w-auto sm:h-11 md:h-12 object-contain object-left',
  default: 'h-12 w-auto sm:h-[3.25rem] md:h-14 object-contain object-left',
} as const;

/** Rendered at most ~210px wide (h-14) / ~65px for the icon; without `sizes` next/image
 *  served the 3840px variant (~50 KB each, both themes) to every visitor. */
const LOGO_SIZES = '(min-width: 768px) 210px, 196px';

const LOGO = {
  horizontal: {
    light: '/ControlOps-Logos/controlOps-horizontal-logo-trim.png',
    dark: '/ControlOps-Logos/controlOps-horizontal-logo-dark-trim.png',
    width: 1501,
    height: 405,
  },
  icon: {
    light: '/ControlOps-Logos/controlOps-logo.png',
    dark: '/ControlOps-Logos/controlOps-logo-dark.png',
    width: 931,
    height: 851,
  },
} as const;

export function MarketingBrand({ className, variant = 'horizontal', linked = true, size = 'default' }: Props) {
  const asset = LOGO[variant];
  const sizeClass =
    variant === 'horizontal'
      ? horizontalClass[size]
      : size === 'nav'
        ? 'h-14 w-auto sm:h-16 object-contain'
        : 'h-14 w-auto sm:h-16 object-contain';

  const img = (
    <>
      <Image
        src={asset.light}
        alt="ControlOps workforce operations platform"
        width={asset.width}
        height={asset.height}
        className={cn(sizeClass, 'dark:hidden')}
        sizes={LOGO_SIZES}
        priority
      />
      <Image
        src={asset.dark}
        alt="ControlOps workforce operations platform"
        width={asset.width}
        height={asset.height}
        className={cn(sizeClass, 'hidden dark:block')}
        sizes={LOGO_SIZES}
        priority
      />
    </>
  );

  if (!linked) return <div className={cn('flex shrink-0 items-center', className)}>{img}</div>;

  return (
    <Link href="/" className={cn('flex shrink-0 items-center', className)}>
      {img}
    </Link>
  );
}
