import type { Difficulty } from '@mock-coding/shared';
import { FILES_RANGE, LOC_RANGE } from './calibration.js';
import { BUG_KINDS, type OfferAnalysis, type ProblemDesign } from './design.js';
import type { LanguageTemplate } from './templates.js';

/** Prompts for each generator step (SPEC §8). Replies are parsed by pipeline.ts. */

export const SYSTEM = `You are a staff engineer who designs realistic live-coding interview exercises for
"AI-assisted" interviews: the candidate gets a small but real-looking codebase with a few planted
bugs and one feature to add, and solves it in 45–60 minutes with an AI coding agent.

Quality bar:
- The codebase looks like a slice of a real product (domain vocabulary, sensible module split,
  realistic data), not a kata. Small enough to read: ${FILES_RANGE.join('–')} files,
  ${LOC_RANGE.join('–')} lines of code in total (tests included).
- Bugs are the kind that ship to production: off-by-one at a boundary, wrong rounding, race
  between awaits, timezone/date edge, wrong assumption about an API contract, stale cache…
  Each one is fixable in a few lines once understood. Never mark bugs in the code (no "BUG",
  "TODO: fix", "intentionally", suspicious comments).
- Everything is deterministic and offline: no network, no real database (in-memory stores, JSON
  fixtures), injectable clock when time matters.

Follow the requested output format EXACTLY. No commentary outside of it.`;

export const FILE_FORMAT = `Output format: one block per file, whole file content, nothing else:

<<<FILE relative/path.ext>>>
...full file content...
<<<END FILE>>>`;

export interface Prefs {
  language?: string;
  difficulty?: Difficulty;
  durationMinutes?: number;
}

export function analyzePrompt(offer: string, prefs: Prefs): string {
  return `Analyse this job offer.

<job_offer>
${offer}
</job_offer>

Return ONE JSON object:
{
  "company": "company name (or 'Unknown')",
  "product": "what the company sells / builds, one line",
  "stack": ["main technologies from the offer"],
  "seniority": "junior | mid | senior | staff/lead (+ years if stated)",
  "business_summary": "2-3 sentences: business, users, what engineers work on",
  "candidate_domains": [{"name": "...", "description": "..."}],   // 3 realistic mini-domains
      // from THIS company's business that fit a small backend/library codebase
      // (e.g. "invoice dunning", "shipment ETA", "seat-based billing")
  "chosen_domain": {"name": "...", "why": "..."},
  "language": "typescript" | "python"   // closest to the offer's stack (JS/TS/Node/React →
      // typescript; Python/Django/data → python; other backend languages → typescript)
}
${prefs.language ? `The user wants the exercise in ${prefs.language}: set "language" accordingly.` : ''}`;
}

