import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { SETTINGS_KEY } from '../lib/providers';
import { Dialog } from './Dialog';
import { SettingsForm } from './SettingsForm';
import { ui } from './buttonStyles';
import { StableLabel } from './StableLabel';

interface SettingsDialogProps {
  onClose: () => void;
}

/**
 * In-session shortcut to the same form as `/settings` (the session keeps running). The dialog
 * loads the settings itself (same query as the page), so every opener — top bar, agent panel —
 * gets a fetch, and a failed load shows the error with a Retry instead of a stuck loader.
 */
export function SettingsDialog({ onClose }: SettingsDialogProps) {
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api.settings() });

  return (
    <Dialog
      title="Settings — model provider"
      onCancel={onClose}
      width="w-[40rem]"
      actions={
        <>
          <a
            href="/settings"
            target="_blank"
            rel="noreferrer"
            className="mr-auto self-center text-xs text-ide-link hover:underline"
          >
            Open the Settings page ↗
          </a>
          <button type="button" className={ui.secondary} onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {settings.data ? (
        // The form keeps its own copy of the view after the first load (saves update it).
        <SettingsForm view={settings.data} compact />
      ) : settings.isError ? (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-xs text-ide-error">
            Could not load the settings: {settings.error.message}
          </p>
          <button
            type="button"
            className={ui.secondary}
            disabled={settings.isFetching}
            onClick={() => void settings.refetch()}
          >
            <StableLabel
              label={settings.isFetching ? 'Retrying…' : 'Retry'}
              labels={['Retry', 'Retrying…']}
            />
          </button>
        </div>
      ) : (
        <p role="status" className="text-xs text-ide-muted">
          Loading settings…
        </p>
      )}
    </Dialog>
  );
}
