import type { CompletionRequest, LlmProvider } from '../llm/provider.js';

/**
 * Fake provider for generator tests: answers each pipeline step with canned output. Hidden
 * fields carry CANARY strings so tests can assert they never reach progress events or the API.
 */
export const CANARY = {
  bugId: 'canary-bug-id-7f3a',
  mechanism: 'CANARY_MECHANISM_q8z',
  symptom: 'CANARY_SYMPTOM_w2x',
  hint: 'CANARY_HINT_k5m',
  acceptance: 'CANARY_ACCEPTANCE_p1n',
  notes: 'CANARY_NOTES_r4t',
  hiddenTest: 'CANARY_HIDDEN_TEST_b9v',
  fix: 'CANARY_FIX_c3d',
};

/** Stand-in for `generateLockfile` (which needs Docker with network). */
export const FAKE_LOCKFILE = '{\n  "name": "fake",\n  "lockfileVersion": 3\n}\n';
export const fakeLockfile = async (): Promise<string> => FAKE_LOCKFILE;

export const OFFER_TEXT = `Acme Pay is hiring a Senior Backend Engineer (TypeScript, Node.js, Postgres).
You will build our invoicing and payments platform used by thousands of SMBs. ${'Lorem ipsum dolor sit amet. '.repeat(10)}`;

export const ANALYSIS = {
  company: 'Acme Pay',
  product: 'Invoicing and payments for SMBs',
  stack: ['TypeScript', 'Node.js', 'Postgres'],
  seniority: 'senior',
  business_summary: 'B2B invoicing.',
  candidate_domains: [{ name: 'Invoice reminders', description: 'dunning' }],
  chosen_domain: { name: 'Invoice reminders', why: 'core business' },
  language: 'typescript',
};

/** Model reply to the research prompt (public company profile). */
export const RESEARCH = {
  summary: 'Acme Pay sends invoices and collects card and SEPA payments for SMBs.',
  entities: ['invoice', 'payment link', 'dunning schedule', 'merchant'],
  stack: ['TypeScript', 'Node.js', 'Postgres', 'Kafka'],
  engineering: ['Event-driven ledger on Kafka'],
  scale: '20,000 SMB customers',
  interview_format: 'unknown',
  domain_ideas: [{ name: 'Dunning schedules', description: 'overdue invoice reminders' }],
  chosen_domain: { name: 'Dunning schedules', why: 'core cash-collection workflow' },
};

export const DESIGN = {
  slug: 'invoice-reminders-ts',
  title: 'Invoice reminders service',
  company_name: 'Ledgerly',
  company_context: 'Fintech, SMB invoicing',
  summary: 'Sends reminders for overdue invoices.',
  package_name: 'app',
  files: [
    { path: 'src/main.ts', purpose: 'entry' },
    { path: 'src/money.ts', purpose: 'money' },
    { path: 'src/reminders.ts', purpose: 'reminders' },
    { path: 'tests/money.test.ts', purpose: 'tests' },
    { path: 'README.md', purpose: 'docs' },
  ],
  public_entry_points: ['addCents(a, b)'],
  bugs: [
    {
      id: CANARY.bugId,
      kind: 'logic',
      location: 'src/money.ts (addCents)',
      mechanism: CANARY.mechanism,
      symptom: CANARY.symptom,
      caught_by_visible_test: true,
      hints: [CANARY.hint, 'second hint'],
    },
    {
      id: 'second-bug',
      kind: 'async',
      location: 'src/reminders.ts',
      mechanism: 'race',
      symptom: 'double reminders',
      caught_by_visible_test: false,
      hints: ['h1', 'h2'],
    },
  ],
  feature: { summary: 'Add a reminder schedule', acceptance: [CANARY.acceptance] },
};