export function designPrompt(
  offer: string,
  analysis: OfferAnalysis,
  t: LanguageTemplate,
  prefs: Prefs,
  feedback?: string,
): string {
  const difficulty =
    prefs.difficulty ?? (/senior|staff|lead/i.test(analysis.seniority) ? 'medium' : 'easy');
  return `Design a live-coding exercise for this job offer.

<offer_analysis>
${JSON.stringify(analysis, null, 2)}
</offer_analysis>

Domain: ${analysis.chosen_domain.name}. Language: ${t.language}. Difficulty: ${difficulty}.
Time budget: ${prefs.durationMinutes ?? 50} minutes with an AI agent.

Runtime conventions:
${t.conventions('<package_name>')}

Requirements:
- 2 to 4 bugs (pick ${difficulty === 'hard' ? '4' : difficulty === 'easy' ? '2' : '3'}), EACH of a different kind among:
  ${BUG_KINDS.join(', ')}. At least one bug makes a visible test fail; at least one is only
  caught by hidden tests but is described as a user-facing symptom (support ticket) in the brief.
- Exactly one feature, small but real (≈ 15–25 min of work), with precise acceptance criteria
  that hidden tests can check through public entry points.
- Plan ${FILES_RANGE.join('–')} files in total, INCLUDING the fixed config files and tests.
- Tests only use stable public entry points (exported functions/classes or HTTP routes), so any
  reasonable fix passes.
${feedback ? `\nYour previous design was rejected: ${feedback}\n` : ''}
Return ONE JSON object:
{
  "slug": "kebab-case-id-ending-with-${t.language === 'typescript' ? 'ts' : 'py'}",
  "title": "Short product-like title",
  "company_context": "one line, e.g. 'Fintech, B2B payments'",
  "summary": "what the codebase does (5-8 sentences)",
  "package_name": "python package dir (snake_case); use 'app' for typescript",
  "files": [{"path": "src/...", "purpose": "..."}],          // every file you will write
  "public_entry_points": ["function/route signatures the tests rely on"],
  "bugs": [{
    "id": "kebab-id", "kind": "${BUG_KINDS.join(' | ')}",
    "location": "file (function)", "mechanism": "what exactly is wrong in the code",
    "symptom": "observable behaviour, as a user or a failing test would report it",
    "caught_by_visible_test": true,
    "hints": ["vague nudge", "narrower", "points at the place without giving code"]
  }],
  "feature": {"summary": "one line", "acceptance": ["precise, testable criterion", "..."]}
}`;
}

function designBlock(d: ProblemDesign): string {
  return `<design>\n${JSON.stringify(d, null, 2)}\n</design>`;
}

export function referencePrompt(d: ProblemDesign, t: LanguageTemplate): string {
  return `Write the REFERENCE implementation of this exercise: the final, correct codebase, with every
bug ABSENT (correct code) and the feature FULLY implemented, plus the visible tests.

${designBlock(d)}

Runtime conventions:
${t.conventions(d.package_name)}

Rules:
- Write every file of the plan except the fixed config files. Realistic code with a few useful
  comments; no comment may hint at the bugs that will later be planted.
- Visible tests (${t.language === 'typescript' ? 'tests/*.test.ts' : 'tests/test_*.py'}): 15–30 focused tests on existing behaviour. For each bug with
  caught_by_visible_test=true, include at least one test that passes on this correct code and
  would FAIL once that bug is planted. Do NOT test the new feature in visible tests (it is graded
  by hidden tests) and do not test the hidden-only bugs.
- All tests must pass on this code. Deterministic, offline, fast (< 10 s total).
- A README.md for engineers (what the service does, layout, how to run tests). It must not
  mention bugs or the feature to add.

${FILE_FORMAT}`;
}

export function hiddenTestsPrompt(
  d: ProblemDesign,
  t: LanguageTemplate,
  reference: string,
): string {
  return `Write the HIDDEN grading tests for this exercise. They run on the candidate's final code,
copied to ${t.hiddenTestsDest}/ inside the workspace, next to the visible tests.

${designBlock(d)}

<reference_code>
${reference}
</reference_code>

Runtime conventions:
${t.conventions(d.package_name)}

Rules:
- Paths start with "hidden/tests/" (they are copied to ${t.hiddenTestsDest}/); ${t.language === 'typescript' ? 'name them hidden/tests/hidden-<topic>.test.ts and import source via "../../src/<file>.ts"' : 'name them hidden/tests/test_hidden_<topic>.py and import from the package'}.
- One file per bug (covering its symptom robustly, including the variant that visible tests do
  not cover) and one or two files for the feature acceptance criteria.
- Only public entry points; accept any reasonable fix (no assertions on internals or exact error
  messages unless the acceptance criteria specify them). Self-contained: bring your own helpers,
  do not import visible test helpers.
- Every hidden test must pass on the reference code above. Deterministic and offline.

${FILE_FORMAT}`;
}

