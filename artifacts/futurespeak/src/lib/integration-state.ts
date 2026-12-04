/** Readiness is distinct from evidence of a completed provider operation. */
export const INTEGRATION_OK = ['verified', 'ready', 'configured', 'active', 'ok', 'enabled', 'connected'];
export function integrationLabel(status: string): string {
  const s = status.toLowerCase();
  if (s === 'configured_unverified') return 'configured, not tested';
  return s.replace(/_/g, ' ');
}
export function integration(list: { name: string; status: string; detail: string }[] | undefined, name: string) {
  const i = list?.find(x => x.name.toLowerCase().includes(name.toLowerCase()));
  const st = (i?.status ?? '').toLowerCase();
  return { found: !!i, ok: !!i && INTEGRATION_OK.includes(st), usable: !!i && (INTEGRATION_OK.includes(st) || st === 'configured_unverified'), detail: i?.detail ?? '', status: i?.status ?? 'unknown' };
}
