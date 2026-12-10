import type { ReactNode } from 'react';

export type SideView = 'explorer' | 'search';

const VIEWS: { view: SideView; label: string; icon: ReactNode }[] = [
  {
    view: 'explorer',
    label: 'Explorer',
    icon: (
      <>
        <path d="M5 4h10l4 4v12H5z" />
        <path d="M14 4v5h5" />
      </>
    ),
  },
  {
    view: 'search',
    label: 'Search (Ctrl+Shift+F)',
    icon: (
      <>
        <circle cx="10.5" cy="10.5" r="5.5" />
        <path d="M15 15l5 5" />
      </>
    ),
  },
];

/** VS Code style activity bar of the session IDE: switches the side bar view. */
export function SessionActivityBar({
  view,
  onSelect,
}: {
  view: SideView;
  onSelect: (view: SideView) => void;
}) {
  return (
    <nav
      aria-label="Side bar views"
      className="flex w-12 shrink-0 flex-col items-center border-r border-ide-border bg-ide-bar pt-1"
    >
      {VIEWS.map((item) => {
        const active = item.view === view;
        return (
          <button
            key={item.view}
            type="button"
            aria-label={item.label}
            title={item.label}
            aria-pressed={active}
            onClick={() => onSelect(item.view)}
            className={`group flex h-12 w-12 items-center justify-center border-l-2 ${
              active ? 'border-ide-accent' : 'border-transparent'
            }`}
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
          </button>
        );
      })}
    </nav>
  );
}
