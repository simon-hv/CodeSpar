import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Settings } from '@mock-coding/shared';
import { REPO_ROOT } from './problems/loader.js';

/** `data/settings.json` (gitignored, mode 600). SERVER-SIDE ONLY: may contain the API key. */
export function settingsPath(root = REPO_ROOT): string {
  return path.join(root, 'data', 'settings.json');
}

/** Missing file → defaults (Claude subscription, provider-default model). */
export async function loadSettings(file = settingsPath()): Promise<Settings> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return Settings.parse({});
    throw err;
  }
  const parsed = Settings.safeParse(JSON.parse(raw));
  // Never echo the file content in the error: it may contain the key.
  if (!parsed.success) {
    throw new Error(
      `invalid ${path.basename(file)}: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    );
  }
  return parsed.data;
}

export async function saveSettings(settings: Settings, file = settingsPath()): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(Settings.parse(settings), null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}
