import type { CompanyProfile } from '@mock-coding/shared';
import { fetchPage, type FetchedPage, type FetchPageOptions } from '../net/fetcher.js';
import type { CompanyResearch, OfferAnalysis } from './design.js';
import { htmlToText } from './offer.js';

/**
 * Company research (SPEC §8, step "research"): before the exercise is designed, read a few
 * public pages about the company so the mini-domain mirrors its real business.
 *
 * Sources, in order: a keyless web search (DuckDuckGo lite: result titles + snippets, and the
 * official site when the offer gives none), the company homepage (from the analysis, a URL in
 * the offer, or the offer URL when it is on the company's own domain), then the most relevant
 * same-site pages linked from it (about / product / engineering / careers…).
 *
 * Bounded: max `maxPages` fetches (searches included), a per-fetch timeout and size cap, a
 * total deadline and a text cap. Every fetch goes through `fetchPage` (SSRF guard, redirects
 * re-validated). Any failure just yields fewer pages: research is never fatal.
 */

export type PageFetcher = (url: string, opts: FetchPageOptions) => Promise<FetchedPage>;

export interface ResearchOptions {
  fetch?: PageFetcher;
  /** Keyless web search (DuckDuckGo lite). Default true. */
  search?: boolean;
  signal?: AbortSignal;
  maxPages?: number;
  /** Per fetch (each transport). */
  timeoutMs?: number;
  /** Whole research step. */
  deadlineMs?: number;
  maxBytes?: number;
  perPageChars?: number;
  totalChars?: number;
}

export const RESEARCH_DEFAULTS = {
  maxPages: 7,
  timeoutMs: 8_000,
  deadlineMs: 60_000,
  maxBytes: 2 * 1024 * 1024,
  perPageChars: 5_000,
  totalChars: 20_000,
} as const;

export interface ResearchPage {
  kind: 'search' | 'site';
  url: string;
  title: string;
  text: string;
}

export interface ResearchSources {
  pages: ResearchPage[];
  /** Homepage that was read. */
  website?: string;
  /** Fetch failures (server log only). */
  errors: string[];
}

/**
 * Registrable domains that are never the company's own site (job boards, ATS, socials,
 * aggregators). Matched against `baseDomain()`, so `careers.acme.com` stays a candidate.
 */
const NOT_COMPANY_SITE =
  /^(linkedin|indeed|glassdoor|welcometothejungle|hellowork|lever|greenhouse|workable|ashbyhq|smartrecruiters|teamtailor|recruitee|jobteaser|apec|monster|stepstone|otta|wellfound|angel|ycombinator|myworkdayjobs|workday|bamboohr|personio|join|jobs|careerbuilder|ziprecruiter|google|youtube|facebook|instagram|twitter|x|tiktok|medium|substack|github|wikipedia|crunchbase|duckduckgo|bing|pole-emploi|francetravail|malt|freework|free-work|cadremploi|meteojob|jooble|builtin|dealroom|pitchbook|trustpilot)\.[a-z.]+$/i;

/** Two-label public suffixes we care about (co.uk, com.au…). */
const SECOND_LEVEL = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/i;

/** `www.eng.acme.co.uk` → `acme.co.uk` (naive registrable domain). */
export function baseDomain(hostname: string): string {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const n = SECOND_LEVEL.test(labels.slice(-2).join('.')) ? 3 : 2;
  return labels.slice(-n).join('.');
}

function sameSite(url: URL, base: string): boolean {
  const h = url.hostname.toLowerCase();
  return h === base || h.endsWith(`.${base}`);
}

