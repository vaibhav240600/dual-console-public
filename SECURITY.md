# Security and privacy

Dual Console runs AI tools on your own computer, with your own accounts. This page lists what protects them. The local server and provider setup were reviewed on 18 December 2026; later features are not covered by that review.

## Local server

- **Loopback only:** the dashboard server listens on `127.0.0.1`, never on your network.
- **Private key per start:** every start creates a random key. It travels only in the address's `#` fragment, never in the page or in logs.
- **Strict API checks:** API calls must come from the dashboard's own page, carry the key and name the exact host. Other websites, wrong keys, oversized requests, other host names (DNS rebinding) and path tricks are refused.
- **Strict content rules:** scripts load only from the dashboard itself. Framing is blocked, except by VS Code when embedded. No referrer is sent.

## AI providers

- **Claude and Codex in Chat** run through their own command-line tools, as answer-only: Claude with tools switched off, Codex in a read-only sandbox, both in an empty working folder.
- **GitHub Copilot** runs from its native program. Your prompt goes through private input, not the command line. Shell, file reads, file writes, web access and memory are denied, and so is the temporary folder.
- **Antigravity** runs in plan mode inside its sandbox, in an empty folder, with no permission bypass.
- **Local models** are reached only at `127.0.0.1`. Cloud model variants are filtered out. Ollama runs only when you switch it on, and its cloud features are off for the server Dual Console starts.
- **DeepSeek (hosted):** the API key is stored in Windows Credential Manager, the service is reached only over HTTPS, and you see a cost and data-location notice before enabling it.
- **Untrusted text:** answers from helpers or other models are labelled as untrusted material. They cannot authorise commands, and follow-up rounds need your click.

## VS Code extension

- **Messages between dashboard and VS Code** are checked against fixed lists in both directions.
- **The hand-off to the Claude Code and Codex panels** only pre-fills text. It never sends.
- **Synced settings** are application-scoped, so a project's `.vscode/settings.json` cannot change them.

## Learning data

Ratings, split feedback and expectation results are stored as labels and counts, scoped per account combination and kept for 90 days. Prompts, answers, file contents and paths are never stored there. You can export or delete them.

## When you let Claude or Codex change files

Chat never edits files. **Build**, **Branch** and the project agents do, and you start each of them yourself.

- **Build** works directly in the connected folder, so changes stay on disk. There is no automatic commit or rollback. Commit your own work first.
- **Branch and project agents** work in separate git worktrees. You review a patch before keeping a branch, and nothing is pushed for you.
- **Approvals:** commands and protected changes ask first. **Balanced** allows ordinary edits inside the agent's copy; **Ask every time** asks about those too.
- **Limits:** a worktree isolates ordinary edits, not shell commands. An approved command can reach other files on your PC. Read every approval card before accepting it.
- **Protected folders:** add folders that agents must never use under Settings > Privacy.

## Reporting a problem

Please report security problems privately with GitHub's "Report a vulnerability" button on the Security tab, not in a public issue.
