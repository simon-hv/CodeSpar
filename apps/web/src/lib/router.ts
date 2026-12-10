import { useSyncExternalStore } from 'react';

/**
 * Minimal pushState router: `/` (problem picker), `/generate`, `/history`, `/settings`,
 * `/report/:id`, `/session/:id`.
 */
export type Route =
  | { name: 'home' }
  | { name: 'generate' }
  | { name: 'history' }
  | { name: 'settings' }
  | { name: 'report'; id: string }
  | { name: 'session'; id: string };

export function parseRoute(pathname: string): Route {
  if (pathname.startsWith('/generate')) return { name: 'generate' };
  if (pathname === '/history' || pathname.startsWith('/history/')) return { name: 'history' };
  if (pathname === '/settings' || pathname === '/settings/') return { name: 'settings' };
  const report = /^\/report\/([a-f0-9]{16})\/?$/.exec(pathname);
  if (report?.[1]) return { name: 'report', id: report[1] };
  const m = /^\/session\/([a-f0-9]{16})\/?$/.exec(pathname);
  return m?.[1] ? { name: 'session', id: m[1] } : { name: 'home' };
}

const listeners = new Set<() => void>();

export function navigate(path: string) {
  if (path === window.location.pathname) return;
  window.history.pushState(null, '', path);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

export function usePathname(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}
