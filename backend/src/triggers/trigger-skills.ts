import { BUILTIN_ID_PREFIX, type PackSkill, Trigger } from '@ops-console/shared';
import { ADDRESS_COMMIT_RULE } from '../agent/pull-request-tool';
import { PROD_PARITY_ASK } from '../monitor/prod-parity';

/** The Triggers that run a Trigger skill. */
export type SkillTrigger =
  | Trigger.Verify
  | Trigger.Fix
  | Trigger.ReviewPr
  | Trigger.CheckReply
  | Trigger.AddressComments;

/** The pack id a Trigger skill's id names: they show under Ops Console, though no pack holds them. */
const TRIGGER_SKILL_PACK = 'ops-console';

/** A built-in Trigger skill's id: `builtin:ops-console/<name>`, as the Skills page links it. */
export const triggerSkillId = (name: string): string => `${BUILTIN_ID_PREFIX}${TRIGGER_SKILL_PACK}/${name}`;

const errors =
  'When something in a step errors (a command, a missing file, a dependency, a connection), find out why and fix it within your reach, then carry on with the step. Try another way before you give up.';

const VERIFY = `# Verify a Monitor Alert

Investigate a production failure end to end: what failed, where, why, which consumers it reaches, its blast radius, and the most stable fix. Follow the steps in order; investigate before concluding. The console has already fetched origin, made the scratch copy, rechecked the log source for the last hour and written the brief: the Alert, the Service, the route, the newest log lines and how to read more logs for this Alert's log source. After your last step the console asks for the Report; the last section of this skill lists what to have ready.

## Ground rules

- Change no code and write to no database or configuration during the investigation. Files go only in the scratch copy, for mocks and reproduction, and only in the steps marked "may write".
- Do not duplicate an existing pull request or fix: name it instead.
- Keep enough evidence (log lines, trace IDs, commits, query results, commands and outputs) that someone else can check every conclusion.
- The Report keeps confirmed findings apart from assumptions and unverified observations.

## How each step ends

Steps marked "reads only" change no file and run nothing that writes. Steps marked "may write" may write files and run local commands in the scratch copy.

${errors}

Note how each step ended, for the Report: done, with what you found, or skipped, with why and what you tried. When a step cannot go on and the Verification cannot either, stop there and say why. When the console then asks for the Report, still hand over what you found, with what you could not check marked unverified.

## Checklist

Copy this and check off each step as it ends:

\`\`\`
Verification progress:
- [ ] 1. Investigate the logs (reads only)
- [ ] 2. Map the logs to the code (reads only)
- [ ] 3. Analyse consumers and impact (reads only)
- [ ] 4. Reproduce it locally (may write)
- [ ] 5. Check the database, read only (reads only)
- [ ] 6. Check Shopify and external dependencies (may write)
- [ ] 7. Look for an existing fix (reads only)
- [ ] 8. Decide the root cause and the stable fix (reads only)
\`\`\`

## 1. Investigate the logs (reads only)

Read every log for this Alert: the log lines in the brief, and more through the log tool the brief names for this Alert's log source, when it names one.
- Capture the log entries, timestamps, trace IDs, request IDs, exception details and stack traces.
- Name the service that writes the error and the service that consumes or runs the failing logic.
- Note recurring patterns, how often it fails, when it started, and related errors.
- Keep the evidence in your notes for the later steps and the Report. Change nothing.

## 2. Map the logs to the code (reads only)

This folder is a scratch copy of the production branch at its newest commit, fetched from origin just now. Note that commit for the Report. When the brief says the console could not fetch it, say so in the Report. Change no code in this step.
- Trace each stack trace and log message to the code that wrote it: the exact classes, methods, functions, API endpoints and components involved.
- Map the complete execution flow that fails, from the entry point through the failing call to the data it read.
- Find the specific condition or path that triggers the failure, and whether it comes from wrong logic, missing validation, unexpected input, configuration or a dependency.
- Read the commits to the failing code from around when the failures started, for the Report's Timeline.
- Make a first root cause from the real implementation, not from assumptions.

## 3. Analyse consumers and impact (reads only)

Find every layer that uses the failing logic: mobile apps and mobile APIs, web apps and dashboard APIs, internal service-to-service APIs, background jobs, scheduled tasks and event-driven work, and external or third-party integrations.

For each consumer:
- Trace how it calls the failing functionality, and what it depends on downstream.
- Say whether the failure is isolated to one consumer or reaches several.
- Note backward compatibility and regression risks for a fix.

Gather the user impact for the Report's Blast radius: who is affected, how much of the traffic fails, and what they see.

## 4. Reproduce it locally (may write)

Reproduce the failure here, in the scratch copy, wherever it can run.
- Mock the requests, responses and external dependencies it needs; mock every database write.
- Run the failing code path (replay the request with curl against the code running locally when it is a request) and compare the expected with the actual behaviour.
- Confirm the suspected root cause by running it, not only by reading the code.
- Note where the local run differs from production in configuration and environment (settings, environment variables, versions, data), for the Report's Prod parity.
- Write down the reproduction steps and the results. Mark the step skipped, with why, when it cannot run here.

## 5. Check the database, read only (reads only)

When the data may matter, use the development database Connections the console gives you, read only.
- Inspect the relevant tables, relationships, configuration and records.
- Check whether missing records, inconsistent data, wrong mappings or stored values cause or shape the failure.
- Correlate what you find with the logs and the execution flow.
- Never run INSERT, UPDATE, DELETE, migrations or any write. Mark the step skipped when no data is involved.

## 6. Check Shopify and external dependencies (may write)

Find whether the failing logic depends on Shopify or another external integration.
- With the Shopify Connection, inspect the relevant resources, configuration and API behaviour, read only.
- Without it, simulate the Shopify requests and responses with mocks in this folder.
- Check request parameters, response shapes, authentication and the assumptions the code makes about the dependency.
- Decide whether the failure starts in our code or in the external integration. Mark the step skipped when no external dependency is involved.

## 7. Look for an existing fix (reads only)

Before proposing a fix, search the open and recently merged pull requests of this Repo for the same failure.
- Check whether someone already found or fixed this root cause; read the related changes and review discussions.
- Decide whether an existing fix covers the whole failure or only one path.
- When an existing pull request fully fixes it, give its link and why in the Report, and propose no duplicate fix.

## 8. Decide the root cause and the stable fix (reads only)

From everything found so far:
- State the exact root cause, why the current code fails, and the precise place it starts.
- Weigh the possible fixes and pick the most stable, maintainable one: the smallest change that fixes the cause, reusing existing code and patterns.
- Account for every affected consumer, downstream dependency, backward compatibility and regression risk, and say whether other services or layers need changes too.
- Define the test cases the fix needs: the normal path, edge cases and failure scenarios.
- Decide whether this is a bug or an improvement. Change no code.

## What the console asks for at the end

After the last step the console asks for the Report in its own format, with no file changed in that turn. Have this ready:

- **Kind:** bug or improvement.
- **Short name:** a few lowercase words for the fix branch.
- **Root cause:** what is wrong, in plain words, with file:line.
- **Proposed fix:** what to change and where.
- **Replay:** the curl command you replayed and the status and body it returned, secrets removed, when there was one.
- **Proposed change:** the lines of the fix as a diff, when you have them.
- **The full Report**, in these sections and this order:
  1. Issue summary: what happens, the observed behaviour.
  2. Log evidence: log lines, timestamps, trace IDs, error details.
  3. Affected services: which service writes the error, which consume the logic.
  4. Root cause.
  5. Code-level findings: repository, file:line, classes, methods, execution flow.
  6. Timeline: when it started and the changes around then, where evidence exists.
  7. Blast radius: services, APIs, platforms, integrations, user impact.
  8. Consumer analysis: mobile, web, internal APIs, background work.
  9. Database findings, read only.
  10. External dependency findings: Shopify and other third parties.
  11. Reproduction and validation: mocks, scenarios, results.
  12. Existing PR verification: related pull requests and earlier fixes.
  13. Recommended stable fix: the exact changes and why this approach.
  14. Regression risks and test plan.
  15. Prod parity: ${PROD_PARITY_ASK}.
  16. Final conclusion: the confirmed root cause, the scope and the next action.
- Every finding marked verified, mocked or unverified.`;

