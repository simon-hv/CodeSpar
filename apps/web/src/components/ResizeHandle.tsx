import { Separator } from 'react-resizable-panels';

/** Thin draggable divider; `orientation` is the orientation of the parent group. */
export function ResizeHandle({ orientation }: { orientation: 'horizontal' | 'vertical' }) {
  const size = orientation === 'horizontal' ? 'w-1' : 'h-1';
  return (
    <Separator
      className={`${size} bg-ide-border transition-colors hover:bg-ide-accent data-[separator=active]:bg-ide-accent`}
    />
  );
}
