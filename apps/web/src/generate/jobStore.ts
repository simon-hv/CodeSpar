import { GenerateJobList, type GenerateJobInputs } from '@mock-coding/shared';
import { useQuery } from '@tanstack/react-query';

/**
 * The generation job the Generate page follows, kept in localStorage so a reload (or coming
 * back to `/generate` later) reattaches to it. `seen` = its final result was shown, after
 * which a plain `/generate` visit opens a fresh form again.
 */
const KEY = 'codespar:generate-job';
const JOB_ID = /^[a-f0-9]{16}$/;

export interface StoredJob {
  id: string;
  seen: boolean;
}

export function readStoredJob(): StoredJob | null {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<StoredJob>) : null;
    return parsed && typeof parsed.id === 'string' && JOB_ID.test(parsed.id)
      ? { id: parsed.id, seen: parsed.seen === true }
      : null;
  } catch {
    return null;
  }
}

export function storeJob(job: StoredJob) {
  try {
    localStorage.setItem(KEY, JSON.stringify(job));
  } catch {
    // storage unavailable: reattaching relies on the URL / job list only
  }
}

/** Forgets the stored job (only if it is still `id`, when given). */
export function forgetStoredJob(id?: string) {
  try {
    if (!id || readStoredJob()?.id === id) localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

export async function fetchGenerateJobs() {
  const res = await fetch('/api/generate/jobs');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return GenerateJobList.parse(await res.json());
}

/** Running + recently finished jobs; polls while one is running (status bar indicator). */
export function useGenerateJobs() {
  return useQuery({
    queryKey: ['generate-jobs'],
    queryFn: fetchGenerateJobs,
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => j.status === 'running') ? 15_000 : 60_000,
  });
}

const LANGUAGE: Record<string, string> = { typescript: 'TypeScript', python: 'Python' };

/** `https://jobs.example.com/… · TypeScript · medium · 45 min` */
export function describeInputs(inputs: GenerateJobInputs): string {
  return [
    inputs.source === 'url'
      ? (inputs.offerUrl ?? 'offer URL')
      : `pasted offer (${(inputs.offerChars ?? 0).toLocaleString('en')} chars)`,
    inputs.language ? LANGUAGE[inputs.language] : 'language from the offer',
    inputs.difficulty ?? 'difficulty from seniority',
    inputs.durationMinutes ? `${inputs.durationMinutes} min` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}
