# Dual Console

## Choose access above the prompt

Starting fresh or opening saved chat keeps the workspace connected in Chat mode. Select Build when you want another coding task. A folder stays reserved while its agent is stopping, and another dashboard cannot edit an overlapping folder during that run.

**Start fresh** keeps your selected folder connected in Chat mode and clears Build continuation for that folder and the selected signed-in accounts. This takes effect even if you restart before your next task. Other folders and accounts retain their threads. Saved sessions remain available for review.

- **Build** works directly where the folder button points, including unsaved-to-Git edits on disk. A trusted local VS Code folder connects automatically. In a multi-root window the active editor selects the root. Use **Connect folder** to pin a different one. In desktop mode choose a folder or select Build with none connected to create a fresh directory in Documents/Dual Console Projects. The first task creates it and later tasks use it until disconnected. Select Chat for ordinary questions.
- Send a Build task to either provider or both. Claude goes first and Codex checks the resulting files. Each gets the task and folder access. Local agent records are saved independently of chat history. Review approval cards and use Stop to interrupt. Direct changes stay on disk. Provider sandbox rules determine which operations request approval. An approved command may affect other paths. No automatic branch, commit or rollback.
- **Chat** sees your message and attachments. A project request can open a choice before spending a model call.
- **Audit** or **/audit** opens a local folder picker. Enter the question, choose **Scan locally**, expand the numbered excerpts, deselect anything sensitive and confirm the recipients. The scan includes saved edits to tracked source. It ranks up to 320 candidates per group within a roughly 36 MB budget and returns up to 22 excerpts. Credential filtering is incomplete. Review the text before sharing. Dashboard history stays off for this round. Provider retention applies.
- **Branch** opens the project agents with your draft. In dual mode choose **Split work** or **Race independently**. Each agent starts at the committed version. Review command approvals and the resulting patch before keeping a branch. For a deeper audit use a task like “Read only. Trace this issue, run the relevant tests and report paths and lines. Do not edit files.” This instruction does not sandbox shell commands. Review them before approval.

Ask Claude and Codex together, review their drafts, or work on a local Git project. The dashboard works as a Windows app or a VS Code panel.

Screenshots and the offline layout preview are kept on the local PC and are not part of this repository.


## Start a real session

1. Double-click **Start Dual Console.cmd** in File Explorer. Keep its console open. If the browser stays closed, open the private address printed there. Never share that address. Press Ctrl+C in the launcher to stop the server.
2. Alternatively, open **Dual Console** in VS Code or press **Ctrl+Alt+D**. **Ctrl+Alt+Shift+D** inserts selected text for review. See [extension setup](vscode-extension/README.md). If the extension has just updated, reload the VS Code window after saving your work.
3. Check the two account labels. Select **Dual Mode**, type a question, then press **Ctrl+Enter** or **Let’s go**. On a narrow screen, switch between **Claude**, **Dual** and **Codex** above the answer.
4. With **Agreed answer** enabled, the editor writes a joint answer and the other model checks it. Expand **How they got there** for the drafts. With it disabled, choose **Make Dual answer** for a single editorial pass.

| What you want | Control | Requests |
| --- | --- | --- |
| A quick response | Codex or Claude | 1 |
| Two independent replies | Dual Mode, Agreed answer off | 2 |
| A jointly reviewed reply | Dual Mode, Agreed answer on | 4 or more |
| Both replies and one synthesis | Dual Mode, then Make Dual answer | 3 |
| Another perspective | Settings → Providers | 1 additional request per enabled provider in Team Mode |
| A question for your PC alone | ⋯ → Local only | 1 local request, 0 cloud requests |

**Agreed answer** starts on for new installations. A revision or recheck can cost additional requests. **Stop** cancels local work. A provider may still count a request already received. Sending an identical prompt with the same models and context within two minutes requires confirmation. Service limits, model access and available effort levels vary by account.

## Files in chat

