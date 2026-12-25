# Dual Console for VS Code

Adds a **Dual Console** tab next to Claude Code and Codex in VS Code's secondary side bar. The tab shows the local Dual Console dashboard, which asks Codex and Claude the same question.

- **Open:** click the Dual Console tab, press **Ctrl+Alt+D**, or click **Dual** in the status bar.
- **Ask about code:** select text, right-click, and choose **Ask Codex + Claude about Selection** (or press **Ctrl+Alt+Shift+D**). The text goes into the prompt box. Nothing is sent until you press Ask.
- **Other views:** the tab's title bar has buttons to open the dashboard in an editor tab or in your browser, and to restart it.

The extension starts the dashboard server from the folder in the **Dual Console: Folder** setting (point it at the `dual-console` folder that holds `server.mjs`) and stops it when VS Code closes. It collects no data, and it keeps the dashboard's private link out of logs and settings.
