/**
 * Cross-site WebSocket hijacking guard. Browsers do not apply CORS to WebSocket upgrades, so any
 * page Simon visits could otherwise open `/ws/sessions/<id>/terminal`. Requests without an Origin
 * header (CLI tools, tests) are allowed; browser origins must be loopback or an allowed host.
 */
export const DEFAULT_ALLOWED_ORIGIN_HOSTS = [
  'localhost',
  '127.0.0.1',
  '[::1]',
  'mock-coding.lab.simon-hv.dev',
];

export function allowedOriginHosts(env = process.env.ALLOWED_ORIGIN_HOSTS): string[] {
  const extra = (env ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return [...DEFAULT_ALLOWED_ORIGIN_HOSTS, ...extra];
}

export function isAllowedOrigin(origin: string | undefined, hosts = allowedOriginHosts()): boolean {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return hosts.includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
