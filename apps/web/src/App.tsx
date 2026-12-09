import { parseRoute, usePathname } from './lib/router';
import { HomePage } from './pages/HomePage';
import { SessionPage } from './pages/SessionPage';

export function App() {
  const route = parseRoute(usePathname());
  return route.name === 'session' ? <SessionPage sessionId={route.id} /> : <HomePage />;
}