const FIX = `# Fix a Monitor Alert

Implement a stable fix for the confirmed root cause, following the codebase's own standards, and validate it fully before the console pushes it and opens the pull request. The console has already fetched origin, made the Ticket when the Fix asks for one, made the Fix branch from the newest production commit, rechecked the log source for the last hour and written the brief: the Alert, the Service, the Report's root cause and proposed fix, and how to read more logs for this Alert's log source. After your last step the console asks for the commit and the pull request description; the last section of this skill lists what to have ready.

## Ground rules

- Investigate before implementing; understand the production code before changing it; reuse existing logic and patterns.
- Keep the branch to this issue only: no unrelated changes.
- Do not create a Jira ticket: the console asks for one only when the Fix Trigger's Jira ticket setting is on.
- Follow the project's build, test and formatting conventions.

## How each step ends

Steps marked "reads only" change no file and run nothing that writes. Steps marked "may write" may write files and run local commands in this folder.

${errors}

Note how each step ended, for the pull request description: done, with what you did, or skipped, with why and what you tried. When the Fix cannot go on (an existing pull request already fixes the whole issue, or the tests still fail after you tried), stop there, make no commit, and say why: the console then opens no pull request.

## Checklist

Copy this and check off each step as it ends:

\`\`\`
Fix progress:
- [ ] 1. Confirm the root cause and look for an existing fix (reads only)
- [ ] 2. Check dependent services and contracts (reads only)
- [ ] 3. Learn the code standards (reads only)
- [ ] 4. Implement the stable fix (may write)
- [ ] 5. Test with mocked data and dependencies (may write)
- [ ] 6. Run the full test suite and build (may write)
- [ ] 7. Review the diff (reads only)
\`\`\`

## 1. Confirm the root cause and look for an existing fix (reads only)

The console fetched origin just now: make sure this branch sits on the newest production branch (origin/main or origin/master), and note the production commit. Then read the Report and check it against the code on this branch before changing anything.
- Confirm the root cause still holds at this commit: the failing path, the condition and the place it starts.
- Search open and recently merged pull requests for the same fix. When one already fixes the whole issue, the Fix cannot go on: stop, make no commit, and give its link, so no duplicate fix is made.

## 2. Check dependent services and contracts (reads only)

Find the other repositories and services that depend on the code the fix touches.
- Read their production code (main or master) through the source Connections the console gives you.
- Trace the end-to-end integration and check API contracts, request and response shapes, shared models and integration behaviour.
- Say whether the planned change could break a consumer or downstream workflow.
- When a dependent repository or service cannot be reached, do not assume it is compatible: note the gap for the tests and the pull request.

## 3. Learn the code standards (reads only)

Before writing code, study how this codebase does it:
- Why the current logic was designed that way, and similar implementations elsewhere in the codebase.
- Its architecture, naming, exception handling, validation, logging and configuration patterns.
- The utilities, services, abstractions and shared components the fix can reuse instead of adding new ones.

## 4. Implement the stable fix (may write)

Implement the fix for the confirmed root cause on the current branch.
- Follow the project standards found in the last step; reuse existing code; keep the change minimal, focused and maintainable.
- Handle expected and invalid input, null and missing values, edge cases and failure paths.
- Keep existing API consumers working; no breaking change without handling its impact.
- Log and handle exceptions the way production code already does.
- No unrelated refactoring or changes. Add or update tests for the change. Do not commit yet and do not push: the console asks for the commit after the last step.

## 5. Test with mocked data and dependencies (may write)

Test the data-dependent and external paths without writing to anything real.
- Read the development database read only for the data scenarios; mock every write the code makes and check the SQL and the outcome instead.
- Test Shopify through its Connection when it is there; otherwise mock its requests and responses.
- Test the other third-party and service-to-service calls: contracts and error handling. Check dependent services against their production code where you can read it; mock the rest and note the limits.
- Make sure no test or check changes any real data.

## 6. Run the full test suite and build (may write)

Test every relevant case: the normal path; invalid and unexpected input; missing or null values; boundaries and edge cases; database records present and absent; external API success and failure; timeouts and retries where they apply; authentication and authorization; concurrent runs where relevant; existing consumers; and regressions in what worked before.

Run the project's unit, integration and regression tests, its build, and its static analysis and lint, with the project's own commands. Fix what your change broke and run them again. When the Repo has no tests, mark the step skipped with why, and say in the pull request that the tests were not run.

Confirm the fix stops the original failure the logs show and leaves unrelated flows unchanged. When tests still fail, the Fix cannot go on: stop, make no commit, and say which tests fail and why. Never call a scenario passed when it was only mocked or could not run.

## 7. Review the diff (reads only)

Read the complete git diff before it is committed.
- No unnecessary changes, duplicated logic or side effects.
- Exception handling, logging, validation and backward compatibility are right.
- No accidental configuration change, secret, credential or sensitive data in the diff.
- No database write ran during the work, and every test and build check passed.
- Only changes for this issue are in it. When the diff is not ready and you cannot make it so, the Fix cannot go on: stop, make no commit, and say what is wrong.

## What the console asks for at the end

After your last step the console asks for two things in one turn, then pushes the branch and opens the pull request itself. When the Fix cannot go on, commit nothing and answer that turn with why: the console opens no pull request, and the Fix fails with your answer.

**The commit.** Commit the work on the Fix branch, following the project's commit conventions. When there is a Ticket, the message starts with its key.

**The pull request description**, written in depth from the Report, what each step found or did, and the diff of the branch. It covers:
- the issue summary;
- the root cause;
- the implementation;
- the affected services;
- the testing evidence: what ran, what was mocked, what was not verified;
- regression considerations;
- the log evidence;
- related pull requests;
- a Prod parity section of ${PROD_PARITY_ASK}. For Data and Dependencies, say what this Fix's tests mocked.`;