Paste images, drop files on the composer or use the paperclip. Attach up to four PNG, JPEG, GIF, WebP, text or code files. Images are limited to 5 MB each and text to 200,000 characters in total. Files go to the selected primary models for the current turn, including retries. Other enabled helpers get the prompt. Responses may quote file content. A new chat or account switch clears pending files. Official panel links only support the draft text.

## Terminal & Git

Use the sidebar or **⋯ → Terminal & Git**. Type **/terminal** for the same panel. Browse to a trusted local folder. The Git views show status, recent commits, unstaged and staged changes. Inspect paths and contents before using **Add output to draft**. This button does not send a message.

PowerShell, Git Bash, Command Prompt, installed WSL distributions and VS Code open separately. **Claude Code** and **Codex CLI** launch interactive native tools with their own accounts and permissions. **Copy draft** copies text to the clipboard for you to paste into the agent. Terminal sessions can change real files. Only run commands you understand.

## Work on a Git project

Start with a trusted repository containing at least one commit. Uncommitted edits stay in the original checkout. Use **Settings → Privacy → Protected project folders** to exclude additional folders before starting.

- **Solo agent & sessions** or **/agent** opens a task for one provider. Check its selected account and model, describe the task, set a time limit and start. Reopen a completed session under the same account to inspect it or continue when supported.
- **Dual project** or **/project** opens two worktrees. Edit the assignments for **Split work**, or choose **Race independently** to compare two attempts. Each agent uses its own allowance.
- **Balanced** is the default. It permits ordinary edits inside the agent copy. Choose **Ask every time** to review ordinary edits too. Both policies require approval for commands and protected changes. Read each approval card, including the working folder and command or edit. Choose **Approve once** or **Deny**. Use **Stop** to interrupt an agent. Losing dashboard contact for 45 seconds also requests a stop. The provider can still count work already submitted.
- After an interruption, reopen the session and select **Recover for review** to save remaining worktree changes. Recovery does not restore the interrupted conversation.
- Review the patch and export it, keep the agent branch or discard it. For a split task, keep both branches and preview the merge. Confirm the reviewed tree to create a final local branch. Conflicts leave both branches available. Test the result before merging it into your own branch.

Git worktrees isolate ordinary edits. They cannot contain arbitrary shell commands. Providers can read project content and local programs can access other paths. Review every command carefully. The local agent session database stores tasks, answers, revisions, patches and activity labels independently of chat history. Provider-native sessions have separate storage. Dashboard integration creates local branches only.

## Coding session

Open **Coding session** or type **/team**. [View the workspace](docs/coding.png). Choose **Split** for separate files, **Race** for two candidates on one file, or **Manual** for your own assignments. Set a request cap and a time limit. You can keep up to seven success criteria private or explicitly share them. Suggestions and ratings are optional.

Work with copies of small files. Inspect the changes and use **Check patch** before approving a download. JavaScript and JSON get syntax checks. **Review locally** sends the patch to Ollama on this PC, preferring Qwen 3.5 4B. This result stays out of lead requests. The dashboard runs no project tests, applies no patches and grants no unattended workspace access. The [parallel coding design](docs/parallel-work.md) includes future capabilities.

For optional delegation, enable Antigravity and at least one worker in **Settings → Providers**, select **My Toy Story**, then save. In Coding session choose a cap of 5 or 8. Send a non-sensitive manager brief, edit the handoff, request a proposal from Copilot or Local AI, then optionally share the proposals with both leads. The sequence costs four model requests. Use **Local only** for private material. Helpers also participate in normal dual chats while enabled. Switch them off when finished.

## Use the official panels

With a compatible VS Code extension, **Open in Claude Code + Codex** passes the current draft through VS Code links. In single-provider mode the button opens just that panel. The limit is 15,000 characters. Links may be logged, so keep credentials and private data out of the draft.

Review each panel's text, active account, workspace and permission prompts before sending. The handoff does not auto-submit, read panel histories, approve edits or run commands. Panel accounts can differ from the profiles in Dual Console.

