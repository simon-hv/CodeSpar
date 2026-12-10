import { providerLabel, useProviderStatus } from '../lib/providers';
import { Link } from './AppShell';

/** Status-bar item: `● claude-subscription · sonnet`, links to Settings. */
export function ProviderStatusItem() {
  const status = useProviderStatus();
  if (status.isPending) return <span className="opacity-80">model…</span>;
  if (status.isError) {
    return (
      <Link to="/settings" className="text-white hover:underline" title="Could not load settings">
        ⚠ model: unknown
      </Link>
    );
  }
  const s = status.data;
  return (
    <Link
      to="/settings"
      className="flex items-center gap-1.5 text-white hover:underline"
      title={
        s.ready ? `Model used by the agent, coach and generator. Change it in Settings.` : s.reason
      }
      aria-label={`Model: ${providerLabel(s)}${s.ready ? '' : ' (not ready)'}`}
    >
      <span aria-hidden="true">{s.ready ? '●' : '⚠'}</span>
      <span className="font-mono">{providerLabel(s)}</span>
      {!s.ready && <span>(not ready)</span>}
    </Link>
  );
}

/**
 * Generate page block: which provider/model will run the generation, and why it can't when it
 * can't. `ready === false` disables the Generate button (see GeneratePage).
 */
export function ProviderStatusPanel() {
  const status = useProviderStatus();
  return (
    <div className="flex flex-col gap-1" aria-live="polite">
      <span className="text-white">Model</span>
      {status.isPending ? (
        <span className="text-ide-muted">Checking the provider…</span>
      ) : status.isError ? (
        <p role="alert" className="text-ide-error">
          Could not check the provider: {status.error.message}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`inline-block size-2 rounded-full ${status.data.ready ? 'bg-ide-ok' : 'bg-ide-warn'}`}
            />
            <span className="truncate font-mono text-xs text-white" data-testid="provider-label">
              {providerLabel(status.data)}
            </span>
            <span className="flex-1" />
            <Link to="/settings" className="text-ide-link hover:underline">
              Change
            </Link>
          </div>
          {!status.data.ready && (
            <p role="alert" className="leading-normal text-ide-warn">
              {status.data.reason ?? 'The provider is not ready.'}{' '}
              <Link to="/settings" className="text-ide-link hover:underline">
                Open Settings
              </Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}
