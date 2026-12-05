import { buildLlmsTxt } from '@/lib/seo/llms';

// Static file regenerated hourly (ISR) so plan prices follow the live /pricing data.
export const revalidate = 3600;

export async function GET() {
  return new Response(await buildLlmsTxt(), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
