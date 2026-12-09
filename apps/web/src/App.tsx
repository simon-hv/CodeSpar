import { parseRoute, usePathname } from './lib/router';
import { GeneratePage } from './generate/GeneratePage';
import { HistoryPage } from './pages/HistoryPage';
import { HomePage } from './pages/HomePage';
import { ReportPage } from './pages/ReportPage';
import { SessionPage } from './pages/SessionPage';

export function App() {
  const route = parseRoute(usePathname());
  if (route.name === 'generate') return <GeneratePage />;
  if (route.name === 'history') return <HistoryPage />;
  if (route.name === 'report') return <ReportPage sessionId={route.id} />;
  return route.name === 'session' ? <SessionPage sessionId={route.id} /> : <HomePage />;
}
