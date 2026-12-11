import { ALLOWED_HOSTS_ENV, allowedHosts } from '@codespar/shared';

/**
 * Cross-site WebSocket hijacking guard. Browsers do not apply CORS to WebSocket upgrades, so any
 * page the user visits could otherwise open `/ws/sessions/<id>/terminal`. Requests without an
 * Origin header (CLI tools, tests) are allowed; browser origins must be loopback or a host listed
 * in `CODESPAR_ALLOWED_HOSTS` (the same list the Vite dev server accepts). Exact hostname match.
 */
export function allowedOriginHosts(env = process.env[ALLOWED_HOSTS_ENV]): string[] {
  return allowedHosts(env);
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
