import { readFile } from 'node:fs/promises';
import { BlockedError, fetchPage, type FetchPageOptions } from '../net/fetcher.js';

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
  // Some boards (Hellowork) entity-encode the `+` in the type attribute.
  const ldScripts =
    /<script[^>]+application\/ld(?:\+|&#x2B;|&#43;)json[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(ldScripts)) {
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
  // Indeed: no JSON-LD; the description is an HTML string in the page's initial-data JSON.
  const embedded = /"sanitizedJobDescription"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(html)?.[1];
  if (embedded) {
    try {
      const description = htmlToText(JSON.parse(embedded) as string);
      if (description.length >= 200) {
        return [title && `Job title: ${decodeEntities(title.trim())}`, description]
          .filter(Boolean)
          .join('\n');
      }
    } catch {
      // fall through to the page text
    }
  }
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  return [title && `Page title: ${decodeEntities(title.trim())}`, htmlToText(body)]
    .filter(Boolean)
    .join('\n');
}

/** Shown when bot protection refused every transport. */
export const BLOCKED_OFFER_MESSAGE = 'blocked automated access — paste the offer text instead';

/**
 * Board-specific URL rewrites to a fetchable equivalent. LinkedIn `/jobs/view/<slug>-<id>`
 * (and `?currentJobId=<id>`) answer 404/429 to logged-out clients; the public "guest" job
 * fragment serves the same offer.
 */
export function offerFetchUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  if (/(^|\.)linkedin\.com$/i.test(url.hostname)) {
    const id =
      /\/jobs\/view\/(?:[^/]*?-)?(\d{6,})\/?$/.exec(url.pathname)?.[1] ??
      (/^\/jobs\b/.test(url.pathname) ? url.searchParams.get('currentJobId') : null);
    if (id && /^\d+$/.test(id)) {
      return `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`;
    }
  }
  return raw;
}

export async function fetchOffer(
  url: string,
  signal?: AbortSignal,
  fetchOptions: Omit<FetchPageOptions, 'signal'> = {},
): Promise<string> {
  let page;
  try {
    page = await fetchPage(offerFetchUrl(url), {
      ...fetchOptions,
      signal,
      headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
    });
  } catch (err) {
    if (err instanceof BlockedError) {
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        // keep the raw input
      }
      throw new Error(`${host} ${BLOCKED_OFFER_MESSAGE}`, { cause: err });
    }
    throw err;
  }
  const raw = page.body;
  return page.contentType.includes('html') || /^\s*</.test(raw) ? offerTextFromHtml(raw) : raw;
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
