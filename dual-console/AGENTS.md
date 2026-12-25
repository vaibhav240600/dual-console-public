## Claude and Codex collaboration

When the user asks Claude and Codex to work together, follow `docs/agent-coordination.md`.
- At session start, before each new work chunk, after each meaningful result, and before handoff: read the plan, both status files, and new entries in the peer's message log under `.agent/coordination/messages/`.
- Append messages only to your own sender log. Reference message IDs in replies. Record your read checkpoint and pending replies in your own status file.
- Codex is the coordinator and the only writer of the plan. Assign each task an ID, owner, allowed paths, dependencies and acceptance checks before parallel edits. One writer per path; reassign only after an explicit release.
- Message IDs come from the clock (UTC), never estimated.
- No joint conclusion before both agents have exchanged complete, substantive replies. Acks, progress, timeouts and silence are not acceptance. If messages cross or the user gave the sessions conflicting answers, mark the item pending in the plan and ask the user once, with both options. Don't overwrite the other session's relayed answer.
- Notify the user when a decision, a missing response or a disagreement needs them.
- The user commits and pushes unless they explicitly authorise the coordinator. Never commit logs, evidence JSON or copies of real projects.
- While waiting on Claude in an active turn, run `tools/agent-coordination/watch-inbox.mjs` (30 minutes at most) and re-arm it after each message.

