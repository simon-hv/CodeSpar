export const dialogButton = {
  primary:
    'whitespace-nowrap rounded-sm bg-ide-accent px-3 py-1 text-xs font-medium text-white hover:brightness-110',
  danger:
    'whitespace-nowrap rounded-sm bg-red-700 px-3 py-1 text-xs font-medium text-white hover:bg-red-600',
  neutral:
    'whitespace-nowrap rounded-sm border border-ide-control bg-ide-border px-3 py-1 text-xs font-medium text-white hover:bg-ide-hover',
};

/** Controls of the VS Code–style pages (CodeSpar design). */
export const ui = {
  primary:
    'inline-flex h-7 items-center whitespace-nowrap justify-center rounded-sm bg-ide-accent px-3 font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50',
  secondary:
    'inline-flex h-7 items-center whitespace-nowrap justify-center rounded-sm border border-ide-control bg-ide-border px-3 text-white hover:bg-ide-hover disabled:cursor-not-allowed disabled:opacity-50',
  field:
    'h-7 rounded-sm border border-ide-input-border bg-ide-input px-2 text-white placeholder:text-[#6e6e6e] focus:outline-1 focus:-outline-offset-1 focus:outline-ide-accent focus:outline-solid',
  link: 'text-ide-link hover:underline',
  mono: 'font-mono text-xs',
};
