# REKIH: notes for Claude

REKIH (REKTEK IDE & Harness) is an Electron desktop app: Claude Code, Codex, a local Qwen agent, a
browser and an editor in one window. See README.md for what it does.

## Installing REKIH for someone

The person asking may not be technical. Do the steps yourself, explain in plain words what each one
does before running it, and ask before installing anything system-wide.

1. **Check Node.js and git**: `node --version` (needs 20 or newer) and `git --version`. If either is
   missing, tell the person what it is and help them install it (https://nodejs.org,
   https://git-scm.com; on Windows `winget install OpenJS.NodeJS.LTS` and `winget install Git.Git`
   work too). A new terminal is needed afterwards so the PATH picks them up.
2. **Get the code** into a folder that stays put, for example their home folder:
   `git clone https://github.com/raykatzcodes-afk/REKIH.git` and `cd REKIH`.
3. **Install**: `npm install`.
4. **Set up**: `npm run setup`. It downloads the app runtime if npm skipped it, lists which AI tools
   are installed (Claude Code, Codex, Ollama), prepares the Qwen model if Ollama has it, creates
   `~/Projects` and puts a **REKIH** shortcut on the Desktop and in the Start menu or app menu.
   Read its output to the person in plain words. Missing tools are optional: offer to install Codex
   (`npm install -g @openai/codex`) if they want it. The Qwen tab runs any Ollama model, chosen in
   the app (bird menu → Local AI model…); the default qwen4:35b-a3b is 36 GB and needs a strong PC,
   so ask first, and suggest a small model (e.g. `llama3.2`) for an ordinary computer.
5. **Start it**: `npm start`, or the shortcut. Tell them: the bird at the top left is the menu, the
   folder icon shows files, `+` on any pane opens a new tab.

On Windows, a ready-made installer may be on the GitHub Releases page instead
(`REKIH-Setup-<version>.exe`); it is not code-signed, so Windows asks for "More info" → "Run anyway".

Updating later: `git pull`, `npm install`, `npm run setup -- --no-shortcut`.

## Working on the code

- `npm test` runs the unit tests (`node --test`). Keep logic that can be tested out of the UI:
  `src/core.js` (main process) and `src/renderer/layout.js` (shared with the page).
- Keep it cross-platform: no Windows-only APIs; per-system code goes in `src/core.js` (`shellFor`,
  `commandLine`).
- Tab names are the user's: programs must never rename them.
- Check UI changes in a separate copy with real input: `AIWS_PROFILE=<folder>` plus
  `AIWS_SCRIPT=<file.js>` (a module `async (win, log) => {}` that can call
  `win.webContents.sendInputEvent`).
- On Windows, do not round-trip files through PowerShell 5.1 `Get-Content`/`Set-Content`: it
  mangles UTF-8 (× becomes Ã—).
