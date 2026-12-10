import path from 'node:path';
import type { ProblemBug, ProblemManifest } from '@mock-coding/shared';

export interface TopicDetection {
  /** Bug id, workspace path, or 'general'. Used as the escalation key. */
  topic: string;
  /** Set when `topic` is a bug id. */
  bugId?: string;
}

const GENERIC = new Set(
  [
    'about',
    'above',
    'after',
    'again',
    'below',
    'before',
    'being',
    'below',
    'could',
    'would',
    'should',
    'there',
    'their',
    'them',
    'then',
    'than',
    'this',
    'that',
    'these',
    'those',
    'what',
    'when',
    'where',
    'which',
    'while',
    'from',
    'have',
    'has',
    'had',
    'does',
    'doing',
    'done',
    'your',
    'you',
    'our',
    'not',
    'still',
    'already',
    'going',
    'come',
    'makes',
    'make',
    'like',
    'just',
    'want',
    'needs',
    'need',
    'help',
    'issue',
    'problem',
    'bug',
    'broken',
    'fails',
    'failure',
    'test',
    'tests',
    'file',
    'files',
    'code',
    'change',
    'changes',
    'changed',
    'anything',
    'everything',
    'something',
    'nothing',
    'here',
    'there',
  ].filter((w) => w.length >= 4),
);

const PATH_TOKEN = /(?:[\w.-]+\/)*[\w.-]+\.[A-Za-z0-9]+/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Word match with crude plural/verb agreement: `charge` matches `charges`. */
function wordIn(word: string, question: string): boolean {
  return new RegExp(`\\b${escapeRegExp(word)}(?:s|es|ed|ing)?\\b`, 'i').test(question);
}

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 5 && !GENERIC.has(word));
}

function bugLocation(bug: ProblemBug): string {
  const index = bug.location.indexOf(' (');
  return (index === -1 ? bug.location : bug.location.slice(0, index)).trim().replace(/\\/g, '/');
}

/**
 * Symptom phrasings that point at a technical area even when the candidate never quotes the
 * hidden hints ("the last page drops an entry" → pagination/cursor). Explicit and small on
 * purpose: the coach should escalate on the candidate's wording, not only on hint keywords.
 */
const SYMPTOM_GROUPS: Array<{ pattern: RegExp; terms: string[] }> = [
  {
    pattern:
      /\b(page|pages|paginate|pagination|cursor|offset|limit|keyset|tie|ties|last page|next page|drop an entry|missing entries)\b/i,
    terms: ['pagination', 'cursor', 'ties', 'keyset', 'page'],
  },
  {
    pattern: /\b(month|months|date|dates|addMonths|overflow|leap|end of month|billing period)\b/i,
    terms: ['months', 'addMonths', 'date', 'overflow', 'period'],
  },
  {
    pattern:
      /\b(click|clicked|double|duplicate|retry|retries|concurrent|concurrency|in flight|same key|charge|charges|payment|payments|idempot)\b/i,
    terms: ['idempotency', 'duplicate', 'race', 'charge', 'payment'],
  },
];

function bugMentions(bug: ProblemBug, term: string): boolean {
  const haystack = [bug.id, bugLocation(bug), bug.symptom, ...bug.hints].join(' ').toLowerCase();
  return new RegExp(`\\b${escapeRegExp(term.toLowerCase())}(?:s|es|ed|ing)?\\b`, 'i').test(
    haystack,
  );
}

/** A crude relevance score: > 0 means the question mentions this bug somehow. */
function bugScore(bug: ProblemBug, question: string): number {
  const id = bug.id.toLowerCase();
  const location = bugLocation(bug).toLowerCase();
  let score = 0;

  if (question.includes(id)) score += 100;
  if (question.includes(location)) score += 80;
  else {
    const base = path.basename(location);
    if (base.includes('.') && question.includes(base)) score += 60;
  }

  const idTokens = id.split(/[-_]/).filter((token) => token.length >= 4 && !GENERIC.has(token));
  for (const token of idTokens) {
    if (!wordIn(token, question)) continue;
    score += token.length >= 8 ? 40 : 20;
  }

  const symptomMatches = contentWords(bug.symptom).filter((word) => wordIn(word, question)).length;
  score += Math.min(symptomMatches, 4) * 15;

  for (const group of SYMPTOM_GROUPS) {
    if (!group.pattern.test(question)) continue;
    if (group.terms.some((term) => bugMentions(bug, term))) score += 45;
  }

  return score;
}

/**
 * Maps a candidate question to an escalation key: the bug they are asking about (id/location/
 * symptom words), a workspace file they mention, or 'general'. Deterministic so repeated asks
 * about the same area climb the same hint ladder.
 */
export function detectTopic(
  manifest: ProblemManifest,
  question: string | undefined,
  existsFile?: (relativePath: string) => boolean,
): TopicDetection {
  const text = (question ?? '').trim();
  if (!text) return { topic: 'general' };

  const lowered = text.toLowerCase();
  let best: { bug: ProblemBug; score: number } | undefined;
  for (const bug of manifest.bugs) {
    const score = bugScore(bug, lowered);
    if (!best || score > best.score) best = { bug, score };
  }
  if (best && best.score >= 30) {
    return { topic: best.bug.id, bugId: best.bug.id };
  }

  // No bug: a workspace file the candidate mentions (only if it exists).
  for (const match of text.matchAll(PATH_TOKEN)) {
    const candidate = match[0].replace(/[.,;:!?]+$/, '');
    if (path.isAbsolute(candidate) || candidate.split('/').includes('..')) continue;
    if (existsFile?.(candidate)) return { topic: candidate };
  }
  return { topic: 'general' };
}