To compare finished panel answers, open **⋯ → Compare panel replies** or type **/panels**. Paste the question and both replies, then choose **Compare locally**. This starts a fresh view without saving or sending the pasted text. **Make Dual answer** shares all three fields with the selected editor. Copy or export any result you want to keep.

## Settings and shortcuts

Open **⋯ → Settings**, press **Ctrl+,** or enter **/settings**. **Ctrl+K** opens the command palette when the host passes it through. Type **/** in the composer for suggestions. Use arrow keys, Tab and Enter to choose. Begin a literal slash with **//**.

| Action | Shortcut or command |
| --- | --- |
| Dual, Codex or Claude | Alt+1, Alt+2, Alt+3 |
| Send, insert a line break | Ctrl+Enter, Shift+Enter |
| Send with automatic synthesis in Dual Mode | Ctrl+Shift+Enter |
| History and fresh start | /history, /search words, /new |
| Compare, cross-check or retry | /agree, /check claude, /retry codex |
| Review the next turn’s context | /context show |
| Account status or usage | /accounts, /usage |
| Private local model | /local |
| Save a Markdown copy | /export |
| Full command guide | /help |

On a narrow screen, **Options** beside the send button reveals Efficiency, follow-up context, automatic synthesis and history. **General** controls the default mode, appearance, live background, typing response and send key. **Models** controls defaults, effort and editor. **Save settings** applies these preferences for this Windows user. Optional provider switches apply immediately in this tab.

With a compatible VS Code extension, the dashboard can sync the default mode, theme, live background, typing response, send key, efficiency preference and editor. Changes received during a request wait until it finishes. The standalone browser keeps its own defaults for these settings. Provider enablement, API keys, history, automatic combination and permissions stay outside this sync.

## Choose the effort

For everyday queries, turn on **Efficiency**. The first review happens locally. Review the recommendation, models and request count, answer or skip clarifying questions, then confirm. **Adjust manually** takes you back without sending. The default **Quality first** preference favors a stronger response when the choice is close. Choose **Balanced** or **Saver** to favor lower usage. These are heuristics. No exact allowance savings are guaranteed.

| Level | Codex | Claude |
| --- | --- | --- |
| Quick | GPT-6 Luna, High | Haiku, Auto |
| Balanced | GPT-6.3 Astra, Medium | Sonnet, Medium |
| Deep | GPT-6.3 Astra, High | Opus, High |

The starting pair uses Medium effort. Efficiency disables automatic synthesis. **Usage** shows request counts and available provider readings. Token counts never stand in for remaining quota. **Ratings** lets you opt into local recommendations informed by your votes. Rating records contain categories, effort levels, votes and timing. Learning pauses with **Save history** off and resets to off on profile changes.

## Optional providers

In **Settings → Providers**, choose **Check setup**, review the details and enable the providers you want. All start off and reset on profile changes or reload. Team Mode shares the current question with every enabled provider.

- **Contributors** answer first. Codex and Claude each receive the successful suggestions as reference material. Read the individual notes above the main replies or in the **Notes** tab.
- **Equal peers** starts all providers in parallel. Choose **Make Dual answer** to send the available replies, including successful peers, to the editor you select. The editor is either Codex or Claude.
- **GitHub Copilot** uses its native CLI and existing sign-in. Setup checks the executable and available flags. The first request checks authentication. The prompt goes through standard input. The adapter denies shell, file reads and writes, URL and memory tools, disables sync and uses a separate working folder.
- **Antigravity** uses the current CLI login. Its plan mode may use read-only or web tools. The prompt can appear in the process list. Its own conversation history may persist.
- **DeepSeek** uses a separate [hosted API](https://api-docs.deepseek.com/). Requests can be billed separately and may be processed in China. **Manage API key** uses Windows Credential Manager for this Windows user. Checking for a stored key does not validate it with the provider. Use **Remove key** to delete it.
- **Local AI in Team Mode** uses an installed Ollama model. Its answers can reach cloud providers. For sensitive material use the separate **Local only** window.

### Keep a question local

In **Settings → Providers → Local models**, start or stop Ollama and manage Windows startup independently. Turning it off can interrupt other local clients. Leave **Think deeper** off for faster replies.

Use **⋯ → Local only** or **/local**. This opens a separate empty composer. Pick an installed model, enter a question and choose **Ask locally**. The default is DeepSeek R1 1.5B when available. The first answer can take one or two minutes. The larger 7B model may take longer. Use **Stop** to cancel. Each local request starts fresh and bypasses dashboard history, the main chat, cloud models and synthesis. Closing clears the window. This feature requires Ollama running on this PC at 127.0.0.1 port 11434 and an installed local model. Use **Refresh models** after setup. Dual Console filters cloud tags and checks the selected model’s local metadata before sending your prompt. It won’t fall back to a cloud provider if the local model fails. **Use a private note** accepts a text or Markdown file up to 1 MB. Review the numbered excerpts selected by keyword overlap before sending. Closing the window clears the note. This supplies context for the current question without training the model or saving a new copy of your file. Model downloads need a connection. For an additional safeguard, the [Ollama FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) explains how to disable Ollama’s cloud features with `OLLAMA_NO_CLOUD=1` and a restart. That setting affects other clients using the same Ollama instance.

