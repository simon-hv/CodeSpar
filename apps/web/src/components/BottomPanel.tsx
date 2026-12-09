import type { RunCommandName } from '@mock-coding/shared';
import type { ReactNode } from 'react';
import { BOTTOM_TABS, type BottomTab } from './bottomTabs';

export interface RunState {
  /** Command currently streaming, if any. */
  running: RunCommandName | null;
  /** Short status of the last finished run (e.g. "test: exit 1 · 4.2 s"). */
  lastResult?: { text: string; ok: boolean };
}

export interface BottomPanelProps {
  tab: BottomTab;
  onTabChange: (tab: BottomTab) => void;
  /** Every panel stays mounted (terminal scrollback, output); only the active one is shown. */
  panels: Record<BottomTab, ReactNode>;
  run: RunState;
  /** `run` is optional in the manifest; Test always exists. */
  canRun: boolean;
  onRun: (command: RunCommandName) => void;
  onStop: () => void;
  disabled?: boolean;
}

export function BottomPanel(props: BottomPanelProps) {
  const { tab, run } = props;
  const runButton = (command: RunCommandName, label: string, primary: boolean) => {
    const isRunning = run.running === command;
    return (
      <button
        type="button"
        disabled={props.disabled || (command === 'run' && !props.canRun)}
        title={command === 'run' && !props.canRun ? 'This problem has no run command' : undefined}
        onClick={() => (isRunning ? props.onStop() : props.onRun(command))}
        className={`rounded px-2 py-0.5 text-xs text-white disabled:cursor-not-allowed disabled:opacity-40 ${
          isRunning ? 'bg-red-700 hover:bg-red-600' : primary ? 'bg-ide-accent' : 'bg-ide-border'
        }`}
      >
        {isRunning ? `■ Stop ${command}` : label}
      </button>
    );
  };

  return (
    <section className="flex h-full flex-col bg-ide-bg" aria-label="Bottom panel">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-ide-border bg-ide-panel px-2">
        <div role="tablist" className="flex gap-1">
          {BOTTOM_TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`bottom-tab-${t}`}
              aria-selected={tab === t}
              aria-controls={`bottom-panel-${t}`}
              onClick={() => props.onTabChange(t)}
              className={`px-2 py-1 text-[11px] font-semibold tracking-wider uppercase ${
                tab === t
                  ? 'border-b border-white text-white'
                  : 'text-ide-muted hover:text-ide-text'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        {run.lastResult && !run.running && (
          <span
            className={`mr-2 text-xs ${run.lastResult.ok ? 'text-green-400' : 'text-red-400'}`}
            data-testid="run-result"
          >
            {run.lastResult.text}
          </span>
        )}
        {runButton('run', '▶ Run', true)}
        {runButton('test', 'Test', false)}
      </div>
      {BOTTOM_TABS.map((t) => (
        <div
          key={t}
          role="tabpanel"
          id={`bottom-panel-${t}`}
          aria-labelledby={`bottom-tab-${t}`}
          hidden={tab !== t}
          className="min-h-0 flex-1 overflow-auto"
        >
          {props.panels[t]}
        </div>
      ))}
    </section>
  );
}
