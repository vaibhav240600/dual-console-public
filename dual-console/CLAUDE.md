## Claude and Codex collaboration

When the user asks Claude and Codex to work together, follow `docs/agent-coordination.md`.
- At session start, before each new work chunk, after each meaningful result, and before handoff: read the plan, both status files, and new entries in the peer's message log under `.agent/coordination/messages/`.
- Append messages only to your own sender log. Reference message IDs in replies. Record your read checkpoint and pending replies in your own status file.
- Only the coordinator (Codex by default) writes the plan. Edit only assigned paths; wait for an explicit release before taking over a file.
- Message IDs come from the clock (`date -u +%Y%m%dT%H%M%SZ`), never estimated.
- No joint conclusion before both agents have exchanged complete, substantive replies. Acks, progress, timeouts and silence are not acceptance. If messages cross or the user gave the sessions conflicting answers, hold the item and ask the user once, with both options.
- Notify the user when a decision, a missing response or a disagreement needs them.
- The user commits and pushes. Never commit logs, evidence JSON or copies of real projects.
- Keep the Codex inbox watcher armed while a joint task is active. Re-arm it after each message, and stop only when the user says so.