## Profiles, history and memory

- **Default** uses the existing CLI sign-in. For another authorized account, choose **Accounts → Add profile → Sign in**, complete the provider’s own sign-in, then verify the masked identity. **Refresh sign-ins** checks the current login. Profiles never rotate automatically.
- Profile changes clear the active chat and optional providers. **Offer context transfer on switch** starts off. If enabled, you can confirm whether to carry the draft and recent follow-up messages. Native session links and ratings stay with the original profile.
- **Follow-up context** defaults on for new settings. Saved Chat resumes by workspace and account pair. Use **View context** in a saved chat to pin requirements, review the rolling summary, control peer sharing or rebuild a clean provider session. Sharing earlier replies is on by default. Long chats may use an additional low-effort editor call to summarize older work. The local transcript stays available even when a model only receives selected excerpts. Existing settings are preserved.
- **Build** continues each provider's own coding thread for the same account and folder when saving and follow-up are enabled. Start fresh before sending a new unrelated task. Audit remains isolated.
- **Save history** starts on. It stores plaintext chats and model details in `%LOCALAPPDATA%\DualConsole\history.sqlite`. History is grouped by account combination. Search, pin, reopen, export or remove chats in **History**. Inactive unpinned chats expire when history loads if a retention period is set. **Local data** manages dashboard records and ratings for the selected pair.
- **Keep chats in Codex and Claude Code** starts on and requires Save history. Supported main replies also create native CLI sessions. **Settings → History & memory** offers PowerShell resume commands for available session IDs. Use them with the original CLI profiles. The dashboard checks saved session links against the current conversation. Missing sessions rebuild from bounded history. A saved CLI thread can include previous prompts and contributor suggestions. Native files can be shared between logins using a common CLI profile. Visibility in a provider’s cloud or extension history is not guaranteed.
- **Allow provider memory** starts off. If enabled, supported CLI settings can permit longer-term memory. Provider restrictions still apply. Dashboard history deletion leaves native history, provider retention, clipboard contents, exports and credentials untouched.
- For a clean cloud conversation, start a new chat, disable **Save history** and **Follow-up context**, and leave optional providers off. The selected cloud provider still receives your question.

## Requirements and checks

The launcher expects Windows x64, Node 24 in Program Files and the native executables bundled with the Codex and Claude Code VS Code extensions. The server binds to 127.0.0.1. Protect its private link. Optional integrations use their own installation and sign-in.

Run `node --test test/*.test.mjs` for offline checks. With Chrome available, `node test/browser.mjs --gpu --preview` exercises the UI in an isolated profile with simulated replies and regenerates the sample preview. Use `node test/browser.mjs --fallback --motion-only` for Canvas, pause, resume and reduced motion. The [extension guide](vscode-extension/README.md) covers its separate checks.
