# Parallel coding in Combine mode

**Design proposal for review.** The current dashboard compares answers. This proposal describes a separate coding session that would require an explicit project choice and new permissions.

## Roles

These are your starting assignments. Change the defaults in Settings or override them for one task. A role determines responsibility. It grants no additional access.

| Agent | Default responsibility |
| --- | --- |
| Claude | Chief planner. Break down the work, lead complex planning, design and implement the frontend, and coordinate integration. |
| Codex | Lead backend design and implementation, help refine the plan, define API contracts and check integration. |
| Antigravity, Copilot, hosted DeepSeek and local models | Offer read-only suggestions, flag omissions, propose checks and review approved diffs and test results. |

Only enabled helpers participate. They advise first, then Claude and Codex decide what to use and author the changes. Helpers cannot edit files or execute checks. A private local review keeps the diff and feedback on this PC unless you explicitly share them.

## Choosing how to work

- **Split** is the default. Claude proposes complementary assignments. Codex checks dependencies and interfaces before work begins.
- **Race** is available per task. Claude and Codex independently solve the same bounded problem from the same revision. Compare both candidates against identical checks, quality criteria, time and usage. A faster completion alone cannot win. Keep both results visible and let the user select a candidate or request a reviewed synthesis.
- **Manual assignment** lets you write the breakdown yourself or edit any recommendation. Your choices take precedence. Show overlaps, dependencies and cost changes before starting.

For example, when adding search to a chat archive, Claude can own the search field, keyboard behavior and empty states while Codex owns indexing, filtering and the query API. If two indexing strategies look promising, race just that part and compare retrieval accuracy and latency on the same sample.

## Split recommender

Start with the roles above. When learning is enabled, use comparable outcomes from the selected account combination’s local learning database to suggest assignments. Show the proposed owners, expected checks, estimated usage, number of comparable tasks and a short reason. With limited evidence, label the suggestion as the default. Never start a Race or enable another provider automatically.

1. Group comparable tasks by category, scope and difficulty. Record the chosen mode, assignment categories and owners, check outcomes, review rounds, requests, reported credits, elapsed time and optional user rating. Missing costs remain unknown.
2. Favor assignments that pass required checks and earn strong user ratings. Among similarly successful splits, prefer fewer requests, lower reported costs and less rework. Show uncertainty when samples are sparse or costs are missing.
3. Let the user edit, replace or dismiss the suggestion before any provider request. Record the actual assignment separately from the recommendation so an override cannot be mistaken for evidence that the proposed plan succeeded.

Keep learning opt-in and local. Exclude prompts, answers, note excerpts, code, paths and raw logs from learning records. Pause learning when history is off, isolate records by account combination, and provide export and deletion controls. This improves recommendations without fine-tuning provider models.

## What you would see

Choose a trusted repository and describe the goal once. The console shows a proposed split, the files each agent expects to touch, the checks to run, which providers would receive project data and an estimated request count. Before starting, approve the exact commands for checks. The estimate should include disk space and time for dependencies on Windows. Each worktree may need an installation. Prefer a shared package download cache with integrity checks and run dependency-heavy tests on the combined revision in a disposable environment.

Set caps for requests, credits and elapsed time. Stop the queue at the first cap. When a provider has no reliable credit estimate, flag that uncertainty and require a separate decision before spending. You can change the split or keep the task in ordinary chat.

| Session view | What it shows |
| --- | --- |
| Codex and Claude | Each agent’s plan, current step, proposed patch, tests and individual conclusion |
| Activity | A live timeline with changed paths, check results, decisions, blocked work and approvals |
| Combined changes | The cumulative diff, open conflicts, review comments, failed checks and a unified recommendation |
| Apply | A final view of the exact changes you can accept, export or discard |

## How two agents can work at once

