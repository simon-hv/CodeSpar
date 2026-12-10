import { readFile } from 'node:fs/promises';

/** Max offer characters sent to the model. */
export const OFFER_MAX_CHARS = 15_000;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X'))
      return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? all;
  });
}

/** Rough HTML → text (block tags become newlines). */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/?(p|div|li|ul|ol|h[1-6]|section|article|header|footer|tr|table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface JobPostingLd {
  title?: string;
  description?: string;
  hiringOrganization?: { name?: string } | string;
  skills?: string | string[];
  experienceRequirements?: unknown;
}

function findJobPosting(node: unknown): JobPostingLd | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const found = findJobPosting(n);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const type = obj['@type'];
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting')))
    return obj as JobPostingLd;
  return findJobPosting(obj['@graph']);
}

/**
 * Job offer text from an HTML page. Prefers schema.org JobPosting JSON-LD (most job boards
 * embed it, even when the visible page is rendered client-side), else the page text.
 */
export function offerTextFromHtml(html: string): string {
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const posting = findJobPosting(JSON.parse(m[1] ?? ''));
      if (posting?.description) {
        const org =
          typeof posting.hiringOrganization === 'string'
            ? posting.hiringOrganization
            : posting.hiringOrganization?.name;
        const skills = Array.isArray(posting.skills) ? posting.skills.join(', ') : posting.skills;
        return [
          posting.title && `Job title: ${posting.title}`,
          org && `Company: ${org}`,
          skills && `Skills: ${skills}`,
          htmlToText(decodeEntities(posting.description)),
        ]
          .filter(Boolean)
          .join('\n');
      }
    } catch {
      // ignore malformed JSON-LD
    }
  }
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  return [title && `Page title: ${decodeEntities(title.trim())}`, htmlToText(body)]
    .filter(Boolean)
    .join('\n');
}

export async function fetchOffer(url: string, signal?: AbortSignal): Promise<string> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('offer URL must be http(s)');
  }
  const timeout = AbortSignal.timeout(30_000);
  const res = await fetch(parsed, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'follow',
    headers: {
      'user-agent': 'Mozilla/5.0 (X11; Linux aarch64) mock-coding problem generator',
      accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
    },
  });
  if (!res.ok) throw new Error(`offer URL returned HTTP ${res.status}`);
  const raw = (await res.text()).slice(0, 3_000_000);
  const type = res.headers.get('content-type') ?? '';
  return type.includes('html') || /^\s*</.test(raw) ? offerTextFromHtml(raw) : raw;
}

/** CLI/API input → offer text (truncated for the prompt). */
export async function loadOffer(
  input: { url?: string; text?: string; file?: string },
  signal?: AbortSignal,
): Promise<string> {
  let text: string;
  if (input.text) text = input.text;
  else if (input.file) {
    const raw = await readFile(input.file, 'utf8');
    text = /\.html?$/i.test(input.file) ? offerTextFromHtml(raw) : raw;
  } else if (input.url) text = await fetchOffer(input.url, signal);
  else throw new Error('no job offer given');
  text = text.trim();
  if (text.length < 200) {
    throw new Error(
      'could not extract enough text from the job offer (JS-only page?): paste the offer text instead',
    );
  }
  return text.slice(0, OFFER_MAX_CHARS);
}