const REFERENCE = `<<<FILE src/money.ts>>>
export function addCents(a: number, b: number): number {
  return a + b; // ${CANARY.fix}
}
<<<END FILE>>>

<<<FILE src/reminders.ts>>>
export function schedule(): string[] {
  return ['d+3', 'd+7'];
}
<<<END FILE>>>

<<<FILE src/main.ts>>>
console.log('ok');
<<<END FILE>>>

<<<FILE tests/money.test.ts>>>
import { expect, it } from 'vitest';
import { addCents } from '../src/money.ts';
it('adds', () => expect(addCents(1, 2)).toBe(3));
<<<END FILE>>>

<<<FILE package.json>>>
{"name": "model-should-not-own-this"}
<<<END FILE>>>

<<<FILE ../escape.ts>>>
evil
<<<END FILE>>>`;

const HIDDEN = `<<<FILE hidden/tests/hidden-money.test.ts>>>
// ${CANARY.hiddenTest}
import { expect, it } from 'vitest';
import { addCents } from '../../src/money.ts';
it('adds big', () => expect(addCents(100, 200)).toBe(300));
<<<END FILE>>>`;

const WORKSPACE = `<<<FILE src/money.ts>>>
export function addCents(a: number, b: number): number {
  return a + b + 1;
}
<<<END FILE>>>
<<<DELETE src/reminders.ts>>>`;

/** A brief that follows the required skeleton (brief.ts) for DESIGN (2 bugs → 3 tasks). */
export const BRIEF = `# Invoice reminders

## Context
You just joined the billing team at Ledgerly.

**Time: 50 minutes.** You are not expected to finish everything.

## What you're working on
A small TypeScript service: \`src/money.ts\`, \`src/main.ts\`, tests in \`tests/\`.

## Your tasks

### Task 1 — Wrong totals (~10 min)
> Some customers report wrong totals: 1 + 2 shows 4.

**Done when:** totals are right and a test covers it.

### Task 2 — Double reminders (~10 min)
> A customer got the same reminder twice.

**Done when:** each reminder is sent once.

### Task 3 — Reminder schedule (~20 min)
- \`schedule()\` returns the reminder offsets.

**Done when:** the schedule is returned.

## Open questions
- Should weekends count? Left open on purpose: state your assumption.

## Constraints and AI usage
- No new dependencies. Use the AI assistant as at work.

## How to run and test
- \`npm test\` runs the visible tests; it is red at the start.

## What "done" looks like
- Tests green for finished tasks; list what is unfinished.
`;

const DOCS = `<<<FILE brief.md>>>
${BRIEF}
<<<END FILE>>>
<<<FILE notes.md>>>
${CANARY.notes}
<<<END FILE>>>`;

const REPAIR = `<<<FILE reference/src/main.ts>>>
console.log('repaired');
<<<END FILE>>>`;

export class FakeProvider implements LlmProvider {
  readonly name = 'fake';
  readonly calls: string[] = [];
  readonly prompts: string[] = [];
  readonly systems: string[] = [];

  async complete(req: CompletionRequest): Promise<string> {
    const p = req.prompt;
    this.prompts.push(p);
    this.systems.push(req.system ?? '');
    const reply = p.startsWith('Analyse this job offer')
      ? ['analyze', JSON.stringify(ANALYSIS)]
      : p.startsWith('Build a company profile')
        ? ['research', JSON.stringify(RESEARCH)]
        : p.startsWith('Design a live-coding exercise')
          ? ['design', `Here you go:\n\`\`\`json\n${JSON.stringify(DESIGN)}\n\`\`\``]
          : p.startsWith('Write the REFERENCE')
            ? ['reference', REFERENCE]
            : p.startsWith('Write the HIDDEN')
              ? ['hidden', HIDDEN]
              : p.startsWith('Turn the reference')
                ? ['workspace', WORKSPACE]
                : p.startsWith('Write the candidate brief')
                  ? ['docs', DOCS]
                  : p.startsWith('The generated exercise failed')
                    ? ['repair', REPAIR]
                    : ['unknown', ''];
    this.calls.push(reply[0] as string);
    return reply[1] as string;
  }
}