function parseHttp(raw: string, baseUrl?: string): URL | null {
  try {
    const u = new URL(raw, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

export function isCompanySiteCandidate(url: URL): boolean {
  return !NOT_COMPANY_SITE.test(baseDomain(url.hostname));
}

/**
 * Whether a URL's domain looks like the company's name: `acme-pay.com`, `acmepay.io`,
 * `acme.com` for "Acme Pay" (but not `paypal.com`: short words must match the whole label).
 */
export function hostMatchesCompany(url: URL, company: string): boolean {
  const words = company
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !['inc', 'sas', 'sa', 'ltd', 'gmbh', 'the', 'group'].includes(w));
  const joined = words.join('');
  const label = baseDomain(url.hostname).split('.')[0]!.replace(/-/g, '');
  if (joined.length < 2 || label.length < 2) return false;
  if (label.includes(joined) || label === words[0]) return true;
  if (joined.startsWith(label) && label.length >= 4) return true;
  return (words[0]?.length ?? 0) >= 4 && label.startsWith(words[0]!);
}

/** Homepage candidates from the analysis, the offer text and the offer URL (deduped). */
export function homepageCandidates(
  analysis: Pick<OfferAnalysis, 'company' | 'website'>,
  offerText: string,
  offerUrl?: string,
): URL[] {
  const out: URL[] = [];
  const add = (u: URL | null) => {
    if (!u || !isCompanySiteCandidate(u)) return;
    const home = new URL(u.origin);
    // careers.acme.com / jobs.acme.com → www.acme.com is the product site.
    if (/^(careers?|jobs|recrutement|join|apply)\./i.test(home.hostname)) {
      home.hostname = `www.${baseDomain(home.hostname)}`;
    }
    if (!out.some((o) => baseDomain(o.hostname) === baseDomain(home.hostname))) out.push(home);
  };
  if (analysis.website)
    add(
      parseHttp(
        /^https?:/i.test(analysis.website) ? analysis.website : `https://${analysis.website}`,
      ),
    );
  const inText = [...offerText.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)]
    .map((m) => parseHttp(m[0].replace(/[.,;:!?]+$/, '')))
    .filter((u): u is URL => u !== null);
  // Prefer URLs whose host looks like the company's name.
  inText.sort(
    (a, b) =>
      Number(hostMatchesCompany(b, analysis.company)) -
      Number(hostMatchesCompany(a, analysis.company)),
  );
  for (const u of inText) add(u);
  if (offerUrl) {
    const u = parseHttp(offerUrl);
    if (u && hostMatchesCompany(u, analysis.company)) add(u);
  }
  return out;
}

export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
}

/** Parses DuckDuckGo lite results (`a.result-link` + `td.result-snippet`). */
export function parseSearchResults(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const re =
    /<a\b[^>]*href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*class=['"]result-link['"]|$)/gi;
  for (const m of html.matchAll(re)) {
    const url = parseHttp(htmlToText(m[1] ?? ''));
    if (!url || /(^|\.)duckduckgo\.com$/i.test(url.hostname)) continue;
    const snippet =
      /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i.exec(m[3] ?? '')?.[1] ?? '';
    results.push({
      url: url.href,
      title: htmlToText(m[2] ?? '').slice(0, 200),
      snippet: htmlToText(snippet).slice(0, 400),
    });
  }
  return results;
}

const LINK_KEYWORDS: [RegExp, number][] = [
  [/engineering|tech(nology)?-?blog|\/tech\b|developers?|\/dev\b|stack/i, 6],
  [/about|company|who-we-are|qui-sommes|a-propos|mission|story|histoire/i, 5],
  [/product|platform|solutions?|features?|how-it-works|fonctionnalit|offre/i, 4],
  [/customers?|clients?|case-stud|pricing|tarifs/i, 2],
  [/careers?|jobs|join|recrut|team|equipe/i, 2],
  [/blog/i, 1],
];
const SKIP_LINK =
  /\.(pdf|png|jpe?g|gif|svg|webp|zip|mp4|css|js|xml|json)(\?|$)|login|signin|sign-in|signup|sign-up|register|account|cart|checkout|legal|privacy|cookie|terms|cgu|cgv|mentions|status\.|support\.|help\.|app\./i;

/** Same-site links from a page, best first (about / product / engineering / careers…). */
export function rankLinks(html: string, pageUrl: string, base: string): string[] {
  const scored = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = parseHttp(htmlToText(m[1] ?? ''), pageUrl);
    if (!url || !sameSite(url, base)) continue;
    url.search = '';
    const key = url.href.replace(/\/$/, '');
    if (key === pageUrl.replace(/\/$/, '') || SKIP_LINK.test(url.href)) continue;
    const label = `${url.hostname}${url.pathname} ${htmlToText(m[2] ?? '')}`;
    let score = 0;
    for (const [re, s] of LINK_KEYWORDS) if (re.test(label)) score = Math.max(score, s);
    if (score === 0) continue;
    // Prefer short, top-level paths (sections over individual articles).
    score -= Math.max(0, url.pathname.split('/').filter(Boolean).length - 2);
    if (score > (scored.get(key) ?? -Infinity)) scored.set(key, score);
  }
  return [...scored].sort((a, b) => b[1] - a[1]).map(([u]) => u);
}

function pageTitle(html: string): string {
  return htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').slice(0, 200);
}

