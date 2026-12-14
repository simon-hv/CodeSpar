# Real AI-assisted live-coding interviews: research notes for the generator

Research run on 2026-12-10 (kanban t_0916c01d). Goal: make generated problems match what
companies actually give in live-coding rounds **where the candidate may use an AI assistant**,
in difficulty and in style. Each fact is labelled **official** (published by the company or
platform) or **reported** (candidate reports or prep sites that aggregate them). Prep sites
disagree on details, so treat reported numbers as ranges, not as exact values.

Scope of the comparison (§4): `apps/server/src/generator/{prompts,calibration,design,templates}.ts`
and the **public** files of the two seed problems (`brief.md`, `workspace/`). Hidden folders were
not opened.

---

## 1. TL;DR

1. **The common format is one small existing codebase worked through in progressive stages.** The usual
   sequence is warm-up bug, then core feature, then an extension (optimisation, change request or stretch). Meta,
   DoorDash, Google (pilot), Karat NextGen, Ramp, Rippling's onsite, Cerebras and the Interview Cake
   reference problem all follow it. Blank-file "build X" rounds exist too (Canva, Rippling's phone screen,
   Sierra, Warp), but they are less common for a 45–60 min slot.
2. **Rounds last 60 min**, with 45 and 75 min variants. After orientation and wrap-up, candidates
   have **~30–40 min of real working time** (Meta reports). Candidates are **not expected to finish**:
   Meta candidates got offers after 3 of 4 or 4 of 5 checkpoints, and DoorDash says "finishing every task is less
   important than showing a tight loop and good judgment".
3. **Codebases are small**: "a few hundred lines" (Meta), "~500 lines, 7 modules" (Interview Cake
   75-min reference). DoorDash **dropped** a 3-service pilot because candidates "needed 15 to 20 minutes
   just to explore". At the top of our range (1,500 LOC, 25 files) we are bigger than the real rounds.
4. **Difficulty comes from the stages and the ambiguity, not from the number of bugs.** Real rounds plant
   **1 bug** (Meta, Interview Cake) or 2–3 bugs in AI-free debugging rounds (Stripe Bug Squash). The hard part
   is the core feature (Meta: "harder than a LeetCode medium, 120+ lines"), a scaling or optimisation step, and
   requirements that change or are left open on purpose (Canva, Cerebras, Rippling).
5. **Scoring is about process.** Every published rubric scores the same few things: orientation and code
   comprehension, decomposition and planning, AI direction **and verification**, debugging,
   scope management, and communication or ownership ("explain every line you kept"). Prompt tricks are not
   scored (Cerebras, Canva).