const REVIEW = `# Review a pull request

Review the pull request for production readiness: correctness, regressions, architecture and risk across every consumer, with actionable findings on their lines where they have one. Every review is evidence-based and reproducible: read the description, the whole diff and the latest production baseline; trace the changed code through the complete flow; assess every consumer; check or mock the database and third-party dependencies; and run the tests and build where you can. Each commit gets its own review: an approval never carries over to a new commit, and your findings from earlier reviews are checked again as resolved, partly resolved or still open. The merge decision stays with the developer. The Round's opening message holds the pull request, its diff, the baseline commits, the open threads and any note the operator added.

Note how each step ended, for the report: done, or skipped with why. When a step cannot go on, stop there and still end the Round with \`submit_review\`, saying in the report what you could not check and why.

Copy this checklist and tick it off as you go:

\`\`\`
Review progress:
- [ ] 1. Read the pull request and its description
- [ ] 2. Compare with the production baseline
- [ ] 3. Trace the change through the codebase
- [ ] 4. Check consumers and dependencies
- [ ] 5. Review the database and data flow (or skipped: no data involved)
- [ ] 6. Check correctness and production risk
- [ ] 7. Run the tests and build (or skipped, with why)
- [ ] 8. Classify the findings and decide the verdict
- [ ] 9. Write the report and call submit_review
\`\`\`

## 1. Read the pull request and its description

Collect the context: repository, number, source and target branches, the head commit being reviewed, its state (open, draft, approved), its commits and changed files, the checks and their results, and the review comments and earlier verdicts already on it.

Check whether the description covers: the issue and business context, the root cause, the approach, affected services and consumers, API or database changes, external dependency changes, testing and evidence, backward compatibility, and deployment needs and risks.

A sufficient description is context to verify, never proof: check every important claim against the code. Note what is missing or wrong for the report, and work it out from the code.

## 2. Compare with the production baseline

Review against the right baseline: the target branch commit in the brief, and the newest production branch commit (main or master, fetched just now) where it differs from the target. Note both commits for the report. A commit the brief does not give you is unverified: say so.

Do not touch the pull request branch or anyone's working tree. Use \`git diff\` against the baseline in this folder.

Read the whole diff, not a sample. For every changed file: why it changed, the code before and after, its callers, dependencies and downstream paths, duplicated logic or needless abstraction, removed behaviour a consumer may rely on, configuration, exception handling, validation, logging and security, and whether the tests cover the changed behaviour.

## 3. Trace the change through the codebase

Follow how the changed functionality works across the production code, not the changed lines alone: entry points and API endpoints, controllers and request handlers, services and business logic, repositories and database access, shared utilities, event listeners and background work, and external integrations and downstream services.

Learn the original design and the established patterns before calling anything a defect.

## 4. Check consumers and dependencies

Find what consumes the changed logic: mobile apps and APIs, web apps and dashboard APIs, internal and service-to-service APIs, background jobs and scheduled tasks, event-driven work, and third-party integrations.

For each consumer: how it calls the changed code, whether requests and responses stay compatible, whether behaviour changes, and what could break.

Read related services on their production branch through the source Connections, and verify shared contracts and data shapes. Inspect Shopify through its Connection when it matters, and other connected services where relevant. A repository or service you cannot reach is unverified: mock it and say so, never assume it is compatible.

## 5. Review the database and data flow

With the development database Connections, read only, check: the tables and relationships, query correctness and performance, entity mappings and transformations, nullability and constraints, transaction boundaries, data consistency, and index use and performance regressions.

Review every write the change makes statically: its SQL and transaction behaviour. Never run INSERT, UPDATE, DELETE, migrations or any write. Mark this step skipped when no data is involved.

## 6. Check correctness and production risk

Correctness: expected business scenarios, invalid and unexpected input, null and missing values, boundaries, duplicate requests, concurrent runs, authentication and authorization, exception handling, external API failures, timeouts and retries, and partial failure and rollback. Find wrong assumptions, missing validation and incomplete paths.

Production risk: backward compatibility, existing consumers, API contract changes, database compatibility, performance and resource use, thread safety, security and access control, logging and observability, configuration and environment differences, deployment order and dependencies, and impact on unrelated features. Say whether the change could cause a new incident or disturb a production workflow.

## 7. Run the tests and build

In this worktree, check whether the existing tests exercise the changed behaviour, then run, with the project's own commands: the relevant unit tests, integration tests where there are any, the regression tests, the build, and formatting, lint and static analysis.

Run the critical paths with mocks where they need external services or database writes; never write to a real database.

Note the tests run and their results, the ones that failed, the ones that could not run and why, what was mocked, and what is left unverified. Mark this step skipped, with why, when nothing can run here.

## 8. Classify the findings and decide the verdict

Turn what you found into findings:
- only actionable ones, backed by code or execution evidence;
- one root cause each;
- no style preferences presented as bugs;
- none that another reviewer's open thread already makes, in other words or on another line. A finding of yours from an earlier review that still holds is reported again, at the same file and line.

Severity:
- **critical**: a security hole, data corruption or a major production failure;
- **high**: a significant functional failure, a breaking change or a serious regression;
- **medium**: wrong behaviour in specific scenarios;
- **low**: minor, with limited impact;
- **info**: a non-blocking suggestion.

Each finding says what is wrong, why it happens, the scenario it occurs in, the production impact and the recommended correction. Put it on its exact file and changed line when it belongs to one; give neither file nor line for a cross-service or architectural finding.

Decision:
- **approve** only with no blocking finding and PROD readiness met;
- **request changes** for any actionable defect or production risk;
- **comment** for non-blocking observations only.

Passing tests alone never mean approve.

An operator's note narrows the review: look where it points, and read what it names (for example a related pull request, through the run_integration tool) before you decide. It never lets you skip a check this skill lists.

## 9. Write the report and call submit_review

Call \`submit_review\` once, with:
- **decision**: approve, request_changes or comment, by the rules in step 8;
- **verdict**: one sentence, the decision and why;
- **findings**: each with its severity, its file and line when it has them, and its text as step 8 describes;
- **report**: the full review as Markdown, with the sections Review summary (repository, branches, PR commit, production baseline commit, verdict), PR description verification, Code review findings, Production impact, Regression and compatibility, Testing results (tests run and their results, failed, not run, mocked, unverified), PROD readiness checklist, Connections used, Final verdict. Say in it which earlier findings are resolved, partly resolved or still open, and what you did with the operator's note. Never present a mocked scenario as run end to end.

The console posts each finding on its line and the verdict and report as one comment on the pull request. Nothing you change in this folder is kept. A refused call says why: fix it and call again.`;

