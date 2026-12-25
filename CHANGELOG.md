# Changelog

## 2026-12-24

### Conversation continuity (C27)
- **Chats keep their context across messages, restarts and expired sessions.** Each saved chat stores its link to the real Claude and Codex sessions on disk, so a VS Code restart resumes them. If a session has expired, a new one starts from the saved chat and you see "Recovered this chat in a new … session from saved history."
- **No more 3-message memory.** Each assistant gets the recent turns in full, a running summary of older ones (written in the background by the editor assistant at low effort), short excerpts until that summary exists, and up to two older turns that match the new question. Anything left out is listed as omitted. The context has a fixed size cap.
- **Pinned notes per chat.** They are never cut or summarised away. Clearing them tells the assistants to disregard the old ones; "Start clean session" removes them from the live sessions too.
- **Shared context.** Each assistant sees the other's earlier answers, marked as untrusted. Turn sharing off per chat and nothing from the other assistant reaches it, summaries included.
- **Follow-up is on by default** for new chats. A saved preference is kept.
- Fixed: native resume broke from the 5th follow-up, even without a restart, because the browser trimmed history to 3 turns while the server keyed sessions on 4.
- Fixed: removing a chat's first message no longer drops its notes or turns sharing back on.
- Fixed: the installed Codex CLI refused `--no-subagents` when resuming a saved session, so Codex follow-ups failed. It is now sent only when a session starts; subagents stay off through `features.multi_agent=false`. Found by Codex's live restart test with the real CLIs.

### Start Fresh in Build (C28-C29)
- **Start Fresh now really starts fresh, even after a restart.** It clears Build continuation for the connected folder and your signed-in accounts on the server. Before, it only cleared the next task and was forgotten on restart. Other folders and accounts keep their threads.
- **A folder you picked stays connected after Start Fresh.** Cancelling the folder picker no longer stops VS Code's open folder from connecting automatically.

### Tests (C30)
- **Tests clean up after themselves.** Every temp folder a test makes is deleted when it finishes, even after a failure. Before, each full run left about 100 folders in %TEMP%.

### Coding and workspace (C24-C26)
- Chat, Audit and Build modes above the prompt, a local source audit with numbered excerpts, direct Build in a connected folder, cross-window folder locks, and process clean-up on Stop. Extension 0.3.3 adds the workspace bridge.

## 2026-12-18

### Dashboard
- **Dual Mode is now the default.** Claude and Codex only, and every other provider is off until you switch it on.
- **New layout** that scales from the VS Code side bar to wide monitors.
  - Side by side from 700 px.
  - A slim header and 13 px text in the side bar.
  - One typeface for every answer.
  - Spacing on a 4 px grid.
- **Team Mode ("Dual + N")** with optional helpers:
  - Helpers: Antigravity, GitHub Copilot, hosted DeepSeek and local Ollama models.
  - By default helpers answer first, and Claude and Codex write the final answer.
  - An equal-peers option is available.
- **"Local only" window** for private questions to a model on this PC, with an optional private notes file.
- **Settings panel**, a command palette, a ⋯ menu and keyboard shortcuts.
- **Coding session (preview)**:
  - Split, Race and Manual modes.
  - Success criteria with results.
  - Patch review and download.
- **Learning that you can switch on**: it records which split works best, using check results, how many of your expectations were met, and your ratings. It stores labels and counts only.
- **"My Toy Story" profile**, opt-in: Claude and Codex lead, Antigravity manages, Copilot and the local model work.
- **Local model power control**:
  - Turn Ollama on and off from the dashboard.
  - Choose whether it starts with Windows; off by default.

### Local models and profiles (later the same night)
- **Settings > Providers > Local models:** turn Ollama on and off, and see what is loaded and how much memory it uses.
- **"Start with Windows":** off by default. It works by moving Ollama's own startup shortcut, so it can be restored.
- **Thinking off by default for local models.** A one-line answer drops from about 80 s to about 2 s on a 4 GB GPU, and "Think deeper" turns it back on.
- **Settings > Providers > Team profile:** "Dual (default)" or "My Toy Story". The Toy Story choice shows its six-step flow and each member's role.

### VS Code extension (0.3.1)
- **New "Dual Console: Local Models (On / Off)" command** in the Command Palette and the view menu.

### VS Code extension (0.3.0)
- **11 Command Palette commands** for the dashboard, such as New Chat, History, mode switches, Settings and Export.
- **"Open Prompt in Claude Code + Codex"** pre-fills a prompt in both official panels.
- **Seven synced settings:** mode, theme, motion, reactive background, send key, efficiency lean and combine editor.

### Security
- **Independent review passed:**
  - loopback-only listeners
  - a key on every request
  - origin and host checks
  - strict content rules
  - traversal and size limits
- **Copilot launches its native program** with the prompt on standard input and tools denied.
- **A stale server and a log** that held its private address were removed. The launcher no longer writes that address to disk.
