import { Michroma } from 'next/font/google';

/** Wide geometric display face for the landing page headlines. */
export const displayFont = Michroma({
  weight: '400',
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-display',
});