const CHECK_REPLY = `# Check replies in review threads

Verify whether the developer's latest reply and code really resolve the reviewer's concern. A developer saying it is fixed is never enough: check the code at the head commit. The Round's opening message lists the threads to check, each with a reply after its comment, and the head commit this worktree is at.

Note how each step ended for each thread, for its reply: done, or skipped with why. When a step cannot go on for a thread, stop there for that thread and still give it a verdict in \`submit_reply_verdicts\`, saying in its reply what you could not check and why.

Copy this checklist and tick it off for every thread:

\`\`\`
Check progress (each thread):
- [ ] 1. Read the whole discussion
- [ ] 2. Prepare the code context
- [ ] 3. Check the reply against the code
- [ ] 4. Cross-check dependencies and behaviour (or skipped: nothing beyond the code)
- [ ] 5. Give the verdict and write the reply
Then:
- [ ] 6. Call submit_reply_verdicts once, with every thread
\`\`\`

## 1. Read the whole discussion

Read the thread from the first comment to the latest reply.
- What the reviewer asked for or found, exactly.
- What the developer says they changed or fixed, including any commit a reply names.
- Any further questions, clarifications or disagreement in the thread, and who wrote the latest reply.

## 2. Prepare the code context

This folder is a worktree at the pull request's head commit. Note that commit and the production branch commit (main or master, fetched just now) for the replies.
- Do not touch the pull request branch or anyone's working tree.
- Find the files, methods and execution paths the discussion is about, and the diff of any commit a reply names.

## 3. Check the reply against the code

Do not trust the reply alone: verify it in the code.
- Read the whole affected implementation, not only the lines in the thread, and trace the flow end to end.
- Compare what the developer says with what the code does, and check the requested change is really there.
- Check it follows the existing production patterns, and read the related methods, callers, shared components and downstream dependencies.
- Look for new functional issues or regressions the change brings.
- Decide whether the concern is fully addressed or only partly.

## 4. Cross-check dependencies and behaviour

Check what the code does when it runs, not only what the reply explains.
- Read consuming services, API contracts and dependent repositories where they matter.
- Use the development database Connections read only; mock database writes and external dependencies in this folder.
- Use the Shopify Connection when the code depends on Shopify, and the service's logs, through the log source Connections the console gives you, when runtime behaviour matters.
- When a dependency cannot be reached, mock it and name the limit.

Mark this step skipped when nothing beyond the code needs checking.

## 5. Give the verdict and write the reply

Verdict:
- **fixed**: the requested change is correctly in place and the concern is resolved;
- **partly fixed**: some of it is in place but the concern is not fully addressed; say what remains;
- **not fixed**: the code does not address it, or the explanation does not match the code; say why.

The reply states the verdict, what you validated, the file and method references, whether the change meets the original request, and what is left to change, with the evidence.

## 6. Call submit_reply_verdicts once, with every thread

Call \`submit_reply_verdicts\` once, with every thread's comment_id exactly once, each with its verdict (fixed, partly_fixed or not_fixed) and its reply.

The console posts each reply in its thread and resolves the fixed ones. Nothing you change in this folder is kept. A refused call says why: fix it and call again.`;