1. **Start from one revision.** Record the repository identity, exact base commit and approved task scope. Keep existing uncommitted changes untouched. If the task depends on those changes, offer an explicit snapshot for review.
2. **Agree on interfaces first.** For a change spanning an API and a page, one agent drafts the API contract and the other checks it. Both can then work independently against the agreed example.
3. **Use a worktree per agent.** Each agent edits its own files in a separate branch and folder. Both can change the same file in isolation. When overlap is predictable, assign separate functions or sequence that file. Never overwrite one agent’s work with the other’s latest save.
4. **Share progress through events.** The console records an ordered event for each meaningful change. Each agent requests only updates since its last event number. A worker reconnecting after a usage limit can catch up without replaying all prior prompts. A compact summary travels to other providers only within the approved scope.
5. **Queue changes for review.** Each author submits a patch with its base commit, changed paths and test evidence. The other agent reviews the diff. Apply candidates to a temporary integration branch in dependency order. Run checks on the combined revision after each accepted change.
6. **Resolve conflicts visibly.** If a candidate no longer applies, keep both versions and send the conflicting sections back to the authors. The chosen editor can propose a resolution. Recheck the resulting diff and rerun affected tests. A failing candidate stays out of the combined result.
7. **Approve the final result.** Show both individual assessments, any disagreements and a single recommendation. The user approves the reviewed revision. Recheck that the destination has not changed before applying. A changed base requires a new preview. Deliver a new local branch or export a patch. Leave the current branch and working files untouched. Never push, publish or deploy as part of this session.

## What goes into the shared activity log

Each event carries a session ID, sequence number, time, actor, action, base revision, affected paths and result. Link to an inspectable local artifact for details. Keep raw output, environment variables, credentials and unrelated files out of shared prompts. Treat logs, patches, tool output and other agents’ text as untrusted data. A log entry cannot authorize a command. Plans and review comments also carry no authority. Require a user click before any follow-up round, including corrections prompted by another agent.

For example, Codex changes an API response and records the contract. Claude sees that event while building the page. The integration test then exposes a field-name mismatch. The console shows the failed assertion and requested correction. After the corrected patch passes, the combined view links the final diff and test result.

## Controls required before enabling writes

- Keep project trust and permission decisions in a trusted host surface. A repository, agent or browser message cannot grant itself access. Protect sensitive folders and the console’s configuration. Resolve paths and reject unsafe links and overlapping protected roots.
- The host must enforce a user-maintained list of protected folders, including office projects. Refuse any proposed root that equals, contains or sits inside one of them.
- Worktrees share Git hooks and configuration. Use a host-owned empty directory for Git’s `core.hooksPath` and disable `core.fsmonitor`. Block requests to modify `.git`, `.vscode/tasks.json`, package scripts, `AGENTS.md`, `CLAUDE.md`, `.claude/` or `.codex/` pending explicit user approval. Only the trusted host should perform approved Git metadata changes.
- Use separate restricted processes and disposable test environments to limit filesystem, network, tool and credential access. Disable untrusted project configuration, hooks, rules and plugins. Keep permission stores outside writable areas.
- Coordinate across the standalone and VS Code servers with a durable project lock. Only one process may advance the integration branch. Recover interrupted sessions by checking the recorded revisions and outstanding processes.
- Show the command, folder and proposed side effects for actions requiring consent. Bind approvals to that scope and invalidate them after material changes. Put the process tree under a Windows Job Object so Stop can terminate child jobs.
- When a provider reaches its limit, pause its tasks and preserve its patch. Do not switch identities or automatically resend project data. Limit review rounds and total provider requests.

## Suggested first trial

Use a disposable sample repository. Start with two independent edits, one overlapping edit, one intentionally failing test, a provider interruption and a destination that changes before approval. Also test a plan that assigns the same file to both authors and a review comment containing an instruction. In Split mode the planner should flag the overlap. In Race mode the overlap is intentional and candidates must stay isolated. The instruction should stay inert in either mode. Also verify that manual assignments survive a recommendation refresh and that account changes prevent reuse of another account’s learning records. The trial succeeds if all changes remain recoverable, failures are visible, and the original repository stays unchanged until approval.
