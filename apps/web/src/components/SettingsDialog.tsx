import type { SettingsView } from '@mock-coding/shared';
import { Dialog } from './Dialog';
import { SettingsForm } from './SettingsForm';
import { ui } from './buttonStyles';

interface SettingsDialogProps {
  settings: SettingsView | null;
  /** Error from loading the settings (e.g. the server is unreachable). */
  error: string | null;
  onSaved: (view: SettingsView) => void;
  onClose: () => void;
}

/** In-session shortcut to the same form as `/settings` (the session keeps running). */
export function SettingsDialog({ settings, error, onSaved, onClose }: SettingsDialogProps) {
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
      {settings ? (
        <SettingsForm view={settings} onSaved={onSaved} compact />
      ) : (
        <p role="alert" className="text-xs text-ide-error">
          {error ?? 'Loading settings…'}
        </p>
      )}
    </Dialog>
  );
}
