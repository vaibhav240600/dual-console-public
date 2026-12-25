# Dual Console

Ask Claude and Codex the same question, compare their answers side by side, and combine them into one. Dual Console runs on your own PC as a small local web app, inside VS Code or in a browser. It uses the Claude Code and Codex command-line tools you are already signed in to.

> **Unofficial.** Dual Console is an independent project. It is not affiliated with, endorsed by or supported by Anthropic, OpenAI, GitHub, Google or DeepSeek. You use your own accounts, and each provider's terms and usage limits apply.

| Part | What it is |
|---|---|
| [`dual-console/`](dual-console/) | The dashboard (Node server + browser page), its tests and the VS Code extension in [`dual-console/vscode-extension/`](dual-console/vscode-extension/) |
| [`SECURITY.md`](SECURITY.md) | How Dual Console protects your accounts, keys and files |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed, version by version |

## Features

- **Dual mode** (the default): one prompt to Claude and Codex, separate answers, and an optional unified answer written by the model you choose.
- **Efficiency mode**: a local, quality-first suggestion of how much effort a question needs, which learns from your ratings if you allow it.
- **Optional helpers**, all off until you turn them on: Antigravity, GitHub Copilot, hosted DeepSeek and local models through Ollama. Helpers answer first, and Claude and Codex decide what to use.
- **Agreed answer** (Dual mode, on by default): Claude and Codex each draft an answer, one merges them, and the other reviews it. You get one answer, labelled "Agreed by Claude + Codex" only when the reviewer approved that exact text; otherwise the label says what happened and any disagreement is shown in a "Where they differ" section. The drafts and the review fold away behind "How they got there". About 4 requests per question (5 if revised); an optional recheck setting adds a confirmation round.
- **Attachments**: paste (Ctrl+V), drop or pick up to 4 images (PNG, JPEG, WebP, GIF, 5 MB each) or text and code files. Images go to Claude and Codex in the form each accepts; text files are added to the question as data.
- **Local models**: run models such as DeepSeek R1 or Qwen on your own PC, and switch them on and off from Settings so they never run in the background. In the separate **Local only** window, and for private patch review, your text stays on the machine. When a local model helps in a normal team answer, its reply is passed to the cloud leads (Claude and Codex), so use Local only for sensitive material.
- **VS Code extension**: a Dual Console tab in the side bar, Command Palette commands, settings synced with the dashboard, and a hand-off that pre-fills a prompt in the official Claude Code and Codex panels.
- **Coding sessions** (preview): Claude and Codex split or race on small changes, with optional helpers you turn on yourself. Every result is a patch you review before downloading; nothing is applied or pushed for you.
- **Profiles**: the default Dual profile, plus "My Toy Story", an opt-in hierarchy (leads, a manager and workers) for the optional helpers.

Design notes for the planned parallel coding pipeline are in [`dual-console/docs/parallel-work.md`](dual-console/docs/parallel-work.md).

## Requirements

- Windows 10 or 11
- Node.js 24 or later
- The Claude Code and/or Codex VS Code extensions, signed in (their bundled command-line tools are used)
- Optional: Ollama for local models; the Antigravity and GitHub Copilot command-line tools for those helpers

## Quick start

```
cd dual-console
npm test                      # run the test suite
node server.mjs --open        # start the dashboard in your browser
```

For VS Code, build and install the extension:

```
node dual-console/vscode-extension/package-vsix.mjs
code --install-extension dual-console/vscode-extension/dist/dual-console-<version>.vsix
```

Then set **Dual Console: Folder** in VS Code's Settings to the `dual-console` folder and open the Dual Console tab, or press Ctrl+Alt+D.

## Privacy in short

- The dashboard listens only on `127.0.0.1` and needs a private key that is created at every start.
- In Chat, models answer from an empty working folder, with tools and file access switched off. Build and project agents can edit the folder you choose.
- API keys are kept in Windows Credential Manager, never in files.
- Learning features store labels and counts only, never your prompts, answers or files.

See [SECURITY.md](SECURITY.md) for details.

## Status

Early preview, developed and tested on Windows only. Expect changes.

## Licence

No licence has been chosen yet, so all rights are reserved for now. You are welcome to read the code; please ask before reusing it.