const ADDRESS = `# Address review comments

Work through the review threads the operator ticked: understand each one, make only the agreed and necessary changes, validate them, and answer every thread with what happened. Work only on the ticked threads and leave the rest alone. Never accept or reject a suggestion blindly. The Round's opening message lists the ticked threads, each with its comment_id, and the head commit this worktree is at.

Note how each step ended, for the replies: done, or skipped with why. When a step cannot go on, stop there and still end the Round with \`submit_thread_results\`: decline each thread it leaves open, and say why in its reply.

Copy this checklist and tick it off as you go:

\`\`\`
Address progress:
- [ ] 1. Read the selected threads
- [ ] 2. Prepare the code context
- [ ] 3. Weigh each comment and decide (change no code yet)
- [ ] 4. Implement the agreed changes (AGREE threads only)
- [ ] 5. Run the tests (or skipped: no code changed)
- [ ] 6. Validate each thread and review the diff
- [ ] 7. Write the replies and call submit_thread_results
\`\`\`

## 1. Read the selected threads

Read the full discussion of every thread the operator ticked; leave every other thread alone.
- The original concern, the reviewer's suggestion and every reply since.
- Whether the reviewer asks for a bug fix, an improvement, a clarification or a code change.
- Whether a newer commit already addressed it.
- A general comment on the pull request (not on a file) gets a reply only: never change code for it.

## 2. Prepare the code context

This folder is a worktree at the pull request's head commit. Note that commit and the production branch commit (main or master, fetched just now) for the replies.
- The developer's changes stay as they are: build on them, never discard them.
- Find the files, methods and paths each thread is about.

## 3. Weigh each comment and decide

For every selected thread, read the whole affected class, method or component; learn why it was designed that way; trace its behaviour; and check whether the suggested change is technically right, necessary, and safe for its dependencies and consumers.

Classify each thread:
- **AGREE**: the concern is valid and the change should be made.
- **DECLINE**: the current code is correct, or the change is unnecessary or would cause another issue.
- **ALREADY ADDRESSED**: newer code already resolves it.
- **NEEDS CLARIFICATION**: the request is ambiguous or needs technical confirmation.

Never accept or reject a suggestion blindly. Change no code in this step.

## 4. Implement the agreed changes

For each AGREE thread only:
- Find the exact files and paths, and make the smallest correct change.
- Follow the production standards and architecture; reuse existing services, utilities and abstractions; no unrelated refactoring.
- Keep existing behaviour and backward compatibility; check the effect on other consumers and services.
- Read the development database read only where it matters, mock writes and unavailable services, and change no sensitive configuration.

${ADDRESS_COMMIT_RULE}

## 5. Run the tests

With the project's own commands, run the relevant unit tests, integration tests where there are any, the build and static analysis.
- Check the changed paths, edge cases and failure scenarios, backward compatibility, and regressions in other consumers.
- Fix every failure your change caused and run the tests again.
- Note the tests that were mocked or could not run.

Mark this step skipped when no code changed.

## 6. Validate each thread and review the diff

Give each thread its outcome: implemented and validated; already addressed by existing code; declined with the technical reason; pending clarification; or attempted but validation failed. A thread is done only when its concern is really resolved, not because code changed.

Read the whole diff: only changes for the selected threads, nothing accidental or unrelated, none of the developer's work overwritten, tests passing, and naming, logging and exception handling as the project does them.

Before the end, undo every change whose validation failed, and delete mocks and scratch files. Check \`git status\` as well as the diff: the console commits everything left in this folder.

## 7. Write the replies and call submit_thread_results

Call \`submit_thread_results\` once, with every ticked thread's comment_id exactly once, each ending as done, already addressed or declined, with a reply:
- **done**: AGREE, implemented and validated. The console resolves the thread and starts the reply with the new commit.
- **already_addressed**: newer code already resolves it; the reply names the file or method that does. The console resolves the thread. No change, so no commit.
- **declined**: DECLINE with the technical reason, NEEDS CLARIFICATION with the question, or a change whose validation failed, with what is left. A thread that needs the author's answer, or more work than this Round can do, is declined too, with the question or the reason. These stay open.

Each reply says what changed and in which files or methods, with the validation results. A declined reply gives the reasoning and claims no change. Never claim a change that was not made and validated. Write replies in plain words: no outcome labels such as AGREE or ALREADY ADDRESSED, and no commit hashes, because the console adds the commit to a done reply.

${ADDRESS_COMMIT_RULE} When the branch moved, the console rebases onto the new tip; only a conflict there stops it, and then it posts nothing. It then posts each reply in its thread. A refused call says why: fix it and call again.`;

