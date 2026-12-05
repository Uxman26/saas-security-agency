import type { PlanTier } from '@/lib/types';

/**
 * Live plan list for server-rendered structured data and llms.txt.
 *
 * Prices are edited by a super admin, so they are never hard-coded for SEO: this reads the
 * same public endpoint the /pricing page uses and caches it for an hour. If the API is
 * unreachable (e.g. during `next build`) it returns [] and callers simply omit prices.
 */
const API_BASE = (process.env.SEO_API_URL || process.env.NEXT_PUBLIC_API_URL || '').replace(/\/$/, '');

export type PublicPlan = Pick<PlanTier, 'tier' | 'name' | 'price_gbp' | 'max_guards' | 'max_sites' | 'max_users' | 'trial_days'>;

export async function getPublicPlans(): Promise<PublicPlan[]> {
  if (!API_BASE) return [];
  try {
    const res = await fetch(`${API_BASE}/subscriptions/packages`, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(2500),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as PlanTier[];
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r) => r && typeof r.tier === 'string' && typeof r.price_gbp === 'number' && r.price_gbp > 0)
      .map((r) => ({
        tier: r.tier,
        name: r.name,
        price_gbp: r.price_gbp,
        max_guards: r.max_guards,
        max_sites: r.max_sites,
        max_users: r.max_users,
        trial_days: r.trial_days,
      }));
  } catch {
    return [];
  }
}

const TIER_NAMES: Record<string, string> = {
  basic: 'Basic',
  standard: 'Standard',
  premium: 'Premium',
  enterprise: 'Enterprise',
};

export function planName(p: PublicPlan) {
  return p.name || TIER_NAMES[p.tier] || p.tier.charAt(0).toUpperCase() + p.tier.slice(1);
}
