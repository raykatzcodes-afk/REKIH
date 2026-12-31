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

- **The bird (top left) is the File menu**: open a project folder (it opens in a new window and the one
  you are in stays as it is; a project already open comes forward), open a folder in this window,
  recent projects, new terminal, files, picture-in-picture, reset layout, quit.
- **Tabs**: click to switch, double-click the name to rename (programs can't rename them), drag a
  tab to another pane, or to a pane's edge to make a new pane. `+` opens Shell, Claude Code, Codex,
  Qwen, Qwen chat, Editor or Browser. Right-click a tab for more.
- **Panes**: drag the gaps to resize. `◫` splits right, `⬓` splits down, `⤢` fills the window.
- **Files**: the folder icon (or Ctrl+Shift+E) opens a file browser with a preview. Double-click a
  file to edit it.
- **Find in files**: Ctrl+Shift+F searches every file of the project. It starts from the variable selected in
  VSMicro, or the word at the editor's cursor, and looks in the repository or solution that file belongs to
  (what `.gitignore` leaves out is skipped). Click a result to open it at that line. `ab|` matches whole
  words, `Aa` upper and lower case, `.*` a regular expression, and "Only in files" narrows it (`*.cs, !*.Designer.cs`).
- **Replace in files**: Ctrl+Shift+H. **Replace…** lists every line that will change, before and after, with a
  tick box for each file; nothing is written until you press **Replace** there, and **Undo** in the status
  line puts it back. This replaces text. To rename something in C#, use F2 instead.
- **Go to file (Ctrl+P)**: type part of a name (`msf` finds `MainStationForm.cs`), or `Main.cs:40` for a
  line. In the same box, `>` runs a command, `:` goes to a line and `#` finds a C# class or member.
- **Command palette (F1)**: every command of REKIH and of the editor, with its shortcut. (Ctrl+Shift+P
  stays picture-in-picture.)
- **Getting around**: Ctrl+G goes to a line, Ctrl+Shift+O to a symbol in the file, Ctrl+T to a C# symbol
  anywhere in the project. **Alt+Left** and **Alt+Right** go back and forward through the places you were.
  Ctrl+Tab and Ctrl+Shift+Tab switch between the open files, Ctrl+W closes one.
- **Editor**: Ctrl+S saves, Ctrl+D duplicates the line or selection, Alt+J selects the next match too.
  When Claude, Codex or Qwen change an open file, only the changed lines are
  replaced (your cursor and scroll stay) and they glow purple for a few seconds. With unsaved edits of
  your own the agent's changes are merged in; only edits to the same lines bring up Reload or Keep mine,
  and saving first takes in the disk's newer changes, so a save never wipes out an agent's edit.
- **Build (Ctrl+Shift+B)** saves every open file first, then lists the errors under the editor; click one to go to its
  line. A file that is not saved is yellow with a dot on its tab, and the status line says so and saves it on a click.
  Two open files with the same name show their folders (`SlotState.cs App`, `SlotState.cs Lib`).
- **Class and file names together**: F2 on a class offers to rename its file; renaming a `.cs` file in a list offers a
  button to rename the class in it, with the usual list of changes first.
- **Snippets**: type `prop`, `propg`, `ctor`, `for`, `foreach`, `if`, `while`, `cw`, `try`, `tryf` or `switch` and press
  Tab. In a test class also `fact` and `theory`.
- **Ctrl+.** also offers refactorings for the name at the cursor or the selected code: extract a method, introduce a
  variable, generate a constructor from the fields and more. **Shift+Alt+O** removes unused `using` lines and sorts the rest.
- **Run (Ctrl+F5)** saves, builds and runs the project in a terminal tab (`Run App`), stopping its last run first. From a
  library or a test file it runs the program that uses it, and asks when there are several.
- **Click a place in a file** in a terminal (`in C:\app\Slot.cs:line 12` of a crash, `Slot.cs(6,23)` of a build with its full
  path) to open the file at that line.
- **Run tests**: `Alt+T` runs the test the cursor is in, `Shift+Alt+T` every test in the file (also on the right-click
  menu). Failed ones come first with their message; click one to go to the line that failed. Stop and Run again are
  above the list. Works with xUnit, NUnit and MSTest projects that `dotnet test` can run.
- **New C# files**: right-click a folder or file → **New ▸** → Class, Interface, Record, Enum, xUnit test class or
  Empty file (or "New class…" in the palette, F1). Type only the name; `Buffer<T>` makes `Buffer.cs`. The namespace
  comes from the folder and the project, written the way the project's other files do it, and the cursor is in the body.
- **Width of the file list**: drag the edge between the list and the code. A double-click on it goes back to the usual width.
- **New, rename, delete**: right-click in a file list, or Ctrl+N, F2 and Delete. A new `.cs` file in a project
  starts with its namespace and a class of that name; `Models/Station.cs` makes the folder too. Deleting moves
  to the Recycle Bin after asking. A renamed file stays open with its unsaved edits. Renaming a file does not
  rename what is inside it (F2 on the class offers to do both).
- **Settings (Ctrl+,)**: font size, indent, wrapping (Alt+Z), the minimap, formatting when you save, saving by
  itself (off unless you turn it on), and C# help. They apply to every window at once.
- **Git changes**: Ctrl+Shift+G (or `±` in the Files drawer) lists what changed since the last commit, with the
  branch. Click a file to compare it with the last commit; the right side is the open file, so you can edit it
  there. `+` stages a file, `−` unstages it, and **Commit** commits what is staged. REKIH never pushes, pulls,
  switches branches or discards changes. In the editor, lines added (green), changed (blue) and removed (red)
  since the last commit are marked beside the line numbers; Alt+F3 and Shift+Alt+F3 go through them.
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
- **Shortcuts**: Shift+F1 (or bird menu → Shortcuts…) lists them all, with a search box. Ctrl+Shift+T new terminal, Ctrl+Shift+E files, Ctrl+Shift+F find in files, Ctrl+Shift+P picture-in-picture.
  These work everywhere. The others, such as Ctrl+P and F1, go to the terminal when you are typing in one.
- Your layout is saved automatically. **Reset layout** brings back the default.

## The overseer: `rekih client`

When many agents run at once, type **`rekih client`** in any terminal (inside REKIH or not). It
keeps a live board of the whole workspace:

- **Focus** (once you set one): the project you're on, how long, its next step and open to-dos.
- **Needs you**: an agent waiting for your approval or an answer, an error, an agent that looks
  stuck, a finished task to review, a merge conflict, a checkpoint commit that's due. A bell rings
  when an agent starts waiting for you.
- **Next move**: the one thing to do next to keep the most work moving (your focus project first),
  and why.
- **Agents**: each terminal tab with its status (● working, ◆ needs you, ○ idle, ✔ done, ✖ error,
  ■ stopped) and what it is doing right now.
- **Projects**: a table of the projects you track (below), or the model's guess if you track none.
- **Recent changes**: when each tab changed status.

### Tracking your projects

The overseer keeps a list of your projects between runs, and reads the facts about each one itself:
its git branch, uncommitted changes, commits ahead or behind, the last commit, and which REKIH tabs
work in it. You add the direction: a goal, the next step, to-dos, a focus.

```
/track                    track the folders your REKIH tabs work in (or /scan, then /track 3 or /track all)
/focus web-dashboard      the project you're on now: timed, and the advice leans to it
/goal dark mode shipped, settings page done      /step wire the toggle to the theme context
/todo write the toggle test                      /done 1
/projects                 the table of every project
/p web                    one project in full: goal, next step, commits, to-dos, notes
/standup                  what got done, what's in progress, what's blocked, what's next
```

```
┌───┬──────────────────┬─────────────┬──────────┬─────────┬──────┬────────┬────────┬──────┬───────┬──────────────────────────┐
│ # │ Project          │ State       │ Branch   │ Changes │ Sync │ Commit │ Agents │ Todo │ Focus │ Next / goal              │
├───┼──────────────────┼─────────────┼──────────┼─────────┼──────┼────────┼────────┼──────┼───────┼──────────────────────────┤
│ 1 │ ◉ web-dashboard  │ ◆ needs you │ main     │ ~9 ?8   │ =    │    12h │ ●3 ◆1  │  1/2 │   42m │ wire the toggle to the … │
│ 2 │ calc-lang        │ ● moving    │ lexer    │ clean   │ ↑2   │    20m │ ●1     │  3/5 │   15m │ ☐ empty-input test       │
└───┴──────────────────┴─────────────┴──────────┴─────────┴──────┴────────┴────────┴──────┴───────┴──────────────────────────┘
```

- A project can be named by its number, its name, or the start of it. Leave it out of `/todo`,
  `/done`, `/goal`, `/step` and `/note` and they apply to your focus project; start with `@name`
  to be sure (`/todo @calc fix the lexer`).
- More: `/status <project> active|paused|blocked|done [why]`, `/note`, `/untrack`, `/focus off`.
  `/help` in the overseer lists everything.
- On its own, without asking the model, the overseer warns when:
  - an agent has waited on you for more than 3 minutes
  - a project has merge conflicts
  - your focus project has had nothing moving for 20 minutes
  - work has sat uncommitted for over 2 hours since the last commit

  After 90 minutes of focus, it also suggests a break.
- The model is told your goals, next steps, to-dos and git state, so `/next`, the board's next move
  and your questions all aim at your focus project.
- The same commands work in any terminal without the board: `rekih projects`, `rekih focus web`,
  `rekih todo web fix the login`, `rekih standup`. `rekih help` lists them. The board picks up the
  change at once.
- Nothing in your projects is changed: the overseer only reads git. The list itself is
  `overseer/projects.json` in REKIH's data folder.

**Ask it questions**: type at the bottom and press Enter ("why is Codex quiet?", "which agent is
furthest along?"). It answers from what the terminals and the screenshot show, naming the tab and
the line it means, and shows its thinking as it goes.

- `/next` asks what to do next: each agent's state, then your first, second and third move, each
  with its reason.
- `/why` shows the full reasoning behind the last answer (PgUp and PgDn scroll it).
- `/look` (or Ctrl+R) takes a fresh look now, `/clear` forgets the conversation, Esc stops an
  answer, `/quit` (or Ctrl+C) stops the overseer.
- From a script: `rekih client --ask "what next?"` prints one answer with its reasoning and stops.

How it works: while the overseer runs, REKIH saves a screenshot of its window and the last lines of
each terminal once a minute (REKIH's top bar shows **● Overseer watching**). The overseer tells
what it can on its own (a program that stopped, a permission prompt, a terminal busy or quiet) and
asks your local AI model, through Ollama, to read the screenshot and the terminals. It asks only
when something changed, so a quiet workspace costs nothing. A model that can read images (like
qwen4) gets the screenshots; any other model works from the terminal text.

- When the overseer stops, REKIH stops taking screenshots at once.
- Options: `--model <name>` (default: the one chosen in REKIH), `--every <seconds>` (20 to 600),
  `--no-bell`, `--once` (one look, then stop), `--ask "<question>"`. `rekih client --help` lists them.
- Everything stays on your computer with the local model (unless REKIH points at Ollama on another
  machine). With Claude as the brain (below), the screenshot and terminal text go to Claude. The files
  are in REKIH's data folder under `overseer/` (on Windows `%APPDATA%\REKIH\overseer`): the newest
  60 screenshots, the latest board, and `journal.md`, a running log of what happened.
- `npm run setup` installs the `rekih` command for every terminal; REKIH's own terminals always
  have it.

### Claude or the local model as the brain

The overseer can think with your local model (the default) or with Claude:

- **`rekih claude`** starts the overseer with Claude through the Claude Code CLI, on your own Claude
  sign-in. `rekih claude --model opus` (or `haiku`, or a full model name) picks the model; Sonnet
  is the default.
- **`rekih qwen`** goes back to the local model.
- The choice is remembered: after `rekih claude`, plain `rekih client` uses Claude too.
- **`/brain claude [model]`** and **`/brain qwen`** switch it inside the board, while it runs.

Claude is faster (a look takes about 10 seconds, against about 40 for qwen4) and sharper, but each
look and question counts toward your Claude plan's limits; the status line shows how much of your
5-hour limit is used. Looks still happen only when something changed. Every call is a one-off
`claude -p` that runs locked down: no hooks, plugins, MCP servers or CLAUDE.md, no tools but Read
(to open the screenshot), and nothing saved to your session history. Needs Claude Code installed and
signed in. Claude keeps its reasoning private when run this way, so `/why` has less to show; ask it
"why?" instead.

## Add-ons: your own `rekih` commands

A file `~/.rekih/addons/<name>.js` adds the command `rekih <name>`. It exports `main(args)` (async) and,
for `rekih help`, a one-line `summary`. Built-in commands can't be replaced.

## More than one copy

Start REKIH again while it is open and you get another, separate copy. The second starts with the first
one's layout and then keeps its own (in `copies/2` inside REKIH's data folder), with its own browser
sign-ins. Unsaved edits are not shared between copies. `rekih client` watches the first copy only.

## VSMicro: WinForms and Blazor previews

A tab that shows what a C# WinForms form or user control, or a Blazor component (`.razor`), looks like,
as Visual Studio's designer would, without the designer. For sanity checks, not for editing the layout.

- Open it from **+ → VSMicro** and pick a `.cs` or `.razor` file, or press **▣ Design** (F7) on one in the editor.
- It draws the form from the project's last build: it loads the built assembly, runs the form's
  `InitializeComponent` (and its constructor when that takes no arguments), and takes a picture. A
  form whose constructor takes services, as with dependency injection, gets `InitializeComponent` only.
  Its `Load` and `Shown` handlers never run, so nothing connects to databases or devices.
- **Build** runs `dotnet build` on the project (Ctrl+Shift+B in the editor too). **Auto** draws again
  whenever the project is rebuilt, from here or from Visual Studio. A warning says when the source is
  newer than the build.
- The **Controls** list shows the control tree. Hover a row to outline that control; click the picture
  to find the control under the pointer.
- **Drag and drop:** drag a file from the Files drawer, an editor's file list, or Windows Explorer onto a
  pane. A form or user control (C# with `InitializeComponent`) or a `.razor` file opens in VSMicro; any other file opens in
  the editor, with its language worked out from the extension (`.csproj`, `.resx` and `.xaml` as XML) or the
  first line. Dropped on a terminal, the path is typed instead, to point an agent at the file.
- **Blazor components** (.NET 8 or newer) are drawn from the last build too, 1280 pixels wide, with the
  app's style sheets, and a page inside its layout.
  - The app's `Program.cs` runs up to `builder.Build()` to get its real services, and stops there: no
    server, no hosted services. Code before that line does run, and so does the component's
    `OnInitialized`. The working folder is a throwaway one with a copy of `appsettings*.json`, so a
    database file kept beside the app is created fresh, not touched. One named by a full path or a
    connection string is the real one. The environment is called `VSMicro`, for code that wants to check.
  - The element list names the **variable** behind each element (`dd State.SerialNumber`) or what a click
    runs (`onclick: Start()`), read from the compiled component. Select one and press Ctrl+Shift+F to find it.
  - To preview past a login, let the app read a start-up user from its settings and set it in
    `appsettings.VSMicro.json`, which only the preview loads.
  - A component that needs parameters gets sample ones, from the app's own services where it can; a
    warning lists them. It is a picture: buttons do nothing, and JavaScript does not run.
- 32-bit (`x86`) projects work: REKIH picks the 32-bit renderer for them.
- Needs the .NET SDK. The renderer (`src/vsmicro/helper`) is built once, the first time, into REKIH's
  data folder. Like the Visual Studio designer, it runs the project's own form code, so only open
  projects you trust.

## C# in the editor

For `.cs` files, and the C# inside `.razor` files. The answers come from Roslyn, the C# compiler's own
code model, not from searching text.

- **Rename (F2)**: type the new name, then look through the list of every line that will change, in every
  project of the solution and in `.razor` files, and press **Rename** (Enter). It says when the new name
  would cause a compile error. A file you have open is changed in the editor: it is saved if it had no
  unsaved edits, and otherwise left unsaved for you. Other files are changed on disk, all or none.
  **Undo** in the status line puts everything back.
- **Go to definition (F12)** or Ctrl+click, **find all references (Shift+F12)**, **implementations and
  overrides (Ctrl+F12)**.
- **Completions** as you type (Ctrl+Space), documentation on hover, and parameter hints (Ctrl+Shift+Space).
- **Quick fixes (Ctrl+.)** on an error, such as adding a missing `using` or implementing an interface.
  In `.cs` files only.
- **Format the file (Shift+Alt+F)**, following the project's `.editorconfig`. In `.cs` files only.

- **Errors and warnings** are underlined as you type, before any build. The status line counts them;
  click it, or press **Ctrl+Shift+M**, for the **Problems** panel: every problem in the whole project, and
  a click goes to the line. F8 goes to the next one in the file. Problems Monaco finds in open JavaScript,
  TypeScript, JSON and CSS files are listed too.

What gets loaded is the solution above the file that lists its project, else the project. A `.cs` file
outside any project works on its own, as `dotnet run file.cs` would run it. Unsaved text counts, and so do
changes agents make on disk.

- Needs the .NET SDK. The helper (`src/csharp/helper`) is built once, the first time, into REKIH's data
  folder. It uses the Roslyn that comes with the SDK, so nothing is downloaded. It stops after 20 minutes
  without use.
- A project whose packages were never restored can't be checked; the Problems panel then has a
  **Restore packages** button (`dotnet restore`).
- A component named after its `.razor` file can't be renamed this way, and names inside strings and
  comments are left alone.
- Loading a project evaluates its build files, as Visual Studio does, so only open projects you trust.
- In JavaScript and TypeScript, F2, F12 and Shift+F12 are Monaco's own and only know the files you have open.

## Logging

Click the bird (top left). Under **Logging**:

- **Log everything to a file** turns logging on or off. While it's on, a red **● Logging** badge
  shows in the top bar; click it to open the log folder. The setting is remembered, so once it's
  on, every start of REKIH logs.
- **Log folder…** picks where the logs go. The default is `Documents\REKIH Logs`.
- **Open log folder** opens that folder in Explorer (Finder on a Mac, the file manager on Linux).

Each run of REKIH gets its own text file, named by when it started: `REKIH_2026-12-20_14-03-22.txt`.
Everything is in time order, one line each, labelled with where it came from:

```
14:03:25 [app] "Claude_Main1" started: claude (in ~/Projects/web-dashboard)
14:03:31 [Claude_Main1] ⎿ Edited src/settings/Theme.tsx (+42 lines)
14:03:31 [Claude_Main1] Do you want to proceed?
14:03:40 [Terminal1] PS C:\Users\you\Projects> npm test
14:04:02 [app] Renamed tab "Terminal1" to "Tests".
14:05:10 [overseer] next: Approve the npm install in Claude_Main1 (one keystroke unblocks it)
```

- **Terminals** (Claude Code, Codex, Qwen, shells) are logged as plain text: each line once, as it
  scrolls up, and the screen whenever the terminal goes quiet (at most every 10 s for one that
  never stops). Colours and screen redraws are left out.
- **`[app]`** lines: tabs opened, closed and renamed; programs started and exited; projects
  switched; pages the browser tabs visit; files the editor opens and saves; the local AI model.
- **`[overseer]`**: if `rekih client` runs, its board updates, alerts, next moves, and your questions
  and its answers are added too.
- Turning logging off and on again carries on in the same file. Turned on while REKIH runs, it starts
  from that moment; it doesn't copy what the terminals showed before.
- Logs stay on your computer. They hold whatever your terminals showed, so be careful where you
  share them.

## Where it's going

The long-term goal of REKIH is **secure multi-server AI cluster routing in a single environment**:
one window that sends work to AI models across several machines (your own PCs, servers, hosted
models), picks the right one for each job, and keeps the connections between them locked down.

Today's first steps toward that: local models through Ollama, pointing the Qwen tab at Ollama on
another computer (bird menu → Local AI model…), and the overseer (`rekih client`), which watches
every agent in the workspace at once.

## Develop

- `npm start` runs it, `npm test` runs the unit tests, `npm run dist` builds the installer for the
  system you are on (Windows `.exe`, macOS `.dmg`, Linux `.AppImage` and `.deb`).
- Built with Electron, xterm.js, `@lydell/node-pty` (prebuilt, nothing to compile) and Monaco
  (VS Code's editor). The code is in `src/`: `main.js` (window, terminals, files), `core.js`
  (layout file, shells per system), `renderer/` (the page), `qwen/` (the Qwen agent),
  `overseer/` (`capture.js` saves the snapshots in the app, `client.js` is `rekih client`,
  `board.js` holds its logic, `projects.js` and `commands.js` the project tracker), `csharp/` (the C# helper and the part that talks to it), `edits.js` (changes to many files at once), `logger.js` (the log files) with `renderer/termlog.js` (terminal
  screen to log lines), `bin/` (the `rekih` command).
- Debug switches (environment variables): `AIWS_PROFILE=<folder>` runs a separate copy with its own
  saved layout; `AIWS_DEBUG=1` logs the page's console to `<profile>/debug.log`;
  `AIWS_SCRIPT=<file.js>` runs a test script with real mouse and keyboard input;
  `AIWS_OFFSCREEN=1` keeps that copy's window off the screen, `AIWS_SCRIPT_DELAY=<ms>` starts the script sooner;
  `AIWS_SCREENSHOT=<file.png>` saves a screenshot after 15 s.
- The Qwen model settings are in `tools/qwen.Modelfile`: a 32k context and a reply cap. Without them
  Ollama may give the model so little room that it loses the question and never stops.
- Icon: edit `build/icon.svg`, then run `tools/make-icon.js` with Electron to redraw the PNG and ICO.
