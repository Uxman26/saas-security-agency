/**
 * Opens a shift on its rota with the right editor already up: 'attendance' for the
 * Mark attendance box, 'rate' for the shift itself. The rota calendar reads these params.
 */
export function rotaFixHref(
  sh: { rota_plan_id?: number | null; guard_id: number; date: string; shift_start?: string | null },
  fix: 'rate' | 'attendance'
): string {
  if (!sh.rota_plan_id) return '/rota';
  const q = new URLSearchParams({
    id: String(sh.rota_plan_id),
    emp: String(sh.guard_id),
    date: sh.date,
    start: sh.shift_start ?? '',
    fix,
  });
  return `/rota/calendar?${q}`;
}
