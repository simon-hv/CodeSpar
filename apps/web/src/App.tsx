import { parseRoute, usePathname } from './lib/router';
import { GeneratePage } from './generate/GeneratePage';
import { HomePage } from './pages/HomePage';
import { SessionPage } from './pages/SessionPage';

export function App() {
  const route = parseRoute(usePathname());
  if (route.name === 'generate') return <GeneratePage />;
  return route.name === 'session' ? <SessionPage sessionId={route.id} /> : <HomePage />;
}
