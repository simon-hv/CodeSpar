import { useEffect, useRef, type ReactNode } from 'react';

export interface DialogProps {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  onCancel?: () => void;
}

/** Modal built on <dialog> (focus trap + Escape handled by the browser). */
export function Dialog({ title, children, actions, onCancel }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onCancel?.();
      }}
      className="m-auto w-[28rem] rounded-md border border-ide-border bg-ide-panel p-0 text-ide-text shadow-2xl backdrop:bg-black/60"
    >
      <div className="p-5">
        <h2 id="dialog-title" className="mb-2 text-base font-semibold text-white">
          {title}
        </h2>
        <div className="text-sm text-ide-text">{children}</div>
      </div>
      <div className="flex justify-end gap-2 border-t border-ide-border bg-ide-bar px-5 py-3">
        {actions}
      </div>
    </dialog>
  );
}
