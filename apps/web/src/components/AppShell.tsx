import { useQuery } from '@tanstack/react-query';
import type { MouseEvent, ReactNode } from 'react';
import { useGenerateJobs } from '../generate/jobStore';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { ProviderStatusItem } from './ProviderStatus';

export type ShellSection = 'problems' | 'generate' | 'history' | 'settings';

/** SPA link: plain `<a href>` for middle-click/new tab, pushState on a normal click. */
export function Link({
  to,
  className,
  children,
  ...rest
}: {
  to: string;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
  'aria-current'?: 'page';
  title?: string;
}) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={onClick} className={className} {...rest}>
      {children}
    </a>
  );
}

/** Wordmark shared by the shell header and the session top bar. */
export function Brand() {
  return (
    <Link to="/" className="font-mono text-[13px] font-semibold text-white hover:no-underline">
      CodeSpar
    </Link>
  );
}

interface NavEntry {
  section: ShellSection;
  to: string;
  label: string;
  icon: ReactNode;
}

const NAV: NavEntry[] = [
  {
    section: 'problems',
    to: '/',
    label: 'Problems',
    icon: (
      <>
        <path d="M5 4h10l4 4v12H5z" />
        <path d="M14 4v5h5" />
      </>
    ),
  },
  {
    section: 'generate',
    to: '/generate',
    label: 'New problem',
    icon: <path d="M12 5v14M5 12h14" />,
  },
  {
    section: 'history',
    to: '/history',
    label: 'Sessions history',
    icon: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v4l3 2" />
      </>
    ),
  },
];

const SETTINGS_NAV: NavEntry = {
  section: 'settings',
  to: '/settings',
  label: 'Settings',
  icon: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
};

function NavItem({ item, active }: { item: NavEntry; active: boolean }) {
  return (
    <Link
      to={item.to}
      aria-label={item.label}
      title={item.label}
      {...(active ? { 'aria-current': 'page' as const } : {})}
      className={`group flex h-12 w-12 items-center justify-center border-l-2 ${active ? 'border-ide-accent' : 'border-transparent'}`}
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        strokeWidth="1.6"
        aria-hidden="true"
        className={active ? 'stroke-white' : 'stroke-[#858585] group-hover:stroke-ide-text'}
      >
        {item.icon}
      </svg>
    </Link>
  );
}

export interface AppShellProps {
  section: ShellSection;
  /** Breadcrumb after the wordmark (`CodeSpar / problems`). */
  crumb: string;
  /** Right side of the header. */
  actions?: ReactNode;
  /** Right side of the status bar. */
  status?: ReactNode;
  children: ReactNode;
}

/**
 * VS Code–style frame for the non-IDE pages: title bar, activity bar, content, blue status bar.
 * The content area scrolls; the frame does not.
 */
export function AppShell({ section, crumb, actions, status, children }: AppShellProps) {
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
  const running = sessions.data?.sessions.filter((s) => s.status === 'running') ?? [];
  const generating = useGenerateJobs().data?.jobs.find((j) => j.status === 'running');

  return (
    <div className="flex h-full flex-col bg-ide-bg text-ide-text">
      <header className="flex h-10 shrink-0 items-center gap-4 border-b border-ide-border bg-ide-bar pr-3 pl-4">
        <Brand />
        <span className="text-[#6e6e6e]">/</span>
        <span className="text-[#b5b5b5]">{crumb}</span>
        <div className="flex-1" />
        {actions}
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Sections"
          className="flex w-12 shrink-0 flex-col items-center border-r border-ide-border bg-ide-bar pt-1"
        >
          {NAV.map((item) => (
            <NavItem key={item.section} item={item} active={item.section === section} />
          ))}
          {/* VS Code puts the gear at the bottom of the activity bar. */}
          <div className="flex-1" />
          <NavItem item={SETTINGS_NAV} active={section === 'settings'} />
        </nav>
        <div className="min-w-0 flex-1 overflow-auto">{children}</div>
      </div>

      <footer className="flex h-[22px] shrink-0 items-center gap-4 bg-ide-accent px-2.5 text-xs text-white">
        <a
          href="https://github.com/simon-hv/CodeSpar"
          target="_blank"
          rel="noreferrer"
          className="text-white hover:underline"
          title="CodeSpar on GitHub"
        >
          CodeSpar
        </a>
        {running.length > 0 && running[0] && (
          <Link to={`/session/${running[0].id}`} className="text-white hover:underline">
            {running.length} session{running.length > 1 ? 's' : ''} running
          </Link>
        )}
        {generating && section !== 'generate' && (
          <Link
            to={`/generate?job=${generating.id}`}
            className="text-white hover:underline"
            title={generating.title}
          >
            Generating a problem…
          </Link>
        )}
        <span className="flex-1" />
        {status}
        <ProviderStatusItem />
      </footer>
    </div>
  );
}

/** `PROBLEMS  2` section header from the mock. */
export function SectionHeader({
  id,
  title,
  count,
  children,
  as: Tag = 'h2',
}: {
  id?: string;
  title: string;
  count?: number;
  children?: ReactNode;
  as?: 'h1' | 'h2';
}) {
  return (
    <div className="flex items-baseline gap-2.5 border-b border-ide-border pb-2">
      <Tag
        id={id}
        className="m-0 text-[11px] font-semibold tracking-[0.8px] text-[#bbbbbb] uppercase"
      >
        {title}
      </Tag>
      {count !== undefined && <span className="text-[11px] text-[#8b8b8b]">{count}</span>}
      {children && (
        <>
          <span className="flex-1" />
          {children}
        </>
      )}
    </div>
  );
}
