import { useQuery } from '@tanstack/react-query';
import { AppShell, SectionHeader } from '../components/AppShell';
import { ProviderStatusPanel } from '../components/ProviderStatus';
import { SettingsForm } from '../components/SettingsForm';
import { api } from '../lib/api';
import { SETTINGS_KEY } from '../lib/providers';

/** `/settings`: provider, model and keys for the agent, coach, debrief and generator. */
export function SettingsPage() {
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api.settings() });

  return (
    <AppShell section="settings" crumb="settings">
      <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-8 py-6">
        <SectionHeader as="h1" title="Model provider" />
        <div className="max-w-[420px]">
          <ProviderStatusPanel label="Active (saved) configuration" showChangeLink={false} />
        </div>
        {settings.isPending ? (
          <p className="text-ide-muted">Loading settings…</p>
        ) : settings.isError ? (
          <p role="alert" className="text-ide-error">
            Could not load the settings: {settings.error.message}
          </p>
        ) : (
          // The form keeps its own copy of the view after the first load (saves update it).
          <SettingsForm view={settings.data} />
        )}
      </div>
    </AppShell>
  );
}