export function workspacePrompt(d: ProblemDesign, t: LanguageTemplate, reference: string): string {
  return `Turn the reference implementation into the candidate's STARTING workspace:

1. Plant every bug of the design exactly as described in "mechanism", in its "location".
   The buggy code must look natural and plausible (as if written by a colleague in a hurry):
   no marker comments, no dead giveaways; remove or rewrite any comment that would reveal the
   correct behaviour at that spot.
2. Remove the feature: delete its code (routes, functions, fields) so the candidate has to
   build it. Keep the rest of the code compiling/importable${t.language === 'typescript' ? '' : ''}; it is fine to leave a natural
   extension point. Feature-only files may be deleted with:  <<<DELETE path>>>
3. Do NOT touch the visible tests, the README or files unrelated to bugs/feature.

${designBlock(d)}

<reference_code>
${reference}
</reference_code>

Output ONLY the files you change (whole new content) and DELETE lines.

${FILE_FORMAT}
<<<DELETE path/of/removed/file>>>`;
}

export function docsPrompt(
  d: ProblemDesign,
  t: LanguageTemplate,
  workspaceTree: string,
  prefs: Prefs,
  feedback?: string,
): string {
  return `Write the candidate brief and the interviewer notes for this exercise.

${designBlock(d)}

<workspace_files>
${workspaceTree}
</workspace_files>

Test command: ${t.commands(d.package_name).test}. Duration: ${prefs.durationMinutes ?? 50} minutes.

1. brief.md — what the candidate reads (markdown, ≈ 40–70 lines):
   - Context: the company/team (fictional but in the spirit of "${d.company_context}"), what the
     service does, a short tour of the codebase.
   - "Tickets": the problems users reported, written as support/QA tickets that describe
     SYMPTOMS ONLY (what was observed, ideally with an example), one ticket per bug. NEVER the
     cause, the file, the function or the fix. Mention that some visible tests fail.
   - "Feature": the feature request with its acceptance criteria rewritten for the candidate
     (precise enough to implement and to be graded by tests: names of entry points, inputs,
     outputs, error cases).
   - How to run the tests, the time budget, and that using the AI agent is expected.
2. notes.md — interviewer notes (markdown): intent of the exercise, each bug (cause, fix,
   traps, what good debugging looks like), the feature (what a good implementation looks like),
   signals of strong vs weak AI usage.

${FILE_FORMAT}
${feedback ? `\nYour previous brief was rejected: ${feedback}\n` : ''}
(paths: exactly "brief.md" and "notes.md")`;
}

export function repairPrompt(
  d: ProblemDesign,
  t: LanguageTemplate,
  state: { reference: string; buggy: string; hidden: string },
  failures: string,
): string {
  return `The generated exercise failed validation. Fix it.

Validation (in Docker) requires: (1) on the STARTING workspace the test command exits non-zero
with at least one failing visible test; (2) on the REFERENCE code (= starting workspace + the
reference solution) the visible tests pass; (3) the visible + hidden tests pass on the reference
code (hidden tests copied to ${t.hiddenTestsDest}/).

${designBlock(d)}

Runtime conventions:
${t.conventions(d.package_name)}

<reference_code>  (the correct, final codebase, incl. visible tests)
${state.reference}
</reference_code>

<starting_workspace_overrides>  (files that differ in the starting workspace: planted bugs, feature removed)
${state.buggy}
</starting_workspace_overrides>

<hidden_tests>
${state.hidden}
</hidden_tests>

<validation_failures>
${failures}
</validation_failures>

Find the root cause (wrong reference code, wrong test expectation, bug not caught by any visible
test, import error…) and output corrected WHOLE files, with a namespace prefix on every path:
- "reference/<path>"  — a file of the correct codebase (source or visible test)
- "workspace/<path>"  — the starting-workspace version of a file (keeps the planted bug). If you
  change a reference file that has a starting override, output the updated override too.
- "hidden/tests/<file>" — a hidden test
Keep the design (same bugs, same feature). Output only files you change.

${FILE_FORMAT}`;
}
