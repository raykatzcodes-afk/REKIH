# REKIH: REKTEK AI IDE & Harness

One window for your AI coding tools: Claude Code, Codex, a local Qwen agent, a web browser, a file
browser and a code editor, side by side in a layout that stays the way you leave it.

![REKIH icon](build/icon.png)

```
+------------------------------+---------------+--------------+
| Browser                      | Claude_Worker | ASTRATERM    |
|                              | (Claude Code) | (Codex)      |
+------------------------------+---------------+ Qwen (tab)   |
| Claude_Main1 | Terminal1     (tabs)          |              |
+----------------------------------------------+--------------+
```

Works on Windows, macOS and Linux (Windows is the most tested).

## Install

### Easiest: ask Claude to do it

If you have Claude Code, open it in any folder and say:

> Install REKIH from https://github.com/raykatzcodes-afk/REKIH for me and make a desktop shortcut.

Claude reads [`CLAUDE.md`](CLAUDE.md) in this repo, which has the exact steps.

### Windows installer

Download `REKIH-Setup-<version>.exe` from the
[Releases](https://github.com/raykatzcodes-afk/REKIH/releases) page and run it. It installs for your
user only and adds REKIH to the Desktop and the Start menu.

The installer is not code-signed, so Windows may show "Windows protected your PC". Click
**More info**, then **Run anyway**.

### From the source (any system)

Needs [Node.js](https://nodejs.org) 20 or newer and [git](https://git-scm.com).

```
git clone https://github.com/raykatzcodes-afk/REKIH.git
cd REKIH
npm install
npm run setup
npm start
```

`npm run setup` downloads the app's runtime if needed, checks which AI tools you have, prepares the
local Qwen model if it is there, and puts a **REKIH** shortcut on the Desktop (and in the Start menu
or app menu).

### The AI tools

REKIH runs these in its tabs; install the ones you want. Tabs whose tool is missing just show a
"not recognized" message, and everything else works.

| Tool | Tab | Get it |
|---|---|---|
| Claude Code | Claude_Worker, Claude_Main1 | https://claude.com/claude-code |
| Codex | ASTRATERM | `npm install -g @openai/codex` |
| Ollama + a model (optional) | Qwen | https://ollama.com, then any model, e.g. `ollama pull qwen4:35b-a3b` (36 GB, strong PC) or a small one like `ollama pull llama3.2`; choose it in REKIH under bird menu → Local AI model… |

## Use

- **The bird (top left) is the File menu**: open a project folder (every terminal restarts in it),
  recent projects, new terminal, files, picture-in-picture, reset layout, quit.
- **Tabs**: click to switch, double-click the name to rename (programs can't rename them), drag a
  tab to another pane, or to a pane's edge to make a new pane. `+` opens Shell, Claude Code, Codex,
  Qwen, Qwen chat, Editor or Browser. Right-click a tab for more.
- **Panes**: drag the gaps to resize. `◫` splits right, `⬓` splits down, `⤢` fills the window.
- **Files**: the folder icon (or Ctrl+Shift+E) opens a file browser with a preview. Double-click a
  file to edit it.
- **Editor**: Ctrl+S saves. Files changed by Claude or Codex reload by themselves.
- **Picture-in-picture**: the picture icon (or Ctrl+Shift+P) shows another window (music, a game)
  or one of your tabs in a small box at the bottom right. Drag its title bar to move it, its
  top-left corner to resize it.
- **Qwen** is a small agent for a model running on your own PC through Ollama. It can read and
  search your files and asks before changing anything. `/new` starts over, `/help` lists commands.
  **Any Ollama model works**: bird menu → **Local AI model…** lists the models you have (or type a
  name, e.g. `llama3.2`), and can point at Ollama on another computer. Models that can't use tools
  can still chat. The agent asks for a 32k context so thinking models don't lose the question.
- **Terminals**: Ctrl+C copies selected text, Ctrl+V pastes, right-click copies or pastes. When a
  program exits, press Enter to start it again.
- **Shortcuts**: Ctrl+Shift+T new terminal, Ctrl+Shift+E files, Ctrl+Shift+P picture-in-picture.
- Your layout is saved automatically. **Reset layout** brings back the default.

## Where it's going

The long-term goal of REKIH is **secure multi-server AI cluster routing in a single environment**:
one window that sends work to AI models across several machines (your own PCs, servers, hosted
models), picks the right one for each job, and keeps the connections between them locked down.

Today's first steps toward that: local models through Ollama, and pointing the Qwen tab at Ollama on
another computer (bird menu → Local AI model…).

## Develop

- `npm start` runs it, `npm test` runs the unit tests, `npm run dist` builds the installer for the
  system you are on (Windows `.exe`, macOS `.dmg`, Linux `.AppImage` and `.deb`).
- Built with Electron, xterm.js, `@lydell/node-pty` (prebuilt, nothing to compile) and Monaco
  (VS Code's editor). The code is in `src/`: `main.js` (window, terminals, files), `core.js`
  (layout file, shells per system), `renderer/` (the page), `qwen/` (the Qwen agent).
- Debug switches (environment variables): `AIWS_PROFILE=<folder>` runs a separate copy with its own
  saved layout; `AIWS_DEBUG=1` logs the page's console to `<profile>/debug.log`;
  `AIWS_SCRIPT=<file.js>` runs a test script with real mouse and keyboard input;
  `AIWS_SCREENSHOT=<file.png>` saves a screenshot after 15 s.
- The Qwen model settings are in `tools/qwen.Modelfile`: a 32k context and a reply cap. Without them
  Ollama may give the model so little room that it loses the question and never stops.
- Icon: edit `build/icon.svg`, then run `tools/make-icon.js` with Electron to redraw the PNG and ICO.