6. **The AI is sometimes deliberately limited.** Meta's assistant could only chat (no edits) and was
   reportedly told not to point out bugs. DoorDash, by contrast, allows full agent mode ("yes, you are allowed
   to one-shot problems"). Both exist, and our `agent.mode: chat|edit` already covers them.

---

## 2. Sourced examples (16)

| # | Company / platform | Format | Duration | Codebase | Languages | What the AI may do | How it's scored | Source |
|---|---|---|---|---|---|---|---|---|
| 1 | **Meta**: AI-enabled coding (onsite, E4–E7, M2) | One multi-file project in 3 phases (fix bug → core feature → optimise on larger inputs); 4–5 checkpoints of failing unit tests | 60 min (one E4 report: 45), ~5 min orientation | "a few hundred lines": data model + logic module + `tests/` + tiered data files | Python, Java, C++, C#, Kotlin, TS (official list adds Swift, Rust, Go) | Built-in CoderPad assistant, choice of models. Originally **chat-only, cannot edit files**, and reportedly prompted not to reveal bugs. Some interviewers say "no AI for phase 1". No outside tools | Same 4 competencies as classic rounds: problem solving, code quality (incl. understanding AI output), verification, communication. "Should use AI, but need to show you understand the code… Don't prompt your way out of it." | official: [metacareers hiring process](https://www.metacareers.com/hiring-process/); reported: [Hello Interview](https://www.hellointerview.com/blog/meta-ai-enabled-coding), [AlgoMonster](https://algo.monster/ai-coding-interview/meta), [interviewing.io](https://interviewing.io/blog/how-to-use-ai-in-meta-s-ai-assisted-coding-interview-with-real-prompts-and-examples), [r/leetcode E4](https://www.reddit.com/r/leetcode/comments/1p35b98/meta_e4_software_product_interview_experience/) |
| 2 | **Canva**: "AI-Assisted Coding" (replaced the CS-fundamentals screen) | Build a realistic, deliberately **ambiguous** product challenge; planning → development → discussion | (not published; screening round) | Candidate's own project skeleton ("set up a basic project structure… don't waste time doing this in the interview") | Candidate's choice | **Expected** to use own tools (Copilot, Cursor, Claude) | Engineering problem-solving (ambiguity, scope, edge cases); technical depth & ownership; AI collaboration effectiveness. Anti-patterns named: "AI Showcase", "Feature Marathon", "Hands-Off" | official: [canva.dev 2025-06](https://www.canva.dev/blog/engineering/yes-you-can-use-ai-in-our-interviews/), [canva.dev 2025-10](https://www.canva.dev/blog/engineering/ai-interview-success/) |
| 3 | **DoorDash**: AI-assisted working session ("AI Code Craft") | **Starter code**, "join a realistic project, ramp up, and start contributing": extend a feature in stages | 60 min | Small, focused project (a 3-service pilot was dropped as too big) | Candidate's preferred language | **Required**: editor-integrated agent, every feature incl. agent mode, "you are allowed to one-shot problems" | Orientation, AI use **and verification**, debugging, scope management, communicating trade-offs; "velocity does matter" | official: [careersatdoordash 2026-03](https://careersatdoordash.com/blog/doordash-is-rebuilding-its-engineering-interviews-around-ai/); reported: [InterviewLegend](https://interviewlegend.com/guides/companies/doordash/coding/the-ai-coding-round) |
| 4 | **Shopify**: pair programming | Problem given verbally, built in stages with the interviewer as "co-pilot" | ~75 min | Candidate's own IDE / empty project | Candidate's choice | Allowed and encouraged ("if they don't use a copilot, they usually get creamed", F. Thawar) | Interviewer judgment; explain logic, keep ownership | official-ish: [Pragmatic Engineer, Thawar](https://newsletter.pragmaticengineer.com/p/the-pulse-146); reported: [InterviewQuery](https://www.interviewquery.com/guides/shopify-software-engineer/experiences/13410), [InterviewLegend](https://interviewlegend.com/guides/companies/shopify/coding/ai-pair-programming) |
| 5 | **Karat NextGen** (outsourced interviews, many enterprises) | "Complex, multi-file, multi-step" project-based questions in a production-like codebase | ~60 min (Karat standard) | "production-grade codebase", VS Code-based IDE | Many | Built-in assistant only, "encouraged and often expected"; external AI prohibited | Rubric: technical communication, **AI proficiency** (direct, evaluate, refine), productivity = code productivity + **navigating the codebase**, product sense / requirements | official: [karat.com/nextgen](https://karat.com/nextgen/), [rubric white paper](https://karat.com/resource/human-ai-technical-interview-rubrics/) |
| 6 | **CoderPad** (platform behind Meta and others) | Pads with multi-file projects | set by customer | set by customer | 30+ | AI Assist with **Ask** (no write access), **Plan**, **Edit** modes; GPT/Claude/Gemini/Llama; Claude Code/Codex on Enterprise; per-org/per-question toggle | Every prompt and response logged for playback; ~20–30 % of customers use AI interviews, 35k+ AI-assisted interviews run | official: [CoderPad docs](https://coderpad.io/resources/docs/interview/pads/interview-ai-assist/), [AI Assist PDF](https://coderpad.io/wp-content/uploads/2026/05/AI-Assist-Overview.pdf); [interviewing.io survey](https://interviewing.io/blog/how-is-ai-changing-interview-processes-not-much-and-a-whole-lot) |
| 7 | **HackerRank** (platform; used by Rippling, DoorDash for prompts) | "Real-world simulation" and **code repository** questions | set by customer | Repo questions | Many | Guarded (no full solutions) vs **unguarded** (ask/plan/agent modes, inline completion, model choice) | Chat transcript in the report; AI does "not affect your score" automatically; optional AI-fluency grade | official: [HackerRank AI-assisted interviews](https://support.hackerrank.com/articles/5821380141-ai-assisted-interviews), [AI features](https://support.hackerrank.com/articles/9416207922-hackerrank's-ai-features) |
| 8 | **Google**: "code comprehension" pilot (junior/mid, select US teams) | Review an existing codebase, find and fix bugs, improve performance, refine code | (unknown) | Existing codebase | (unknown) | Gemini | "AI fluency, including prompt engineering, output validation, and debugging skills" | reported (internal doc via Business Insider): [Placed](https://placed.dev/guides/google-code-comprehension-round), [Interview Cake](https://www.interviewcake.com/ai-assisted-coding-interview) |
| 9 | **Stripe**: Bug Squash + Integration (+ "AI-Assisted Programming" variant) | Bug Squash: real historical bug(s) in an open-source repo (e.g. Mako), 2–3 failing tests. Integration: extend a small repo against an API in 3–5 progressive parts | 45–60 min each | Real OSS library (large; "the tests are your map") | Candidate's language | Bug Squash: docs/search yes, **AI no** (reported). An AI-assisted programming round is now reported in some loops | Reproduce → root cause → fix → verify; fits codebase patterns, error handling at the API boundary | official (Bug Squash description in Stripe's prep guide, via [Interview Cake](https://www.interviewcake.com/stripe-interview-process)); reported: [TechPrep](https://www.techprep.app/blog/stripe-interview-process) |
| 10 | **Rippling**: AI coding round (phone screen, sometimes onsite) | Build a small practical system from scratch in 2–3 parts; onsite variant: **feature in an existing HR backend** ("schedule an effective-dated employee change") | 60 min (one 90-min report) | Starter file / existing HR codebase | Candidate's choice | HackerRank built-in AI or own IDE, "permitted and expected" | Interviewer watches design decisions vs. delegated boilerplate | reported: [LeetCode Discuss 2026-06](https://leetcode.com/discuss/post/8351482/ripplings-ai-powered-coding-round-what-i-sfms/), [PracHub](https://prachub.com/resources/rippling-ai-coding-interview-how-the-round-works-and-how-to-prepare) |
| 11 | **Ramp**: AI live coding (onsite) | Build a finance feature **in a provided repo**, request written "as if by a product manager" (interviewer plays PM); bonus items if time remains | 60 min | Provided repo (one report: "a lot bigger", no time to read every function) | Any | Own tools ($50 stipend); one repo's `CLAUDE.md` logged every prompt to `history.txt` | Rejection feedback: "wanted more understanding of the AI's output" | reported: [FastPrep, 3 reports](https://www.fastprep.io/experience/ramp-ai-coding-round-experienced-swe-onsite-3-experiences-5uvab8938h), [AceOffer](https://aceoffer.app/interviews/ramp/interview-process) |
| 12 | **Sierra**: AI-native onsite + debugging pilot | Plan → Build (2 h, interviewer out) → Review. Pilot: **review and improve a colleague's draft PR** introducing a cross-cutting feature in a medium codebase | 2 h build; pilot n/a | Candidate's choice / medium codebase | Any | Any tools; "level of AI… still TBD, as new models can zero-shot many fixes" | Product thinking, scoping, data model/abstractions, path to production, how AI was used | official: [sierra.ai blog](https://sierra.ai/blog/the-ai-native-interview) |
| 13 | **Cerebras** | "Explore a small repository, add a capability to an existing service, investigate an operational dataset… turn an incomplete request into a working prototype"; requirements may change after v1 | (n/a) | Small repo | Any | Allowed **and expected**, told in advance | Problem framing, **verification** ("convincing output that is subtly wrong"), judgment, communication, ownership; "difficult because it requires a sequence of sound decisions", not a trick | official: [cerebras.ai blog](https://www.cerebras.ai/blog/hiring-engineers-for-an-ai-native-world) |
| 14 | **Warp** | Build "a real feature from our product" | 1 h | Their product's shape | n/a | Any tool | Understanding the problem before prompting; clarifying constraints and edge cases | official: [Fast Company op-ed by Warp](https://www.fastcompany.com/91573546/we-let-job-candidates-use-ai-it-made-hiring-better) |
| 15 | **Omnea** (pair programming) | Feature in an unfamiliar codebase | (n/a) | Existing codebase | n/a | None → autocomplete → full agents, all accepted | Decomposition, edge cases **and their business impact**, design trade-offs, plan iteration, verification loop, quality vs pragmatism | official: [omnea.co blog](https://www.omnea.co/blog/ai-in-our-programming-interviews) |
| 16 | **Interview Cake, "Bakery Order Service"** (practice problem modelled on Meta/Google/Ramp rounds, used here as a reference for brief style) | Existing codebase, 4 tickets: bug → feature → scale queries → stretch, plus a **mid-session change request** | 60–75 min | 7 Python modules, ~500 LOC, stdlib only | Python | Any | Visible per-stage tests + hidden tests; 6-row strong/weak rubric | [interviewcake.com](https://www.interviewcake.com/ai-coding-interview-practice/bakery-order-service) |

Other policy data points: Amazon added an AI assistant to SDE online assessments (Jan 2026);
Datadog and Zapier run announced AI-assisted rounds or skills tests. Anthropic, Microsoft, LinkedIn and
IBM ban AI in live interviews unless told otherwise. Many companies (Meta, Google, DoorDash) keep
**one AI-free coding round alongside** the AI round
([Interview Cake overview](https://www.interviewcake.com/ai-assisted-coding-interview)). The
[Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/the-pulse-146) reports that startups
are replacing algorithmic rounds and take-homes with AI-assisted interviews that "solve more ambitious
tasks".

---

## 3. Real brief examples (verbatim or close paraphrase)

**Canva** (verbatim, official). The prompt is one sentence and ambiguity is the point:
> "Build a control system for managing aircraft takeoffs and landings at a busy airport."
> "These problems can't be solved with a single prompt; they require iterative thinking,
> requirement clarification, and good decision-making."

**DoorDash** (verbatim, official). The task families come with starter code:
> "We provide starter code in your preferred language and a task that looks like actual DoorDash
> work. You may be asked to implement and extend an order dispatch system, build a smart menu
> composer, or automate a support request resolution system."

**DoorDash, the support-workflow task most often reported** (close paraphrase of a reconstruction,
[InterviewLegend](https://interviewlegend.com/guides/companies/doordash/coding/the-ai-coding-round)).
Each part adds one rule, and an invariant is stated in bold:
> A mock API (`get_order`, `get_current_eta`, `issue_refund(order_id, percent)`), a workflow stored as a
> DAG of nodes (`START`, `END`, `IS_LATE`, `FULL_REFUND`). **Part 1** gets the provided test passing.
> **Part 2**: "a full refund on every late order loses too much money" → add `PARTIAL_REFUND` when the
> Dasher is only a little late. "Times are integer minutes and refunds are integer percents."
> "**No order is ever refunded past 100 percent in total.**" (Follow-up: a speed problem.)

**Meta, Friend Recommendation** (paraphrase, [AlgoMonster](https://algo.monster/ai-coding-interview/meta)).
There are three phases on two source files plus tests:
> Phase 1: `is_valid_suggestion` rejects unknown users, duplicates and existing friends but a unit test
> fails (trace it, fix it). Phase 2: implement a baseline recommender and a mutual-friends scoring helper
> on top of the `Network` read API. Phase 3: replace it with a ranked strategy with deterministic
> tie-breaking that passes the full evaluation suite.

**Meta, maze** (candidate paraphrase, [r/leetcode](https://www.reddit.com/r/leetcode/comments/1p35b98/meta_e4_software_product_interview_experience/)).
The brief is thin on purpose and the failing tests carry the spec:
> "I received a problem statement on Meta's portal, but it provided little guidance. I was given a
> codebase… with four stages, each containing failing unit tests… a maze with walls and portals, and
> required serialization and deserialization of graph POJOs." It took 10–15 min to grasp the problem;
> the candidate finished 3 of 4 stages, "acceptable as not all parts needed to be completed". The AI "couldn't
> clarify" the problem's intent.

**Rippling** (verbatim candidate report, [LeetCode](https://leetcode.com/discuss/post/8351482/ripplings-ai-powered-coding-round-what-i-sfms/)).
The brief lists requirements, and the policy questions are left open for the candidate to ask:
> "Build a corporate credit card expense policy engine. Accept transactions: merchant category,
> amount, date, card holder. Apply configurable rules (e.g., 'no meals > ₹2000', 'no entertainment on
> weekdays'). Return APPROVED / REJECTED with a reason."
> Questions the candidate had to raise: "can one policy have multiple rules? Are rules AND or OR logic?
> What's the default action if no rule matches?"

**Rippling, onsite** (paraphrase, [PracHub](https://prachub.com/resources/rippling-ai-coding-interview-how-the-round-works-and-how-to-prepare)):
> In an existing HR backend, "add a way to schedule an employee change, such as next month's
> promotion, so it takes effect on its date."

**Ramp** (paraphrase, [FastPrep](https://www.fastprep.io/experience/ramp-ai-coding-round-experienced-swe-onsite-3-experiences-5uvab8938h)).
The request is written like a PM ticket in an existing repo:
> "Redesign receipt upload so a new OCR service extracts the details and suggests the matching
> transaction, with the user confirming or changing the match." / "Build a matching system in a provided
> repo, any language, then pick bonus items if time is left."

**Sierra, debugging pilot** (verbatim, official). This one is a code-review format:
> "Candidates are given a medium-sized codebase and a draft PR from a colleague that introduces a
> cross-cutting feature. Their job is to review and improve it."

**Interview Cake, Bakery** (verbatim, the most complete public brief). It has a scenario, numbered stages with a
"Done when" for each, a change request and per-stage tests:
> "You've just joined the team behind Crumb & Co., a small bakery's order service… Your job is to pick
> up four tickets… Partway through, marketing changes what they asked for."
> "Stage 1: fix BUG-112, 'stock goes missing after rejected orders.' When an order is rejected (say,
> because one item is no longer on the menu), stock for the other items still goes down. **Done when** a
> rejected order never changes stock, and successful orders still reserve it."
> "Stage 3: make the dashboard queries scale… **Done when** they return exactly the same results but only
> touch the orders they need… The tests count which stored orders each query touches, so a scan fails
> however fast it is."
> "Change request, after stage 2: coupons for one category. Marketing wants '20% off bread' without it
> taking 20% off the cakes."
> README: "`tests/test_existing.py` covers behaviour that already works. It passes now; keep it passing.
> Each `tests/test_stageN.py` fails until you finish that stage… There are hidden tests too."

### Patterns across the briefs

- **Worded as work, not as a puzzle.** The candidate has "just joined the team", picks up tickets or a request
  from a PM or support. Bug tickets describe **symptoms with a concrete example** and never name a file or cause.
- **Steps are numbered and ordered, each with an observable "done when"**, and later stages are
  revealed one at a time or marked stretch. Every source says explicitly that finishing everything is not expected.
- **Spec precision varies with the stage.** Bug stages are precise ("done when"). Feature stages
  state the contract and the invariants (inputs and outputs, money in integer cents, "never past 100 %") but
  **leave policy questions open** (default rule, rule combination, expiry boundary, rounding direction),
  and the candidate must ask or state an assumption. Strong candidates say assumptions out loud ("valid
  through the end of the expiry day").
- **The tests are part of the brief**: failing visible tests per stage, plus hidden tests "an interviewer
  runs after you say you're done".
- **What is never in a brief**: the root cause, the file to edit, the algorithm to use, the
  complexity target in Big-O for the bug stage. Briefs do give a **measurable** perf criterion, e.g.
  "touches only the orders it needs", data files that time out.

---

## 4. Comparison with our generator

What the generator does today (from `prompts.ts`, `design.ts`, `calibration.ts`, `pipeline.ts`):

- Size target is **scaled by seniority × duration** (§5 table, `sizeTarget()` in `calibration.ts`,
  since kanban t_22579c3b; it was a fixed 10–25 files / 500–1,500 LOC before). Files count only what
  the candidate reads (source + test); config, README and data fixtures are capped separately
  (max files + 8 in total). The prompts ask for a few cohesive modules (no single-function or
  barrel files, ≤ 2 folder levels, one test file per main module), and the brief's tour must name
  the 2–4 files to start from. The gate is soft: one design retry, then advice in the repair round.
- Design: **2–4 bugs of different kinds** (easy 2, medium 3, hard 4) + **exactly one feature**
  (≈ 15–25 min). At least one bug fails a visible test and at least one is hidden-only, reported as a ticket.
  *Since kanban t_6e9c93b0: 1 bug for 45 min, 2 from 60 min, never more (§7 #2), whatever the
  difficulty.*
- Visible tests: 15–30 tests on existing behaviour; **the feature is never tested in visible tests**.
- Difficulty default: `medium` if seniority matches senior/staff/lead, else `easy`. Duration default 50.
  Seniority otherwise does not affect the design.
- Brief: 40–70 lines: context + tour, one symptom-only ticket per bug, feature with precise acceptance
  criteria, tests, time budget, "using the AI agent is expected". The `agent.mode` is always `edit`.

Seeds (public files): `subscription-billing-ts` ≈ 25 code files, ~1,300 non-config lines,
2 support tickets + red build + a fully specified coupon feature, 50 min. `expense-claims-py` ≈ 13 code files,
~720 Python lines, 1 ticket + red build + a fully specified mileage feature, 50 min. Both briefs are
already close to the real style (joined the team, support-ticket symptoms, "use the AI assistant as you
would at work", constraints, "leave tests behind").

Size measured with the new counting (source + test files / non-blank source + test LOC / all files),
2026-12-11: seeds `expense-claims-py` 11 / 517 / 19 (inside senior/45, one file over mid/45) and
`subscription-billing-ts` 27 / 1,146 / 33 (above every target, even senior/75–90's 18 files). Last
problem generated with the fixed gate (senior, 50 min): 16 / 647 / 24 (files over senior/45's 8–12).
First generations with the scaled target (60 min): mid TypeScript 8 / 636 / 14 (target 8–12,
450–800) and senior Python 10 / 644 / 18 (target 10–15, 600–1,000), both valid in round 1.

The seeds above were replaced on 2026-12-11 (kanban t_b1ee4162) by problems regenerated with
`pnpm generate` (mid, 60 min, 2 bugs + 1 feature, ids kept): `expense-claims-py` 7 / 436 / 16
(63-line brief) and `subscription-billing-ts` 11 / 877 / 18 (69-line brief, lockfile added).
The descriptions in the previous paragraphs refer to the old seeds.

| Dimension | Real rounds | Ours | Gap |
|---|---|---|---|
| Structure | 3–5 **ordered stages**, later ones optional/stretch; sometimes a mid-session change request | "Fix all bugs" + "one feature", all at once | **Major**: no stages, no stretch, no change request |
| Bugs | 1 warm-up bug (AI rounds); 2–3 only in AI-free debug rounds | 2–4, count scales with difficulty | Too many for 45–60 min with a feature; difficulty knob is the wrong one |
| Codebase size | "few hundred lines"; ~500 LOC / 7 modules for 75 min; big repos are dropped as too slow to explore | Scaled by seniority × duration (§5), e.g. mid/60 = 8–12 source + test files, 450–800 LOC; config counted separately | Closed (was 10–25 files / 500–1,500 LOC fixed). The seeds were regenerated to mid/60 size |
| Core work | The feature or algorithm is the main event (Meta: 120+ lines, harder than LC medium) | Feature ≈ 15–25 min, bugs carry most of the weight | Bugs take most of the time instead of the feature |
| Optimisation / scale stage | Common (Meta phase 3, Google pilot, Bakery stage 3), checked by tiered data or "touch count" tests | None (no perf bug kind, no perf stage) | Missing |
| Ambiguity | Deliberate policy gaps that need clarifying questions or stated assumptions (Canva, Rippling, Ramp, Cerebras) | Brief must be "precise enough to implement and to be graded by tests" | Missing for mid+/senior; nobody answers clarifying questions |
| Visible tests | Failing tests **per stage**, feature included; hidden tests for edge cases | Feature has no visible test | Candidate has no progress signal on the feature |
| Seniority | Same problem across levels (Meta E4–E7); seniors judged on architecture, scope and trade-offs; juniors get tighter specs (Google pilot) | Only flips easy ↔ medium | Seniority should change ambiguity and stretch, not bug count |
| Brief | Numbered stages + "done when" + stretch + priorities + "explain what's unfinished" | Tickets + feature + constraints | Add stage order, "done when", stretch, wrap-up expectations |
| Formats | Debug+extend (most), build from scratch (Canva/Rippling/Sierra), **review a draft PR** (Sierra pilot) | Debug+extend only | Fine for v1; PR-review is a cheap later addition |
| AI mode | Chat-only (Meta, CoderPad Ask) or full agent (DoorDash) | Always `edit` | The generator should pick, or let the user choose |
| Duration | 45 / **60** / 75 (90–120 for build rounds) | default 50 | Default should be 60 |

---

## 5. Difficulty calibration: seniority × duration → expected scope

Working time ≈ duration − 10 min (orientation + wrap-up). LOC is non-blank source **and** test lines
in the starting workspace, excluding fixed config; "files" = source + test files (config, README and
data fixtures not counted). "Stage" = one numbered item in the brief with its own
"done when" and its own failing visible test(s).

| Seniority | 45 min | 60 min (default) | 75–90 min |
|---|---|---|---|
| **Junior / new grad** | 5–8 files, 250–450 LOC. Stage 1: one bug with a failing visible test. Stage 2: small, **fully specified** feature (~30–60 changed lines). No stretch. No ambiguity. | 6–10 files, 300–550 LOC. Stage 1 bug, Stage 2 feature, Stage 3 small extension (one more rule/edge case). Optional stretch. | 8–12 files, 400–700 LOC. Add a stage with a simple performance requirement. |
| **Mid** | 6–10 files, 350–600 LOC. 1 bug (visible) + feature with **1 open policy question** (stated assumption accepted). | 8–12 files, 450–800 LOC. Stage 1 bug (visible test), Stage 2 core feature (~60–120 lines), Stage 3 change request **or** scale stage, Stage 4 stretch. 1 hidden-only bug as a support ticket is optional. | 10–15 files, 600–1,000 LOC. Both change request and scale stage. |
| **Senior** | 8–12 files, 450–750 LOC. 1 cross-module bug (ticket + visible test) + feature with 2 open questions. | 10–15 files, 600–1,000 LOC. Stage 1: 1–2 bugs (one cross-module, one hidden-only as a ticket). Stage 2: core feature with **2–3 deliberate ambiguities** and a design choice (where the logic lives). Stage 3: scale/concurrency or change request. Stage 4: stretch. | 12–18 files, 800–1,300 LOC. Add a trade-off stage (e.g. idempotency, backfill, migration). |
| **Staff / lead** | Same as senior 45. | Same codebase size as senior; brief is **more PM-like** (goal + constraints, fewer criteria), or the **review-a-draft-PR** variant. | Senior 75–90 + an explicit "write down what you'd do next" deliverable. |

Rules of thumb behind the table:
- **Never more than 2 bugs in an AI round** (1 is normal). Bug *kind* variety is good; bug *count* is not
  where the difficulty should come from.
- The **core feature is the largest stage** (~40 % of working time). The candidate should reach it by
  minute ~15–20.
- **Stretch stages are expected to be left unfinished.** The brief says so, and grading must not penalise
  it (the coach's time-management score should check priorities, not completion).
- `difficulty` (easy/medium/hard) shifts the row by one level and toggles ambiguity and stretch. It does
  not add bugs.

---

## 6. Recommended brief template

```markdown
# <Product-like title>

You just joined <team> at <company-like context>. <Service> does <one sentence>. It is
<language> with <test runner>; start with `README.md` (layout, conventions, how to run).

**Time: <N> minutes.** Use the AI assistant as you would at work. Think aloud: say what you
check, why, and what you accept or reject from the assistant. You are **not expected to finish
every stage**: do them in order and stop cleanly.

`<test command>` is red on `main`: `tests/test_existing*` must stay green; `tests/stage*`
fail until the matching stage is done. More checks run when you end the session.

## Stage 1 — <ticket id>: <symptom title>          (~10 min)
> Support ticket, symptom only, with one concrete example (inputs → observed vs expected).

Done when: <observable outcome>, and a test that would have caught it is in the repo.

## Stage 2 — <feature name>                       (~20 min)
<Why the business wants it, 1–2 sentences.>
- Contract: entry point / route, inputs, outputs, error cases.
- Invariants: <the rules that must always hold, in bold>.
- Open questions: <1–3 deliberately unspecified policy points>. Decide, state your
  assumption in the code or in your summary, and test it.  ← mid+ only

Done when: <observable outcome>.

## Stage 3 — <change request | scale | edge case>  (~10 min)
<Revealed as a follow-up from PM/support. For scale: a measurable criterion, not Big-O.>

Done when: ...

## Stretch (optional)
- <one or two items>

## Constraints
- <API compatibility, no new dependencies, offline container, money/date conventions>.

## Before you end
Leave the tests green for what you finished and list what is unfinished or risky
(the debrief reads it).
```

Wording rules for the docs prompt:
- Tickets describe symptoms with an example. Never a file, function, cause or fix (same as today).
- Every stage has exactly one "Done when" line that a hidden test can check.
- Open questions are listed **as questions**. The hidden notes record the "PM answer" and the accepted
  assumptions (several may be valid), so the coach can answer "what would the PM say?" without
  leaking a fix.
- No Big-O targets in the brief. Give a measurable behaviour (e.g. "only reads the orders it
  returns", "the 50k-row file finishes in < 2 s").
- 40–80 lines total. Stage time hints are approximate, and their sum is about working time (duration − 10).

---

## 7. Changes to make in the generator (for downstream tasks)

Ordered by impact. The file references are where the change lands. None of this is implemented in this task.

1. **Introduce stages in the design** (`design.ts`, `prompts.ts` designPrompt): replace
   `bugs[] + feature` with an ordered `stages[]` (`kind: bug | feature | change_request | scale |
   stretch`, `title`, `done_when`, `est_minutes`, `visible_test: boolean`). Keep `bugs[]` (hidden: mechanism,
   hint ladder) referenced by stage id. Keep the `ProblemManifest` change backward compatible for the seeds.
2. **Cut the bug count**: **done** (t_6e9c93b0): `designIssues` accepts 1–2 bugs, different
   kinds when there are 2; `bugTarget(duration)` asks for 1 (≤ 52 min) or 2 (60+); difficulty
   no longer maps to 2/3/4 bugs.
3. **Scale the size gate with duration and seniority** (`calibration.ts`): **done** (t_22579c3b):
   `sizeTarget(seniority, duration)` from the §5 table feeds `system()`, `designPrompt`, the design
   plan check and `calibrationAdvice`; files = source + test only, total files capped separately.
   Still open: count stages (≥ 3 for 60 min) and the sum of `est_minutes` (≤ duration − 10) once
   stages exist (#1).
4. **Default duration 60** (`pipeline.ts` l.228, prompts' `?? 50`), and keep 45/75/90 as choices.
5. **Seniority drives ambiguity and stretch, not bugs** (`pipeline.ts` difficulty default,
   `designPrompt`): pass a `level: junior | mid | senior | staff` derived from `analysis.seniority`.
   Junior = fully specified, no open questions. Mid = 1 open question. Senior = 2–3 plus a design choice. Staff = PM-style brief.
   `difficulty` shifts one level.
6. **Add `open_questions` to the feature** (hidden: `[{question, pm_answer, accepted_assumptions[]}]`).
   Hidden tests must only assert behaviour that holds for **every** accepted assumption. The docs prompt
   lists the questions in the brief, and the notes carry the answers. The coach (separate task) can answer
   from `pm_answer`.
7. **Visible failing test per stage** (`referencePrompt` rules): today the feature is never in visible
   tests. Change it so each stage gets ≥ 1 visible test that fails on the starting workspace (core
   contract only), and hidden tests keep the edge cases and the policy points. Name them
   `tests/stage<N>_*.test.ts` / `tests/test_stage<N>_*.py`, plus `test_existing*` that is green at start.
   Validation then checks "each stage's visible tests fail on start and pass on reference".
8. **Add a `scale` stage kind and a `performance` bug kind** (`BUG_KINDS`): the criterion must be
   deterministic in Docker on the Pi. Use operation counting (Bakery's "touch count" pattern, an injected
   counter or spy) or a generous wall-clock bound on a generated large fixture. Never a tight timing.
9. **Add a `change_request` stage**: written as a follow-up from PM/support that modifies stage 2's rules
   (Bakery's "20 % off bread only"). The brief shows it as a later stage. A later UI task can reveal it
   only after stage 2's tests pass.
10. **Brief template** (`docsPrompt`): adopt §6. Add "you are not expected to finish", ordered stages with
    "Done when" and approximate minutes, open questions as questions, stretch, and the "Before you end:
    list what's unfinished" deliverable. Keep the current symptom-only ticket rules.
11. **Choose the agent mode** (`pipeline.ts` l.570): add an optional `agentMode` pref (`edit` default,
    `chat` = Meta/CoderPad-Ask style) and record it in the manifest. Optionally add a "guarded" flavour later
    (the agent may not point out bugs unprompted), which is the behaviour reported at Meta.
12. **Notes for the coach** (`docsPrompt` notes.md): per stage, add expected minutes, what "strong vs weak AI
    usage" looks like for *that* stage, and the canonical strong/weak prompt pair (Bakery pattern). Add
    the debrief rule that unfinished stretch stages are not penalised.
13. **Company research hook** (`analyzePrompt`): ask the model which interview format the company is known
    to run (Meta-style staged multi-file, DoorDash-style agent working session, Stripe-style
    debug/integration, Canva-style ambiguous build), but only as a hint for stage mix and agent mode. Mark it
    "unknown" unless the offer or public sources state it. (This is input for the company-research task.)
14. **Later formats (not v1)**: `review_pr`, a workspace with a colleague's draft diff to review and
    improve (Sierra pilot), and `build` (Canva/Rippling-style, mostly empty skeleton). Both fit the existing
    package layout.

---

## 8. Caveats

- Prep sites (Hello Interview, AlgoMonster, InterviewLegend, PracHub, FastPrep, Interview Cake) aggregate
  candidate reports and sell prep. Their numbers (checkpoints, LOC, pool size) are indicative. Official
  sources here are Meta's careers FAQ, Canva, DoorDash, Sierra, Cerebras, Omnea, Warp, Karat, CoderPad and
  HackerRank docs.
- Formats change quickly (Meta's AI went from chat-only to Edit-capable pads within a year). Re-check
  before relying on one company's specifics.
- Nobody publishes a complete real brief. §3 quotes the closest public material, and the
  Interview Cake problem is an imitation of the format, not a leaked question.