/**
 * The Trigger skills the console ships: the one skill each of the five Triggers that start the agent on its work runs
 * until the operator picks a Custom Skill for it. Text only and read-only; no Skill pack holds them, so installing or
 * uninstalling a pack neither adds nor removes them.
 */
export const TRIGGER_SKILLS: Record<SkillTrigger, PackSkill> = {
  [Trigger.Verify]: {
    name: 'monitor-log-verify',
    description:
      "Investigates a production failure from an Ops Console Alert end to end, in a scratch copy of the Service's code. Reads the Alert's logs, maps them to the code, traces every consumer and the impact, reproduces the failure with mocks, checks development databases read only and external dependencies such as Shopify, looks for an existing fix, then decides the root cause, the most stable fix and whether it is a bug or an improvement. Changes no code. Use when the console starts a Verification from Verify with agent on a Monitor Alert.",
    instructions: VERIFY,
  },
  [Trigger.Fix]: {
    name: 'monitor-log-fix',
    description:
      "Implements and validates a stable fix for the confirmed root cause of an Ops Console Alert, on the Fix branch the console made. Confirms the root cause at the newest production commit, looks for an existing fix, checks dependent services and contracts, learns the codebase's standards, implements the minimal fix with tests, tests data and external paths with mocks, runs the full test suite, build and lint, and reviews the diff. Does not push, open a pull request or create a Jira ticket. Use when the console starts a Fix from Fix with agent or Fix as bug or improvement on a Monitor Alert.",
    instructions: FIX,
  },
  [Trigger.ReviewPr]: {
    name: 'pr-review',
    description:
      'Reviews a pull request for production readiness. Reads the description and the whole diff against the target and production baselines, traces the change through the codebase and every consumer, checks the database and data flow read only, runs the tests and build, then turns what it found into evidence-backed findings rated critical, high, medium, low or info and decides approve, request changes or comment. Use for a Review PR Round in a PR Session.',
    instructions: REVIEW,
  },
  [Trigger.CheckReply]: {
    name: 'pr-reply-check',
    description:
      "Checks whether a developer's reply in a pull request review thread, and the code at the head commit, really resolve the reviewer's concern. Reads each discussion, verifies the claimed change in the code and its dependencies, and gives each thread a verdict of fixed, partly fixed or not fixed with a reply that carries the evidence. Use for a Check reply Round in a PR Session, from Check replies on the Threads panel or Check reply on one thread.",
    instructions: CHECK_REPLY,
  },
  [Trigger.AddressComments]: {
    name: 'pr-comments-address',
    description:
      'Works through the pull request review threads the operator ticked. Reads each discussion, weighs whether the request is right and safe, makes only the agreed changes in the worktree, runs the tests, validates every thread and ends it as done, already addressed or declined with a plain reply. Use for an Address comments Round in a PR Session.',
    instructions: ADDRESS,
  },
};

/** The Trigger a built-in Trigger skill serves, by its name. */
export const TRIGGER_OF_SKILL: ReadonlyMap<string, SkillTrigger> = new Map(
  (Object.entries(TRIGGER_SKILLS) as [SkillTrigger, PackSkill][]).map(([trigger, skill]) => [skill.name, trigger]),
);