function pageText(html: string): string {
  const main =
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ??
    /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ??
    html;
  const description =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1] ?? '';
  const body = htmlToText(main.replace(/<(nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' '));
  return [htmlToText(description), body].filter(Boolean).join('\n');
}

/** Collects research pages. Never throws, except when the caller's signal is aborted. */
export async function gatherCompanySources(
  input: {
    analysis: Pick<OfferAnalysis, 'company' | 'product' | 'website'>;
    offerText: string;
    offerUrl?: string;
  },
  options: ResearchOptions = {},
): Promise<ResearchSources> {
  const o = { ...RESEARCH_DEFAULTS, ...options };
  const fetcher = options.fetch ?? fetchPage;
  const deadline = AbortSignal.timeout(o.deadlineMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const { company } = input.analysis;
  const pages: ResearchPage[] = [];
  const errors: string[] = [];
  let budget = o.maxPages;
  let total = 0;

  const get = async (url: string): Promise<FetchedPage | null> => {
    if (budget <= 0 || signal.aborted) return null;
    budget--;
    try {
      const page = await fetcher(url, {
        signal,
        timeoutMs: o.timeoutMs,
        maxBytes: o.maxBytes,
        headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      });
      if (!/html|text\/plain/i.test(page.contentType) && !/^\s*</.test(page.body)) {
        errors.push(`${url}: not an HTML page (${page.contentType})`);
        return null;
      }
      return page;
    } catch (err) {
      options.signal?.throwIfAborted();
      errors.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
  const keep = (page: ResearchPage) => {
    const room = o.totalChars - total;
    if (room <= 200 || !page.text.trim()) return;
    const text = page.text.slice(0, Math.min(o.perPageChars, room));
    total += text.length;
    pages.push({ ...page, text });
  };

  const known = company.trim() && !/^unknown$/i.test(company.trim());
  let homepages = homepageCandidates(input.analysis, input.offerText, input.offerUrl);

  const search = async (query: string, title: string, max: number) => {
    const page = await get(
      `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query.slice(0, 120))}`,
    );
    if (!page) return [];
    const results = parseSearchResults(page.body).slice(0, max);
    if (results.length) {
      keep({
        kind: 'search',
        url: page.url,
        title,
        text: results.map((r) => `- ${r.title} (${r.url})\n  ${r.snippet}`).join('\n'),
      });
    }
    return results;
  };

  // 1. Web search: what the company does (snippets) + the official site if the offer has none,
  //    then engineering blog / tech hints (snippets only).
  if (known && o.search !== false) {
    const product = input.analysis.product.split(/\s+/).slice(0, 4).join(' ');
    const results = await search(`${company} ${product}`, `Web search: ${company}`, 8);
    await search(`${company} engineering blog tech stack`, `Web search: ${company} engineering`, 6);
    if (homepages.length === 0) {
      const official = results
        .map((r) => parseHttp(r.url))
        .find((u): u is URL => !!u && isCompanySiteCandidate(u) && hostMatchesCompany(u, company));
      if (official) homepages = [new URL(official.origin)];
    }
  }

  // 2. Homepage, then the best same-site pages it links to.
  for (const home of homepages.slice(0, 2)) {
    if (budget <= 0 || signal.aborted) break;
    const page = await get(home.href);
    if (!page) continue;
    const finalUrl = parseHttp(page.finalUrl) ?? home;
    const base = baseDomain(finalUrl.hostname);
    keep({
      kind: 'site',
      url: page.finalUrl,
      title: pageTitle(page.body),
      text: pageText(page.body),
    });
    const website = finalUrl.origin;
    for (const link of rankLinks(page.body, page.finalUrl, base)) {
      if (budget <= 0 || signal.aborted || total >= o.totalChars - 200) break;
      const sub = await get(link);
      if (sub)
        keep({
          kind: 'site',
          url: sub.finalUrl,
          title: pageTitle(sub.body),
          text: pageText(sub.body),
        });
    }
    return { pages, website, errors };
  }
  return { pages, errors };
}

/** Public profile (the `company` event) from the model's research summary. */
export function companyProfile(
  company: string,
  research: CompanyResearch,
  sources: ResearchSources,
): CompanyProfile {
  return {
    company: company.slice(0, 120),
    ...(sources.website ? { website: sources.website } : {}),
    summary: research.summary,
    entities: research.entities,
    stack: research.stack,
    engineering: research.engineering,
    scale: research.scale || 'unknown',
    interviewFormat: research.interview_format || 'unknown',
    sources: [...new Set(sources.pages.map((p) => p.url))].slice(0, 10),
  };
}
