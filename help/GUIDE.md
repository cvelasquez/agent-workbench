# Agent Workbench guide

This guide describes Agent Workbench 1.4.1.

Agent Workbench is a visual workbench for the coding-agent CLIs you already
use: Claude Code, Codex, OpenCode, Antigravity CLI and Pi. It runs on your
computer and opens in your browser. It doesn't talk to any AI service itself:
it starts the CLI you already have installed and signed in, inside a real
terminal, and adds around it what a terminal alone doesn't give you: tabs, your
past conversations, the conversation as easy-to-read cards, a context meter,
the files that changed, a file tree, notes and more.

This guide explains how to use each part of the app and what to do when
something doesn't work. The README covers installing and the big picture, and
the CHANGELOG says what changed in each version.

Button and menu names are given here as they appear in English. If your app
shows another language, the agent of the [help project](#the-help-project)
gives you the names as you see them.

## Contents

1. [Getting started](#getting-started)
2. [The screen](#the-screen)
3. [Working with agents](#working-with-agents)
4. [Separate branches](#separate-branches)
5. [Notes, scheduled messages, narrator and voice](#notes-scheduled-messages-narrator-and-voice)
6. [Backup, two computers and moved folders](#backup-two-computers-and-moved-folders)
7. [Remote access and the Android app](#remote-access-and-the-android-app)
8. [Settings reference](#settings-reference)
9. [Troubleshooting](#troubleshooting)
10. [What each CLI can do](#what-each-cli-can-do)
11. [Privacy and security](#privacy-and-security)
12. [The help project](#the-help-project)

---

## Getting started

### What you need

- **Node.js 20 or later.** To see OpenCode's history and Antigravity CLI's
  conversation titles, 22.13 or later: they're read with the SQLite built into
  Node since that version. With an older Node, everything else works.
- **git**, for the Changes panel and separate branches. Everything else works
  without it.
- **At least one CLI**, installed and signed in, with your account or
  [your own API key](#using-your-own-api-key). None is required in particular.

| CLI | Command it looks for |
|---|---|
| Claude Code | `claude` |
| Codex | `codex` |
| OpenCode | `opencode` |
| Antigravity CLI | `agy` |
| Pi | `pi` |

Agent Workbench doesn't include or download any CLI, and it doesn't modify the
ones you have.

**Platforms.** It's built and used every day on Windows 11 with PowerShell. It
also runs on macOS and Linux. On Linux, installing compiles the terminal
module, so you need `python3`, `make` and a C++ compiler (`build-essential` on
Debian and Ubuntu).

### Install and start

```bash
npm install -g agent-workbench
```

Then, from any folder:

```bash
agent-workbench
```

It prints an address like `http://127.0.0.1:52341/?token=…` and opens it in
your browser. That address is the only way in: the token changes on every
start, and the app only listens on your own computer (`127.0.0.1`). After the
first visit the page keeps working on reload (F5) without the token.

To try it once without installing: `npx agent-workbench`. It downloads about
60 MB the first time, mostly the terminal's native module.

To stop the app, press Ctrl+C in the window where it runs, or close that window
on Windows. That closes the CLIs it opened. Reloading or closing the browser
page doesn't: the CLIs run on the server, not in the page.

### How the app finds your CLIs

At startup the app looks for each command in your `PATH`. The window where it
runs lists what it found, with each CLI's version and a few lines about its
history and status line.

- **One CLI is enough.** With none, the app tells you how to install the first
  one, names the others, and doesn't open sessions.
- **CLIs are looked up when the app starts.** If you install one while the app
  is open, restart the app.
- **A CLI that isn't found keeps its history** in the sidebar, greyed out, with
  its badge.
- **You can leave a CLI out** in ⚙ Settings › CLIs: an unchecked CLI doesn't
  show in the menu or the sidebar, and its history isn't read. That change
  applies when you restart the app.

With more than one CLI, each session shows a small badge with its CLI, and so
do the tabs when the open ones use more than one CLI. The `+` for a new tab lets
you pick one. With a single CLI you see none of this.

### Your first conversation

- **Continue a past conversation:** click it in the projects sidebar. It opens
  with its own CLI.
- **Start one in a project you already have:** the `+` on the project's row.
- **Start one in a new folder:** the new-project button at the top of the
  sidebar opens a folder picker, where you can also create a folder.
- **A new tab next to the current one:** the `+` at the end of the tab bar, or
  Alt+T. It opens in the current tab's folder.

The first time a CLI runs in a folder, it may ask you whether to trust it, or
ask you to sign in. Those questions show in the **CLI** tab of the right
panel, and you answer them there: the app never answers them for you and never
takes part in signing in.

**Tabs come back asleep.** When you open the app, your tabs are restored
asleep: you can read the whole conversation, and no CLI starts until you click
**Open CLI**. A sleeping tab has no CLI running, and its message box stays off
until you open it.

### Using your own API key

All five CLIs accept an API key, paid by use, instead of a subscription. You set
it up in the CLI, not in the app: Agent Workbench has no field for a key, and
never sees yours. Open a tab with that CLI and, in the **CLI** tab of the right
panel:

| CLI | Key from | What to do |
|---|---|---|
| OpenCode | Anthropic, OpenAI, OpenRouter and dozens more | Type `/connect` and choose the provider, then **API key** if it asks how. Paste the key, press Enter, and choose a model with `/models` |
| Pi | Anthropic, OpenAI, OpenRouter and dozens more | Type `/login`, choose **Sign in with an API key** and then the provider. Paste the key, press Enter, and choose a model with `/model` |
| Codex | OpenAI | On its sign-in screen, choose **Sign in another way** and then **Use an OpenAI API key**. Paste the key and press Enter. If you're signed in with ChatGPT, type `/logout` first: Codex closes, and **Open CLI** takes you to that screen |
| Claude Code | Anthropic | Type `/login` and choose **Anthropic Console account**. You sign in from your browser, so there's no key to paste |
| Antigravity CLI | Google (Gemini) | Not in its terminal. Add `"modelProvider": "gemini"` to `~/.gemini/antigravity-cli/settings.json`, put the key in the `GEMINI_API_KEY` environment variable, and start Agent Workbench again. Without the variable, the CLI closes and says so |

- **To paste in the CLI tab**, press Ctrl+Shift+V (Cmd+V on macOS), or
  right-click and choose **Paste**. Ctrl+V goes to the CLI, and may not paste
  text.
- **Never put a key in the message box.** What you write there is saved, and
  what you send goes to the agent and stays in the conversation's history and in
  your [backup](#backup).
- **What you spend shows on the provider's site.** The app shows tokens, never
  money.
- **A key has no [plan usage limits](#the-context-meter-and-plan-usage) to
  show**, and Claude Code's dictation doesn't work with one.
- **The CLIs get the environment variables of the window where Agent Workbench
  runs.** If `ANTHROPIC_API_KEY` is one of them, Claude Code asks once whether to
  use it. If you say yes, you pay with that key and not with your subscription.

These steps are from Claude Code 2.1.358, Codex 0.172, OpenCode 2.2, Antigravity
CLI 1.6 and Pi 1.10. If yours shows something else, follow its own documentation:
[Claude Code](https://code.claude.com/docs/en/authentication),
[Codex](https://learn.chatgpt.com/docs/auth),
[OpenCode](https://opencode.ai/docs/providers/),
[Antigravity CLI](https://antigravity.google/docs/gemini-api/) or
[Pi](https://docs.earendil.com/pi/latest/providers).

---

## The screen

The window has the projects sidebar on the left, the tabs and the conversation
in the middle, the right panel, and a console at the bottom.

### The header

- **The tabs**, one per conversation.
- **⚙ Settings**, see the [settings reference](#settings-reference).
- **⇄ Remote access**, see [remote access](#remote-access-over-ssh).
- **?**, the keyboard shortcuts, with the active CLI's own shortcuts.
- **The theme button:** light, dark or the system's.
- **The sound and notification buttons:** a sound, and optional system
  notifications, when an agent finishes or is waiting for you.

Once per version, a strip below the header asks for a star on GitHub and offers
a way to support the project. **Not now** closes it, and it goes away on its own
after 30 seconds. Once you've opened GitHub from the app, it doesn't ask for the
star again. Both links are always in **?**.

### The projects sidebar

Your projects and their conversations, from every CLI, grouped by folder.

- **Filter projects and sessions** at the top narrows the list by project name
  and session title. With more than one CLI and the backup on, it can also
  search [in conversations](#search).
- **On a project's row**, when you hover over it: **New session on a separate
  branch** (in a git project), **Export to Markdown** (with the backup on),
  **Archive project**, and the `+` for a new session in it.
- **Archive** hides a conversation or a whole project; nothing is deleted.
  **Show N archived** shows them again, and **Restore** brings one back.
  **Archive history…** hides a CLI's sessions from before today in one go.
  One with an open tab or a [scheduled message](#scheduled-messages) can't be
  archived.
- **Hide the projects** folds the sidebar away.
- A project whose folder is gone says **folder not found**, with **Locate
  folder…**; see [moved folders](#moved-folders-and-moving-to-another-computer).
- At the bottom, until you use it or close it, an offer to create the
  [help project](#the-help-project).

### Tabs

Each tab is one conversation with one CLI, in one folder. Its name starts with
the conversation's title and then says where it is: the branch, when the
project has separate branches open, and the folder. The underline is the
project's color. Hovering shows the whole title, the folder, the branch and the
state. Double-click a tab to give it a name of your own, which replaces the
title.

A dot on the tab says what the agent is doing:

| Dot | Meaning |
|---|---|
| working | the agent is working |
| idle | the agent finished and waits for your next message |
| waiting | the CLI is waiting for an answer from you (a permission or a question) |
| sleeping | readable, no CLI open |
| exited | the tab's CLI has closed; **Open CLI** starts it again |

Antigravity CLI publishes what it's doing only with its
[status line](#antigravity-cli-status-line). Until you set it up, its tabs have
no working or waiting dot, and closing one doesn't ask first.

- **Close** with the tab's × or Alt+W. You go back to the last tab you were in.
  If the agent hasn't finished, the app asks first: closing stops its work. If
  the tab has a [scheduled message](#scheduled-messages), it asks whether to keep
  it or cancel it. The conversation stays in the history either way.
- **When it asks, that tab comes to the front**, in case you meant to read it:
  **Don't close** leaves you there, and closing it takes you back to the tab you
  were in. On a phone you stay in the list of tabs.
- **The ×** shows on the current tab and on the one under the mouse. When the
  tabs get very narrow, only the current one has it, so a click on another
  always opens it, and that × always asks first.
- **Alt+← / Alt+→** (or Alt+PgUp / Alt+PgDn) move to the previous or next tab.
- **Shift+Tab**, outside the terminal, goes back to the previous tab.
- **Reloading the page stops nothing.** The CLIs run on the server; the page
  reconnects to them.

### The conversation

The messages as cards, live, with tool calls folded.

- Older messages load as you scroll up. **↑** jumps to your previous message,
  **↓** to the end.
- Copy any message or code block.
- **Reply** to a message of the agent, as in a chat app. The button is at the
  bottom of the message, next to the time; on a computer it shows when the mouse
  is over the message. The message goes quoted above what you write. Select part
  of it first to quote only that part. In a message you sent, a click on the
  quote takes you to the original.
- A file of the project that the agent names opens in the Files tab with one
  click, and a folder opens in the system's file explorer.
- An image or an MP4 video the agent names, in the project or outside it, shows
  as a thumbnail under the paragraph that names it. Click an image to see it
  large, or a video to play it with sound; the folder button shows it in the file
  explorer. If the file changed after that message, it has no thumbnail: it would
  show something else. A video your browser can't play has none either. In both
  cases, the link in the text works as always.
- A folder or a file outside the project that the agent names opens in the
  file explorer, with the file selected: the app never opens or runs the file.
  A link to a file outside the project shows only its name: hover it to see
  where it is. On a phone the thumbnails show, but nothing opens in the
  explorer.
- A row at the bottom says when your message reached the CLI and whether the
  agent is still working.
- Depending on the CLI, the agent's questions show as cards you answer right
  there. Whatever the app can't show as a card stays in the **CLI** tab.

**The bar above the conversation** has, depending on the CLI:

- the [context meter](#the-context-meter-and-plan-usage), and next to it your
  plan's usage limits;
- the mode, model and effort pickers;
- the magnifier, to search the conversation;
- **aA**, the font size;
- the speaker of the [narrator](#narrator);
- the button to [continue with another CLI](#continue-with-another-cli), and
  the one to move the conversation to a [separate branch](#separate-branches).

When the bar doesn't fit, it drops its less important parts first.

### The message box

- **Enter** sends; **Shift+Enter** starts a new line, and continues a numbered
  or bulleted list. On a touch screen, Enter starts a new line and the send
  button sends.
- **Paste images** with Ctrl+V, or drag them in. **Attach a file** with the
  clip: a log, a PDF, a document or an image.
- **Long pasted text** is kept as a tidy chip.
- **The message you're replying to** sits above the text. Its × removes it, and
  replying to another message replaces it. A quote alone isn't sent: write
  something, or attach a file. A command, such as `/compact`, goes without the
  quote, which stays for your next message.
- **What you're typing survives** closing the app, and shows up live in every
  open window.
- **Stop** (or Esc) interrupts whatever the CLI is doing.
- The voice controls and the scheduling clock sit in its bar; see
  [voice](#voice) and [scheduled messages](#scheduled-messages).
- With Claude Code, the suggestion the CLI shows in its own box can be accepted
  in the message box.


### The right panel

Alt+P (or **»**) hides or shows the whole right column, including the console
below; running terminals keep running and come back as they were. Its tabs:

- **CLI**: the CLI's real terminal. Everything you type there goes straight to
  the CLI. Its permission prompts and menus show here. **Widen the column**
  when the CLI needs room to draw diffs and tables.
- **Changes**: the branch, the changed files by group, and each file's diff;
  also the [separate branches](#separate-branches) of the project.
- **Files**: the project's file tree, with search by name and a preview with
  syntax highlighting. Open several files at once, each in its own tab;
  Markdown opens formatted, and so do [web pages](#web-pages). One click puts a
  file's path in your message.
  Images show right there, and so do PDFs in a desktop browser. In a PDF,
  Ctrl+click (⌘+click on a Mac) opens a link in another browser tab, as the line
  below it says; its × hides that line on that device. Videos don't play in this
  tab: **Open with the default app** opens them in your own player or editor, and
  the ones the agent names play in the conversation. If a file you're
  reading changes on disk, the viewer tells you and shows the new version when
  you ask. You can [edit a text file](#editing-a-file) and save it. Right-click a
  file or a folder to copy its path or to **Open with the default app**, which
  does the same as double-clicking it in the file explorer: a program or a
  script runs.
- **Plans**: the plans and `.md` documents the conversation wrote, rendered. One
  click puts a document's path in your message. If a plan changes on disk while
  you read it, the viewer tells you.
- **Memory**: the [shared memory](#shared-memory-between-clis) between CLIs.
- **Notes**: a scratchpad; see [notes](#notes).

Changes, Files, Plans, Memory and Notes can be hidden in ⚙ Settings › Panels
and console. The CLI tab is always shown.

### Editing a file

In the Files tab, a text file (a `.env`, for instance) can be edited and saved
right there. If the agent changed it while you were editing, nothing is
overwritten: the viewer shows you the new version and you move your changes to
it. Only the contents of a file that already exists are saved: nothing is
created, renamed or deleted, and nothing is written in a CLI's own folder.

### Web pages

In the Files tab, an HTML file opens formatted, like Markdown, and **Source**
shows its code. The page runs with its own styles, scripts, images and fonts
from the project, in a closed view:

- **No internet.** What the page asks from the internet isn't loaded: a Google
  font, a library from a CDN, a map. The line below then says **Incomplete
  view**, in amber: hover over it, or tap it, to see what's missing and where
  it comes from. It isn't a design error, and there's nothing to ask the agent
  to fix: with the default app the page shows complete. A font saved in the
  project does show.
- **Nothing is saved.** What you type in the page, or what it stores, is gone
  when you leave it.
- **Links.** One to another page of the project opens it in another tab of
  Files. One to the internet or to an email address opens nothing, and nothing
  is downloaded: the line says so.
- **Search** works in **Source**.
- **Open with the default app** is always in the line below, and opens the page
  in your browser. It isn't there on a phone or another computer.

The formatted view needs Chrome or Edge, version 159 or newer, on a computer:
it's where the browser closes every way out to the internet. In Firefox, Safari
and other browsers, and on a phone, the file opens in Source and the line says
so.

Two kinds of file open in Source, because formatted they would look blank: a
piece of a template, and the first page of an app that has to be built (one
that asks for `/src/main.tsx`, for example). You can still switch to
**Formatted**.

If a page freezes, the app keeps working. The next page you open can take about
10 seconds to show, and says so: **The page didn't start. Trying again in a few
seconds…**

### The console

Your system's terminal at the bottom, in the project's folder: PowerShell, cmd
or Git Bash on Windows; bash or zsh on macOS and Linux. Open several; collapse
the console and they keep running; each terminal's × ends its process. Choose
which shell opens in ⚙ Settings › Panels and console, or hide the console
there (hiding it closes the open terminals). On Windows, Ctrl+V pastes text in
the console, as in Windows Terminal.

Opening or choosing a terminal puts the keyboard in it. Switching to another tab
puts it back in the message box, even if that tab has the console open: click the
console to type in it.

### The context meter and plan usage

**The context meter** shows how much of the model's context window the
conversation is using: tokens, never money. Hover over or focus it and its
label becomes **Compact**, which asks the CLI to compact the conversation.
From 70%, the label and the button take turns while the agent is idle. If the
meter says the model is unrecognized, it shows the tokens but not the window
size.

**Plan usage limits**, next to it, show how much of your plan's limits you've
used and when they reset:

- **Claude Code** publishes them only through its status line: click
  **Configure** next to the meter and follow the dialog. Only with a
  subscription plan, not with an API key.
- **Codex** needs nothing: it writes them in its own history.
- **Antigravity CLI** shows them with its
  [status line](#antigravity-cli-status-line). Its Gemini models have their own
  limits, and Claude and GPT models have others: the meter shows the ones of the
  model in use. Hover over it to see them all.
- **OpenCode and Pi** don't publish them.

The Claude Code status line runs a small script kept in the app's own folder.
It saves only the two limits and the session's id, and prints them as a short
line at the bottom of the CLI. Claude Code allows a single status line, so
this one replaces any other you have. The app doesn't edit Claude Code's
settings file: you paste the line yourself, or **Ask the agent to set it up**
opens a new Claude Code tab and sends it the request.

### Keyboard shortcuts

| Keys | Action |
|---|---|
| Alt+T | New tab (with separate branches, it asks which one) |
| Alt+W | Close the tab and go back to the last one you were in |
| Alt+← / Alt+→ (or Alt+PgUp / Alt+PgDn) | Previous / next tab |
| Alt+P | Show or hide the right panel |
| Shift+Tab, outside the terminal | Back to the previous tab |

The app uses Alt because the browser keeps Ctrl+T, Ctrl+W and Ctrl+Tab for its
own tabs and never passes them to the page. Every other key (Esc, Ctrl+C,
Ctrl+R, Ctrl+O, the arrows, Alt+V to paste images) reaches the CLI untouched.
The **?** button in the header lists them all, with the active CLI's own
shortcuts.

---

## Working with agents

### Sending, the queue and editing it

Send from the message box. A message you send while the agent works waits at
the end of the conversation, marked as queued, with its images. Depending on
the CLI:

- **Force send now** makes the agent read it right away.
- **Edit** (or ↑ in the empty message box) brings it back to the box to fix it.

When you **reply** to a message, the agent gets your text first and the quoted
message below it, after the line `[In reply to your message]`. It works with
every CLI, and the quote comes back with your message when you stop it, edit it
or go back.

On older versions of Windows, Codex and Antigravity may drop some symbols
from what the app sends them, such as arrows, curly quotes and long dashes.
The words arrive whole.

A message you send while the agent is free shows as **sent** until the agent
starts answering. With Claude Code, and with Codex 0.172 or newer, its **Edit**
stops the agent and brings the message back to the box.

### Stopping and going back

- **Stop** (or Esc) interrupts the agent.
- **With Claude Code**, a message you stop before the agent starts comes back to
  the box so you can fix it.
- **↩ on a message** goes back to before it, and brings the message back to the
  box so you can edit it:
  - **Claude Code** offers **Undo conversation and code** or **Conversation
    only**. Changes made by hand or with console commands are not undone.
  - **Codex** (0.172 or newer) undoes only the conversation: the files stay as
    they are.
  - **Antigravity CLI** (1.6.4 or newer, with its status line) undoes only the
    conversation: workspace and artifact files stay as they are.

### Images and files

Paste or drag images into the message box, and attach any file with the clip.
The app keeps them in the system's temp folder and passes them to the CLI.
Pi doesn't attach what you paste: an image travels as a file path that the
model opens itself.

### Modes, model and effort

The pickers in the conversation bar depend on the CLI:

- **Claude Code**: the mode (such as Manual, Accept edits or Plan), the model
  and the effort.
- **Codex**: the model and the permissions, depending on your Codex version.
- **Antigravity CLI**: the mode, the model and the effort. The app changes the
  mode watching the CLI's screen: if a menu is open there, answer it or close it
  first. If the app says the CLI doesn't offer that mode right now, it has
  usually just opened, and one of its modes takes a few seconds to show up: try
  again. If it says the mode couldn't be confirmed, it stopped rather than
  guess: change it yourself in the **CLI** tab, with Shift+Tab. The models are
  your account's, and the app asks the CLI for them when you open a tab: a new
  one can take a few seconds to show up. The effort picker offers the levels of
  the model in use, and doesn't show if it has none. Changing the model keeps
  the level, or the closest one the new model has.
- **Pi**: the model and the thinking level. Pi has no permission modes.
- **OpenCode**: none in the app; use the CLI's own commands.

**Auto** mode doesn't skip every permission prompt. Antigravity CLI opens new
tabs in **Accept edits** by default, and even when switched to **Auto** it still
asks before commands it considers risky, external (such as network tools), or
outside its terminal sandbox. On an approval card, **Persist to settings.json**
saves the full prefix of that specific command (including IDs or flags), so
running it again with different arguments asks again. To allow a whole family
of commands permanently, configure broader rules inside the CLI itself (type
`/permissions` in the **CLI** tab, or add `permissions.allow` entries in
`~/.gemini/antigravity-cli/settings.json`; on Windows PowerShell, use
`command(regex:...)` rules so arguments match) or enable `enableTerminalSandbox`
via `/config`. If you want Antigravity CLI to run without any permission
prompts, you can choose **Skip permissions** (in red) in the mode picker: after
you confirm, Agent Workbench relaunches the CLI in the same conversation with
`--dangerously-skip-permissions` (which also disables the terminal sandbox). You
can also set **Mode when opening …** in ⚙ Settings › CLIs. Agent Workbench never
edits any CLI's `settings.json`.

To start every new conversation with a given model or effort, use ⚙ Settings ›
CLIs: **Model when opening …** (Claude Code 2.1.335 or later, Antigravity CLI
1.6.4 or later) and **Effort when opening …** (Claude Code 2.1.332 or later,
Antigravity CLI 1.6.4 or later). **Its own setting** leaves the choice to the
CLI. The model applies to conversations that start from then on; one that
resumes keeps the model it was using. The effort applies to tabs that open or
wake from then on (on Claude Code, Max takes longer and uses more of your
quota; on Antigravity CLI, it uses the levels of the chosen model or the
closest one if the model changes).

### Continue with another CLI

With more than one CLI, the **Continue with** button (↪) continues a
conversation with another CLI in the same folder. The new agent starts from a
transcript of the last turns, with instructions to preserve completed work,
referenced plans and pending approvals. It's not the original context: the
continuation stays editable in the message box, so you can add instructions
and choose the model before sending.

Conversations kept only in the [backup](#backup), or belonging to a relocated
project, can also continue with the same CLI, in a new session.

### Search

- **Filter projects and sessions**, at the top of the sidebar, filters by
  project name and session title.
- **In conversations** searches the text of everything the backup copied, from
  every CLI, ignoring case and accents (press Enter). It shows up with more
  than one CLI, once the backup has copied something.
- **The magnifier** in the conversation bar searches the open conversation:
  what was said, not the commands and the tools' output.
- **Files** searches the project's files by name.

### Notifications

A sound when an agent finishes or is waiting for you, with its volume next to
it. System notifications are optional: turn them on with their button in the
header, and allow them in the browser if it asks. They show only when the
window isn't in view.

### Shared memory between CLIs

Each CLI keeps what it learns about a project in its own place, and the others
can't see it. The **Memory** tab sets up one memory for all of them: notes in
the project's `.agents/memory/` folder, which every CLI reads and writes
through `AGENTS.md` and `CLAUDE.md`.

**Preview changes** shows, file by file, what would be written, and nothing is
touched until you confirm. Setting it up imports the memory Claude Code
already had for that project. The app doesn't edit each CLI's global settings:
it gives you the snippet to paste yourself.

**Ignore the memory or Track it?** Ignoring is recommended, also in a private
repository: the notes stay out of git, the app's backup copies them too, and
when two separate branches add notes, the app combines them. With **Track it**
they're committed like any other file: whoever can open the repository reads
them, and they stay in its history even after you delete them. Choose it only
in a private repository, when other people, or agents that work from a clone,
need the notes. Two branches that each add a note then conflict in `MEMORY.md`,
and the agent has to resolve it. In a repository that already ignores the
memory, **Track it** changes nothing until you remove that rule from
`.gitignore`.

Cloud sessions, like Claude Code on the web or Codex in the cloud, run outside
the app, on their provider's machines and from a new clone of the repository:
what git ignores, such as these notes or a `.env`, isn't there. To work from
somewhere else on your own computer, with all its files, use
[remote access](#remote-access-over-ssh).

**If the tab says a file has an outdated block,** the app changed the text it
writes there to point each CLI to the memory, and this project still has the
older one. The memory keeps working. **Update the bridge** replaces only that
block, after you preview the change: it doesn't copy the rest of one file into
the other, and your notes aren't touched. If git tracks that file, the change
shows in the Changes tab, for you to commit.

With no saved preference, the Memory tab is visible when more than one CLI is
available; otherwise, show it from ⚙ Settings › Panels and console.

---

## Separate branches

A separate branch is a git branch in its own folder, next to the project, in
`<project>.worktrees`. Its agent works there without touching the main folder
or the other branches, so several agents work at once without stepping on each
other. Projects where you never open one stay as they are.

### A branch from start to finish

1. **Open it:** **New session on a separate branch**, with the branch icon on
   the project's row or in the Changes panel; or **Branch**, in the
   conversation bar, to take a conversation under way there with all its
   context.
2. **Its agent works and commits** in the branch's tab. The app never commits:
   ask the agent.
3. **If you want, Ask for a review:** another CLI reads the branch and answers
   with a verdict.
4. **If the base moved ahead** (another branch was merged, or someone committed
   in the main folder), **Catch up**: the branch's agent brings it in with a
   rebase.
5. **Merge into main** (or into the branch's base), in Changes. The window
   shows the plan first. When it's done it says **✓ Done: main now has the
   branch's 3 commits**, and goes on, in the same window, to removing the
   branch.
6. **Remove the separate branch**, with **Keep in the main folder** checked:
   the conversation carries on in the main folder with all its context, and the
   branch's folder goes away. Merging alone doesn't move you: until the branch
   is removed, its tab keeps working in the branch's folder.

### Opening a branch

- **New session on a separate branch**, in the Changes panel or on the
  project's row in the sidebar, opens a dialog:
  the CLI, a new branch from the one you choose (or a branch that already
  exists), and the folder. It shows the git command before running it.
- **Ignored notes:** instructions and memory files that the repository ignores
  (like `CLAUDE.md` or `.agents/memory/`) are copied into the branch, and so is
  what a `.worktreeinclude` file asks for, up to a limit. Uncommitted changes
  in the main folder don't go to the new branch: it starts from the last
  commit.
- **Move this conversation to a separate branch** (**Branch** in the
  conversation bar, in Changes, and on open conversations in the sidebar) moves
  a conversation under way to a branch folder. With Claude Code, Codex and
  OpenCode, it continues whole and its CLI reopens on the branch; with
  Antigravity CLI and Pi, it opens a new session on the branch with the previous
  history shown above the thread, places the transcript and branch instructions
  (plus any optional request to bring over uncommitted changes) in the message
  box ready to send, and closes the old tab.
- **Open**, on a branch's row in Changes, goes to its tab, or opens a new
  conversation in its folder.

Once a project has separate branches, the `+` for a new tab and the one on the
project ask which one to open, with the main folder first.

In a branch, the message box of a new conversation starts with a line for the
agent, not yet sent, saying where the main folder is: files git ignores, like
an `.env`, stay there.

### What a branch's row says

Changes › **Separate branches** lists the main folder and the repository's
other folders, each compared with the branch it came out of, its base:

- **2 uncommitted:** files its agent hasn't committed. They don't go into a
  merge, and they stop a removal.
- **3 commits ahead:** commits the base doesn't have yet.
- **main has 2 new commits:** the base moved ahead since the branch came out of
  it. **Catch up** before merging.
- **conflicts in 2 files**, or **no conflicts:** what merging would run into,
  worked out without touching the repository.
- **fix-login touches it too:** another branch changes the same files, the
  early warning that two agents are working on the same code.
- **already in origin/main:** the branch's commits already reached the remote,
  because the agent pushed them. **Merge into main** still brings your local
  main up to date.
- **✓ Merged into main**, in green: the branch made commits, and main has every
  one of them. Below it, **Removing it loses no commits: they're already in
  main**, when nothing is left uncommitted. A branch that only caught up with
  main, without commits of its own, doesn't say it: it says **no changes**, or
  how many files are uncommitted.
- The last review, if there was one: **Codex review: ready to merge**, **asks
  for changes** or **in progress**.
- **folder removed:** a branch the app created, whose folder was removed and
  that is still in the repository. **Delete branch** deletes it, only if it's
  merged.

The buttons (**See changes**, **Ask for a review**, **Catch up**, **Merge into
main**, **Remove**) are only on the branches the app created on this computer.
The others (made with git, with a CLI's own branch mode, or on your other
computer) show their state and **Open**.

### Following, reviewing and merging

- **See changes:** what the branch brings against its base, its commits and
  files, read only.
- **Ask for a review:** another CLI reviews the branch in its folder, without
  touching it, and answers with a verdict. **Send to the branch** leaves the
  reviewer's answer in the box of the branch's tab, without sending it.
- **Catch up:** leaves in the branch's box, without sending it, the request to
  bring in the base with a rebase that its agent runs.
- **Merge into main** (or the branch's base): moves the base up to the tip of
  the branch with `git merge --ff-only`, without creating commits. It shows the
  plan first, and says what blocks it: the base moved ahead (catch up first),
  uncommitted changes in the base's folder that the branch touches (commit or
  undo them there first), or nothing to merge. The notes the branch changed
  come back with it; one that can't be combined on its own stays in the branch
  until you remove it. **The files of these tabs change** lists the tabs and
  consoles open in the base's folder: merging changes their files under them,
  so it's best done while the agents there aren't working.

### Removing a branch

**Remove** shows, before doing anything, what will happen. After **Merge**, the
same window goes on to this plan with a single **Remove the separate branch**
button, and closes by itself when everything went as planned.

- **Uncommitted work blocks it.** **Ask the agent to commit it** leaves that
  request in the branch's box. New files that were never committed can be lost
  on purpose, with **Remove and lose these files**.
- **Notes come back.** The ignored notes the branch changed go back to the main
  folder. If a note changed on both sides, the two versions are merged the way
  git merges code, and you only choose where both changed the same lines, or
  when the note didn't exist yet when the branch was opened and both folders
  wrote their own: there's no original to compare them with. **Ask the agent
  to combine them** leaves that request in the branch's tab, for you to send;
  **Remove and lose those changes** keeps the main folder's version.
- **Conversations:** under **Keep in the main folder**, each conversation open
  on the branch has its own checkbox, with its name. For Claude Code, Codex and
  OpenCode, the checked ones move whole to the main folder and their CLI opens
  again there; for Antigravity CLI and Pi (which keep the old folder on resume),
  the checked ones continue in a new session in the main folder with the prior
  conversation shown above the thread. Unchecked ones close. They come checked
  when the branch is merged, except a review's.
- **The branch itself** is deleted if it's merged or has no commits of its own;
  otherwise it stays saved in Changes, to merge it or open it again. If it was
  going to be deleted and stayed, the window says why.
- **Its copy on GitHub** (or on any other remote), if it was ever pushed, stays
  there: the app never connects to it. **Ask the agent to delete its copy on
  GitHub too**, unchecked by default, leaves that request in the box of the tab
  you're looking at, or of one in the main folder, for you to review and send.
- Scheduled messages in its conversations are cancelled, also the ones you kept
  when you closed their tab, and the dialog says so.

A conversation of a removed branch stays in the sidebar, crossed out and
marked **removed**. Clicking it opens the conversation in read-only mode so you
can read its history and continue it in the main folder with ↪. **Reopen the
branch** takes the branch out again (at the commit where it ended, if it was
deleted) and resumes the conversation there; ↪ with the same CLI continues it
whole in the main folder (Claude Code, Codex and OpenCode) or in a new session
with the previous conversation shown above the thread (Antigravity CLI, Pi, and
any cross-CLI continuation).

The app never commits, pushes or rewrites history: the agents make the
commits, in their terminal. The only git commands that write are the ones
these dialogs show: `git worktree add`, `git worktree remove` (never with
`--force`), `git branch -d` or `-D` (only for a branch the app created, once
its base has all of its commits) and `git merge --ff-only`.

`-D` isn't there to force anything. `git branch -d` doesn't compare the branch
with its base, but with its copy on the remote, or with the branch open in the
main folder. If you pushed the branch and it caught up with main afterwards,
that copy is old, and git refuses with "not fully merged" even though main has
everything. In that case the window shows `-D`, and the app checks again, right
before running it, that the base has every commit.

### Questions about branches

**Should I merge with the app, or ask the agent to do it?** With the app.
**Merge into main** shows its plan before touching anything, brings back the
notes the branch changed, and in the same window removes the branch and moves
the conversation to the main folder. If the agent merges or pushes on its own,
nothing breaks: the row says so (**✓ Merged into main**, or **already in
origin/main**), and what's left is **Remove**, after a **Merge** in the second
case.

**The merge window says some notes "changed on both sides and can't be combined
on their own". Is it safe to merge?** Yes. They're notes git ignores, like the
ones in `.agents/memory/`, not your code: the commits go in as the window says,
and those notes stay as they are on both sides. It happens when both folders
changed the same lines of a note, or when a note was written in both after the
branch was opened. You choose when you remove the branch: **Ask the agent to
combine them** leaves that request in the branch's tab, for you to send, and you
click **Remove** again once the agent is done; **Remove and lose those changes**
keeps the main folder's version and drops the branch's. If you're not sure
which one is newer, open both before choosing.

**I merged, but I'm still in the branch's folder.** Merging moves main forward;
it doesn't move your conversation. Removing the branch does, with **Keep in the
main folder** checked. If removing stopped (uncommitted files, notes changed on
both sides, a program with the folder open), the merge is done anyway and the
row says **✓ Merged into main**: sort out what stopped it, and click **Remove**
on the row.

**Will I lose my work if I remove the branch?** Not its commits: look for **✓
Merged into main** and **Removing it loses no commits**. Uncommitted files stop
the removal, with a button to ask the agent to commit them. A branch that isn't
merged isn't deleted: only its folder goes, and the branch stays in Changes, to
merge it or reopen it. Its conversations can always be reopened from the
sidebar.

**"Merge into main" disappeared.** The branch has no commits that main lacks.
Either it's merged (the row says **✓ Merged into main**), and only **Remove** is
left, or its agent hasn't committed its work yet: the row says **2 uncommitted**,
and there's nothing to merge until you ask the agent to commit it. If the merge
window ended with something in red, that was the removal stopping, not the merge
failing.

**Two branches changed the same file.** The rows warn early (**touches it
too**, **conflicts in…**). The first branch merges normally. Then the second
one says **main has 1 new commit**, and its merge plan says **main moved ahead:
catch up first**. **Catch up** leaves its agent the request to rebase onto
main, naming the files that conflict; the agent resolves them in its terminal,
and **Merge** works again. The app doesn't resolve conflicts or rebase on its
own. Ignored notes are combined by the app; only lines that both sides changed
go to the agent.

**The agent pushed the branch to the remote itself.** The row says **already in
origin/main**, and the merge window explains that merging only brings your
local main up to date, without creating commits or pushing anything. Merge,
then remove. The app only knows what this computer last pushed or fetched: it
never connects to the remote.

**I want to merge into another branch, not the one it came from.** The app
merges only into the branch's base, the one its row names. To bring it into a
different branch, ask its agent to rebase it onto that branch and merge it
there, in its terminal; then remove the separate branch from the app.

**A branch has no Merge or Remove buttons.** The app acts only on the branches
it created on this computer. Branches made with git outside the app, with a
CLI's own branch mode, or on your other computer show their state and
**Open**: merge or remove them in a terminal, or on the computer that created
them.

**Old branches I don't need: are they on GitHub?** The list in Changes comes
from git on your computer, not from GitHub: the folders git keeps for the
repository, plus the app's branches whose folder was removed (**folder
removed**). The app never pushes, and never deletes anything on the remote.
Remove a branch the app created with **Remove**, and a **folder removed** one
with **Delete branch**, if it's merged. The others, with git in a terminal, or
ask an agent.

**I removed a branch, and it's still on GitHub.** The app deletes the branch on
this computer only. To delete the copy too, check **Ask the agent to delete its
copy on GitHub too** in the same window: the agent first checks that nothing is
lost there. If the window says **On GitHub, main doesn't have this work yet**,
push main first: until then, that copy is the only place on GitHub with that
work. If you already removed the branch, ask any agent of the project to delete
its copy with `git push origin --delete` and the branch's name.

**The agent on a branch can't find `.env` or other files git ignores.** They
stay in the main folder: only the ignored instructions and memory are copied,
plus what `.worktreeinclude` asks for. A new conversation on a branch starts
with a line for the agent, not yet sent, that says where the main folder is,
and moving or continuing a conversation onto a branch adds it too. Without it,
tell the agent where the main folder is.

**A branch from my other computer doesn't show up.** With the backup folder
shared between both (see [Two computers](#two-computers)), each computer
publishes its branches there: the `+` offers them and their conversations show
up on them, if the branch's folder synced too. Merging and removing a branch
stay on the computer that created it.

---

## Notes, scheduled messages, narrator and voice

### Notes

A scratchpad in the last tab of the right panel, to jot down an idea without
leaving what you're doing.

- **+** opens a note. Paste or drag images and files into it; **Download
  file** saves an attachment. Shift+Enter continues a numbered or bulleted
  list.
- **To message box** puts the note and its attachments in the message box of
  the tab you're in, to add to it and send it to that conversation.
- **The send button on a note** starts a new conversation in the current tab's
  project and sends it the note, with Claude Code, Codex or Antigravity CLI. If
  the CLI isn't ready in time, the app tells you and leaves the note for you to
  send.
- **Closing a note deletes it**, with its attachments, after asking.
- With the backup on, your notes travel to [another computer](#two-computers).

### Scheduled messages

The clock in the message box sends what you wrote on its own, on the day and
at the time you choose, in the same conversation. **It's off by default:**
turn it on in ⚙ Settings › Scheduled messages.

- **Schedule:** write the message first: with the box empty, the clock is off.
  Then the clock, next to the clip, offers **In an hour**, **Tomorrow at 9 AM**,
  or a day and a time, with today already chosen. Up to 30 days ahead. Only
  text: remove images and files first. Schedule from a tab with its CLI open.
- **In the conversation**, a scheduled message waits at the end with its time,
  **Send now** and **Cancel sending** (which puts the text back in the box).
  The tab shows a small clock.
- **At that time**, if the CLI is open and idle, it sends. If the agent is
  working, it waits for it to finish. If the tab is asleep, it opens its CLI
  first.
- **More than an hour late** (the app was closed, the computer asleep), it
  isn't sent on its own: it shows **Not sent**, with **Send now**. If you had
  closed its tab, the tab comes back to show it.
- **Closing the tab** asks what to do with its scheduled messages:
  - **Close and keep it scheduled:** at that time, the app opens the conversation
    in a tab on its own and sends the message, without taking you out of the tab
    you're in. You can also close the app and open it again before that time.
  - **Close and cancel sending:** it won't be sent.
- **While its tab is closed**, a line at the top of the projects sidebar shows the
  next message and its time, and the conversation's row shows a clock. Click
  either one to read it, **Send now** or **Cancel sending**, which leaves the text
  in that conversation's message box for when you open it.
- **Turning the setting off** doesn't delete anything: what you scheduled stays
  paused until you turn it on again.
- With Antigravity CLI, the clock shows up once you set up its
  [status line](#antigravity-cli-status-line).

Two copies of the app open at once never send the same message twice.

### Narrator

The speaker in the conversation bar reads aloud what the agent of that tab
writes and asks, so you can follow it while you look at something else.

- **What it reads:** the agent's text and its questions, from the next thing it
  says. It skips tools, their results, your messages and the agent's
  reasoning; code blocks and tables are announced, not read. It also tells you
  when the agent is waiting for you (with Antigravity CLI, once its
  [status line](#antigravity-cli-status-line) is set up).
- **One tab at a time**, in the whole app. Turning it on in another tab, or in
  another window, moves it there, and only that window speaks; the others show
  the speaker dimmed, and a click brings it to them.
- **It waits while the microphone is on**, so your dictation doesn't pick it up:
  when you finish dictating, it goes on where it stopped. What's said in a live
  conversation with that tab isn't read again. It also waits while you play a
  video from the conversation.
- **Skip this message** shows next to the speaker while it speaks. The narrated
  tab has a small speaker on it; clicking it silences what it's saying without
  turning the narrator off.
- **Voice and speed** in ⚙ Settings › Narrator, with **Try it**.
- **Only voices installed on your computer** are used, so the text never leaves
  it. The voice follows the app's language; if your computer has none for it,
  the app tells you how to add one (on Windows, Settings > Time & language >
  Speech > Add voices) and lets you use another one anyway. After installing a
  voice, restart the browser so it can see it.
- Browsers only let a page speak after you interact with it: if the narrator
  was on when you reloaded, click anywhere to hear it.
- **Not available inside the Android app.**

### Voice

Voice uses the CLI's own audio support, on the computer that runs it, with
that computer's microphone and speakers. Agent Workbench doesn't record audio
or transcribe it itself.

| CLI | Dictation | Live conversation |
|---|---|---|
| Claude Code | yes | no |
| Codex | no | yes, 0.166 or newer |
| Antigravity CLI | yes | yes |

Availability depends on the CLI's version and setup.

- **Dictate:** hold the dictation button, or hold Space for a second in the
  message box. What you say comes back to the box, for you to review and send.
  With Claude Code, it shows in the box as you speak.
- **Live conversation** has its own button: click to start, click again to end.
  It also ends when you switch to another tab or window, so the microphone isn't
  left on. If it ends on its own, the button turns off and the app says so. With
  Antigravity CLI, what you say and what it answers also show in the
  conversation. Small talk shows along with your next request; what's said after
  the last one doesn't show.
- **With Antigravity CLI, a request waiting for your answer goes first.** The
  CLI can't end a live conversation until you answer: the button stays red, the
  app says the microphone is still on, and it ends by itself once you answer. If
  the request appears while you dictate, the dictation stops there, and what you
  had said comes to the box once you answer.
- **Claude Code's dictation has to be turned on once on each computer.** While
  it's off, the app says so and offers **Turn on**, which sends the command to
  the CLI (wait for the agent to finish first). The dictation's language is
  set in the CLI. It needs a Claude subscription: it doesn't work with an
  [API key](#using-your-own-api-key).
- Resolve any open prompt in the CLI before dictating.
- Voice controls work only on the computer running the app, not from a paired
  device.

---

## Backup, two computers and moved folders

### Backup

Each CLI owns its history, and it can change its format, prune it, or be
uninstalled. The backup keeps a copy of your conversations (messages, tool
calls and results, images, and each project's memory) in a folder of yours, in
files you can read without the app. It can include your notes too.

- **It's off by default.** Open it with the backup button at the top of the
  sidebar, or from ⚙ Settings › More, and **Turn on** starts it.
- **What it copies:** everything in the sidebar that isn't archived. It copies
  a conversation again a minute after it stops changing, or when you close the
  app. **It never deletes** a file from its folder.
- **Where:** by default in the app's configuration folder: `vault` inside
  `%APPDATA%\agent-workbench` on Windows, `~/Library/Application
  Support/agent-workbench` on macOS, and `~/.config/agent-workbench` on Linux.
  **Change folder…** copies it to another one (a synced folder, another drive)
  without overwriting anything, and leaves the old one as it was. Choosing a
  folder that already holds a backup turns it on by itself.
- **Include the notes**, on by default, copies your notes as well.

With the backup on:

- Conversations a CLI no longer has stay in the sidebar, marked as backup, and
  open as Markdown.
- Any project can be exported to Markdown.
- With more than one CLI, the sidebar filter can search
  [in conversations](#search).

If you put the backup in a synced folder or a repository, your conversations
and notes go with it.

### Two computers

If two computers share the backup folder through a sync service:

- **Conversations** of each one show up in the other's sidebar on their own,
  marked as backup, and the ↪ button continues them there, also with the same
  CLI.
- **Separate branches:** a conversation you moved to a separate branch shows
  up on it, and the `+` offers the branches of both computers, if the branch's
  folder is there too. Only the computer that created a branch can merge or
  remove it from the app.
- **Notes:** another computer that shares the backup offers to **Import** them
  at the top of its Notes tab. An imported note stays the same on both: what
  you change on one reaches the other, with **Undo** next to it. If both
  changed, the two versions are merged, or kept as two notes if they clash.
  Closing a note doesn't close it on the other computer, which tells you and
  lets you choose.

Let the sync service finish before opening the app on the other computer:
what hasn't arrived yet can't show up.

### Moved folders and moving to another computer

Conversations remember the folder they ran in. If a project's folder moved, or
you're on a new computer, the project shows **folder not found**.

- **Locate folder…** (in the project's menu) points the project to where it is
  now. Before anything is saved you see how many conversations move (the ones
  in subfolders go with it). Tabs open in the old folder have to be closed
  first.
- **Nothing is copied or deleted:** only the project's folder changes in this
  app. The old conversations open as Markdown, or continue in a new session in
  the new folder (↪), with their last turns as context.
- **Change location…** and **Remove association** are under the project's name.
- The location is saved on this computer only. It isn't available from a
  phone or a paired computer.

To move to another computer:

1. **On the old computer**, restore any archived conversation you want to take
   (the backup skips what's archived), turn the backup on and wait until
   nothing is pending. In each project's Memory tab, import Claude Code's own
   notes: they're stored under the old folder's name.
2. **Copy the backup folder and your project folders.** Copy the folders, not
   a `git clone`: `.agents/`, `AGENTS.md` and `CLAUDE.md` usually aren't in
   git. Copy each `<project>.worktrees` folder too. Leave out `node_modules`
   and Python environments, and install them again.
3. **On the new computer**, install your CLIs and sign in, start the app, and
   in the backup choose **Change folder…** and pick the copied one. Your SSH
   keys, credentials and each CLI's own settings don't travel with the
   projects: copy them or set them up again.
4. **Locate folder…** on each project.
5. **Import** your notes at the top of the Notes tab.

### Importing other history

Two one-time importers bring in history from tools the app doesn't read: the
chats left over from Gemini CLI, and what can be read from Antigravity IDE
conversations. They run from the source code (`pnpm vault:import`) and write
nothing without `--write`. The README has the details.

---

## Remote access and the Android app

### Remote access over SSH

Leave Agent Workbench running on one computer and use it from another one, or
from a phone, in its browser, with no CLI installed there. **The app is never
opened to the network:** it still listens only on `127.0.0.1`, and the other
device reaches it through an SSH tunnel. **It's off by default.**

1. **On the computer that runs the app, once: turn on its SSH server.** It
   needs administrator rights, so the app doesn't do it. On Windows 10/11, in
   PowerShell as administrator:

   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
   Start-Service sshd
   Set-Service -Name sshd -StartupType Automatic
   ```

   On macOS: System Settings › General › Sharing › Remote Login. On Linux,
   your distribution's OpenSSH server.
2. **In the app:** ⇄ in the header › **Turn on remote access**, then restart
   Agent Workbench. The tunnel needs a fixed port (24837 by default; you can
   change it). Restarting closes the open CLIs; your tabs come back asleep.
3. **On the other computer, each time: open the tunnel.** The dialog shows the
   command, like `ssh -N -L 24837:127.0.0.1:24837 you@your-computer`. Use the
   same port on both ends.
4. **Pair that device, once.** **Pair a device** gives you an address with a
   one-time code. Open it in the other browser within five minutes. From then
   on, that browser just opens `http://localhost:24837`. **Revoke** cuts a
   device off at once.

A paired device can use the whole app, except managing remote access, changing
the settings that belong to the host computer, locating a project's folder,
the voice controls, and what would open a window on the host. A **Remote**
badge in the header shows it. The app includes a console and launches agents,
so a paired device can run commands on your computer: **pair only devices that
are yours.**

On a narrow screen (under 768 px, like a phone) the app switches to a
one-column layout: the sidebar slides in from the side, the tabs sit in the
header, and a strip switches between the conversation, the CLI, changes, files
and the rest. On a phone, the CLI has Enter and 1, 2, 3 for menus, and the
console has extra navigation and editing keys.

The README explains how to make an SSH key that only opens the tunnel.

### The Android app

An app for Android 10 and later opens the tunnel for you and shows the same
interface, served by your computer, in the phone layout. It stays connected in
the background and notifies you when an agent finishes or is waiting for you;
tapping a notification opens that tab. It's on Google Play, and it needs
remote access on and the computer's SSH server running.

- **Pairing, once:** in the ⇄ dialog, **Pair a phone** shows a line to paste in
  a terminal on the computer (as administrator on Windows, if your user is
  one), and a QR code to scan with the app. The code works once and for five
  minutes. It carries the phone's private SSH key: don't share a picture of it.
- **Share files with your agent:** in any app, Share › Agent Workbench saves
  files, images and text to a note on your computer. Then **To message box**
  on the note puts it in a conversation.
- **If your computer's IP address changes**, the app's Settings › Change
  address takes the new one without pairing again.
- **To remove a phone**, **Revoke** it in the ⇄ dialog and delete its line from
  `authorized_keys` (it ends in `agent-workbench-phone`). On the phone,
  Settings › Forget this computer deletes its key.
- If notifications arrive late while the phone sits idle, let the app run
  without battery restrictions (its Settings › Open the app's battery
  settings).

---

## Settings reference

⚙ in the header opens Settings. Each section folds, and shows a summary of what
it has.

### Appearance

- **Language:** English, Español, 简体中文, 日本語, Português (Brasil),
  Русский, 한국어, Français or Deutsch. **Automatic** follows your browser.
- **Terminal theme:** **Always dark** (the default) or **Follow the app's
  theme**. CLIs pick their colors for a dark terminal: on a light one, some text
  is hard to read.

The app's own theme (light, dark or the system's) is the button in the header.

### Panels and console

- **Panels:** show or hide Changes, Files, Plans, Memory, Notes and the
  Console. The CLI tab is always shown, because the agent's permissions and
  questions appear there. Hiding the console closes its open terminals, and the
  app asks first.
- **Console:** which shell opens, **Automatic** or one you choose. It applies
  to consoles you open from then on.

### CLIs

- **Which CLIs the app uses.** An unchecked CLI doesn't show in the menu or the
  sidebar, and its history isn't read. A CLI that isn't installed says so, with
  **How to install it**. Changes apply when you restart the app.
- **Default CLI** (when two or more CLIs are available): which CLI opens in new
  folders, in tabs when no other CLI is open in that project, and in the help
  project. **Automatic** uses the first installed one in order. Applies right
  away.
- **Model when opening …** and **Effort when opening …** (Claude Code and
  Antigravity CLI 1.6.4+); see [modes, model and effort](#modes-model-and-effort).
- **Mode when opening …** (Antigravity CLI 1.6.4+): chooses the starting
  permission mode for new tabs, including **Skip permissions**
  (`--dangerously-skip-permissions`, which approves everything without asking
  and disables the terminal sandbox); see
  [modes, model and effort](#modes-model-and-effort).

### Scheduled messages

- **Schedule messages** adds the clock to the message box; see
  [scheduled messages](#scheduled-messages). Off by default.

### Narrator

- **Voice**, **Speed** and **Try it**; see [narrator](#narrator).

### More

- **Backup…**, see [backup](#backup).
- **Remote access…**, see [remote access](#remote-access-over-ssh).
- **Open help**, see [the help project](#the-help-project).

On a paired device, the settings that belong to the host computer can't be
changed, and Settings says so.

**Outside Settings:** the theme, the notification sound and the system
notifications are buttons in the header; the conversation's font size is
**aA** in the conversation bar.

---

## Troubleshooting

### The app doesn't find a CLI

Startup says a command wasn't found in the `PATH`, or a CLI is missing from
the `+` menu.

- Check with `where claude` on Windows (`which claude` elsewhere), and the same
  with `codex`, `opencode`, `agy` or `pi`.
- CLIs are looked up at startup: if you installed one while the app was open,
  restart it.
- Check that it isn't unchecked in ⚙ Settings › CLIs.
- **Pi:** the app doesn't run `pi` to find it; it reads the version from Pi's
  package, next to the command. That works when Pi was installed with npm or
  with the pi.dev installer; a standalone `pi` binary isn't recognized. If
  another program called `pi` comes first in your `PATH`, the app ignores it and
  says so in its window.

### A tab can't start its CLI

The tab says it could not start the CLI, with **View error**, **Copy error** and
**Retry**. There may be an incompatibility between the CLI and Agent
Workbench: check that both are up to date. If you updated the CLI, **Retry**;
if you updated Agent Workbench, restart its server and reload the page.

### The page says the server is from another version

- **"The running server is from an older version than this page"**: you
  updated Agent Workbench but the old server is still running. Stop it, start
  it again, and reload the page.
- **"The server is from a newer version than this page"**: reload the page with
  F5.

### After restarting the app, the page doesn't show what's new

A page left open from before the restart reconnects on its own, but it still
runs the old version of the interface. Reload it with F5.

### The CLI is waiting and nothing shows in the conversation

The tab's dot says it's waiting, or the message box says the CLI is waiting for
an answer. Open the **CLI** tab: a question the app can't show as a card is
there. For example, Pi asks whether to trust the project folder, and the app
never answers that for you.

### Antigravity CLI doesn't answer

- **The tab says it couldn't verify your account.** Antigravity CLI opened
  without internet, and it won't answer any message, not even once the
  connection is back. **Relaunch**, in the same bar, opens it again: do it once
  you're online.
- **A red notice in the conversation** is an error from the model's service,
  such as having no capacity. The CLI retries on its own, and the notice goes
  away if a retry gets an answer.

### OpenCode

- **Its history doesn't show up.** Look at the `History` line when the app
  starts. If it says that Node version doesn't include `node:sqlite`, update
  Node to 22.13 or later. If there's no such line, it didn't find the database:
  it's at `~/.local/share/opencode/opencode.db`, or wherever `OPENCODE_DB` or
  `XDG_DATA_HOME` points.
- **A tab won't open: "Couldn't start the OpenCode server".** The reason comes
  after the colon. If it isn't clear, open `opencode` in a regular terminal: if
  it doesn't start there either, the problem is that OpenCode installation.
- **A tab says the server closed.** **Relaunch**, in the same bar, starts
  another server and reconnects the tab to the same session.

### Claude Code's plan limits don't show

If the meter offers **Configure**, follow the dialog (see
[plan usage](#the-context-meter-and-plan-usage)). If it says **no data**, the
status line is set but hasn't published them yet: they come with each
session's first response, and only with a subscription plan.

### Antigravity CLI status line

An Antigravity tab doesn't show its status, its meter or the scheduling clock.
Antigravity CLI only publishes them through its status line:

1. Open an Antigravity tab and click **Configure**, next to the meter.
2. Copy the line it shows and add it to what
   `~/.gemini/antigravity-cli/settings.json` already has. The app doesn't edit
   that file: you do. Since Antigravity CLI 1.5.24 its own agent can't edit that
   folder either, so the dialog doesn't offer **Ask the agent to set it up**;
   **Copy a request for your agent** is for another agent.
3. Within a couple of seconds, or with **Check**, the dialog says
   **Configured**.

If you configured it and the CLI's terminal shows `Statusline Error`, `node` is
most likely not in that session's `PATH`. The `Status line` entry under the CLI
when the app starts says whether it's configured.

### Voice

- **"Didn't start recording: its voice dictation seems to be off"** (Claude
  Code): click **Turn on**, wait for the agent to finish, and hold again to
  dictate. It's needed once on each computer.
- **"No speech was detected."** The CLI heard nothing it could transcribe:
  check the computer's microphone and its input level, and start speaking once
  the recording has started. The dictation's language is set in the CLI.
- **"The dictation stayed in the CLI's box"**: it couldn't be moved to the
  message box; it's in the CLI tab.
- **"The microphone is still on"**: you ended the live conversation while the
  CLI was waiting for an answer. Answer it, and the conversation ends by itself.
  If the app says it didn't end, end it in the CLI tab, which shows how.
- **"The voice chat ended"**, and you didn't end it: the connection was cut, or
  the CLI couldn't start it. The CLI tab may say why.
- **No voice buttons:** they depend on the CLI and its version (see
  [voice](#voice)), and don't show on a paired device.

### The narrator is silent

- Click anywhere in the page: browsers only let a page speak after you
  interact with it.
- If it says there's no voice for your language, install one, then restart the
  browser (see [narrator](#narrator)).
- It isn't available inside the Android app.
- It reads only one tab, in one window: if another window shows the speaker
  dimmed, the narrator is there.
- It waits while the microphone is on, and while a video plays in the
  conversation: pause it or close it, and the narrator goes on.

### A separate branch can't be removed

If you had just merged it, the merge is done: only the removal stopped, and the
row says **✓ Merged into main**.

- **"Has the folder open"**: another program (an editor, a development server, a
  terminal) is using the branch's folder. The dialog names it when it can.
  Close it and click **Try again**. For a command window (cmd.exe, PowerShell),
  what it runs comes after its PID: `(cmd.exe, PID 23012 - postgres.exe)`.
  Ending that process in Task Manager's **Details** tab doesn't close Agent
  Workbench.
- **Uncommitted work:** the branch has files that aren't committed. Ask its
  agent to commit them, or, for new files you don't need, choose **Remove and
  lose these files**.
- **Notes that changed on both sides** and can't be combined on their own:
  **Ask the agent to combine them**, and click **Remove** again when it's done;
  or choose to lose the branch's version.

### A branch can't be merged

The merge plan says why: the base moved ahead (**Catch up** first), the base's
folder has uncommitted changes in files the branch touches (commit or undo
them there first), the base isn't checked out in any folder, or there's
nothing to merge (it's probably merged already). A branch without **Merge**
wasn't created by the app on this computer. More in
[Questions about branches](#questions-about-branches).

### A scheduled message wasn't sent

Its bubble in the conversation says why. If you had closed its tab, the tab
comes back to show it; when it can't, the line at the top of the projects sidebar
says it.

- **"Not sent: the app wasn't open at that time."** It was more than an hour
  late (the app was closed, or the computer asleep). Click **Send now** if you
  still want it.
- **"Not sent: this conversation's folder is gone."** Its tab was closed, and the
  project was moved, renamed or deleted in the meantime. Click the line in the
  sidebar to copy the text or cancel it.
- **"Not sent: 24 tabs are already open."** Its tab was closed and there was no
  room for another one. Close a tab, click the line in the sidebar, and then
  **Send now**.
- **"Not sent"** for another reason (the CLI couldn't be opened, didn't get
  ready, or had something typed in its own box): send it yourself when the CLI
  is ready.
- **"Unknown whether it arrived"**: the app closed, or the sending was cut off,
  while it was writing it. Check the conversation, and the CLI tab, before
  sending it again.
- **"It's time: waiting for…"**: it isn't lost. It waits for the agent to
  finish, or for you to answer what the CLI is asking.
- **Paused:** scheduled messages are off in Settings. Turn them on again.

### Conversations from the other computer don't show up

- Both computers must use the same backup folder (Settings › More › Backup).
- The sync service must have finished copying.
- The backup skips archived conversations.
- Turn the backup on in the other computer too, and wait until nothing is
  pending.

### A project says "folder not found"

Its folder moved or was deleted. **Locate folder…** in the project's menu
points it to where it is now; see
[moved folders](#moved-folders-and-moving-to-another-computer).

### The terminal stays blank

The default renderer is canvas on purpose: with WebGL the tab freezes on
Windows 11 + Chrome. To try WebGL anyway, add `?renderer=webgl` to the address.

### node-pty doesn't compile on install

It's the terminal's native module. It usually downloads a ready-made binary; if
your Node and platform don't have one, it has to be compiled:

- **Windows:** Visual Studio Build Tools with the *Desktop development with
  C++* workload, and Python 3.
- **macOS:** `xcode-select --install`.
- **Linux:** `build-essential` and `python3`.

### A banner says CLAUDE_CODE_CHILD_SESSION was removed

You started the app from inside a Claude Code session. That variable turns off
history saving, so the app removes it and lets you know. From a regular
terminal you'll never see this.

### The Changes panel says the folder isn't a git repository

Make sure `git` is in the `PATH`. If the message is a different one, it's git's
own error, word for word.

### Remote access

- **`ssh` can't connect** (it times out or is refused): the SSH server isn't
  running on the computer with the app, or something between the two blocks
  it. On Windows, check that the Wi-Fi network is set to *Private*. A work VPN
  that blocks the local network also cuts it. If `ssh` rejects your user, a
  Microsoft or work account may need the name of your user folder and the
  account's password, not the PIN.
- **"Origin not allowed"** (403): the page was opened by the computer's name or
  IP address. Open `http://localhost:<port>`, with the tunnel using the same
  port on both ends.
- **The session token is missing** (401): that browser isn't paired, it was
  revoked, or remote access is off. Pair it again from the ⇄ dialog.
- **The port is busy:** another program, often a second Agent Workbench, is
  using it. Close it and restart, or choose another port.

### System notifications don't show

The browser is blocking them: allow notifications in the site's settings and
click the button again. They only show when the window isn't in view.

### Still stuck

Open an issue at https://github.com/cvelasquez/agent-workbench/issues with
what you did, what you expected and what happened. **Copy error** gives you the
text of a startup error.

---

## What each CLI can do

Not every CLI shares the same information, so a few features depend on the
CLI. Where a feature is missing, the CLI's own terminal is still there for the
rest: questions, for example, are answered in it.

| | Claude Code | Codex | OpenCode | Antigravity CLI | Pi |
|---|:---:|:---:|:---:|:---:|:---:|
| Tab dot: working, idle, waiting for you | yes | yes | yes (1) | yes (2) | yes |
| Answer the agent's questions in the conversation | yes | yes (4) | yes (1) | yes | no |
| Context meter | yes | yes | yes | yes (2) | yes |
| Mode, model and effort pickers | yes | yes (4) | no | yes | yes (3) |
| Voice dictation | yes | no | no | yes | no |
| Live voice conversation | no | yes (4) | no | yes | no |
| Paste images | yes | yes | yes | yes | yes (3) |
| Plans tab | yes | yes | no | yes | no |
| Send a note to a new conversation | yes | yes | no | yes | no |
| Go back to before a message (↩) | yes | yes (4) | no | yes (6) | no |
| Plan usage limits | yes (5) | yes | no | yes (2) | no |
| Move a conversation to a separate branch | yes | yes | yes | yes (7) | yes (7) |

1. With OpenCode, the app starts a local OpenCode server to get this; see
   [privacy](#privacy-and-security).
2. Only with its [status line](#antigravity-cli-status-line).
3. Pi has no permission modes: its pickers are the model and the thinking
   level. An image travels as a file path that the model opens itself.
4. Depending on the Codex version. Question and approval cards cover the menus
   the app recognizes; the rest stay in the CLI's terminal. Live voice needs
   0.166 or newer, and going back needs 0.172 or newer and undoes only the
   conversation.
5. Through its status line, and only with a subscription plan.
6. With its [status line](#antigravity-cli-status-line) and version 1.6.4 or
   newer; undoes only the conversation.
7. Continues in a new session on the branch with the previous conversation shown
   above the thread and the transcript placed in the message box ready to send.
   When Agent Workbench creates or reopens that branch folder, Antigravity CLI's
   folder trust prompt is accepted automatically.

With Codex, the conversation also shows cards for command approvals, file
edits, terminal input, MCP tools, plan choices and questions. With Antigravity
CLI, for command approvals, file access, new files, file edits and questions;
it also supports Markdown artifacts and shows running subagents.

---

## Privacy and security

- **Agent Workbench sends nothing anywhere.** No telemetry, no analytics, no
  network calls of its own. The Android app talks only to your computer.
- **Each CLI still does on its own what it would do if you opened it by hand:**
  it talks to its AI provider, and it may check for updates or send its own
  usage data. Agent Workbench doesn't add anything to that, and doesn't turn
  it off.
- **It never touches your credentials.** There's no login screen: if a CLI asks
  you to sign in, you do it in its own terminal. The app never reads, copies or
  passes on any CLI's credentials or tokens, and never adds login variables to
  the CLIs' environment.
- **It reads the CLIs' history and writes nothing in their folders.**
- **The server listens only on your computer** (`127.0.0.1`), on a random port,
  with a new random token on every start, and it rejects requests coming from
  other web pages.

### What it reads and what it never opens

| CLI | What it reads | What it never opens |
|---|---|---|
| Claude Code | From `~/.claude/`: `projects/` (the history, and each project's memory, to import it), `sessions/` (whether the CLI is waiting for you) and `plans/`; from `settings.json`, only the model and the status line. For the Plans tab, also the `.md` files the conversation wrote in the project or in that session's temp folder: only the ones named by the conversation you're viewing, without browsing any folder | `.credentials.json` or any token |
| Codex | From `~/.codex/` (or `CODEX_HOME`): `sessions/` and `archived_sessions/` | `auth.json`, `config.toml` or its `*.sqlite` databases |
| OpenCode | Its `opencode.db` database, read-only, and from it only the sessions, messages and parts; and its model catalog, for the context window size | `auth.json`, `opencode.json`, or the accounts, credentials, permissions and shared-sessions tables |
| Antigravity CLI | From `~/.gemini/antigravity-cli/`: each conversation's transcripts, `history.jsonl`, the last conversation of each folder, the model and status line from `settings.json`, and a temporary copy of its conversation index; from `~/.gemini/config/projects/`, each project's folder | Its MCP configuration, its entry in the system keychain, the contents of `conversations/`, and `~/.gemini/antigravity/`, which is its IDE |
| Pi | From `~/.pi/agent/` (or `PI_CODING_AGENT_DIR`): the sessions in `sessions/`, and `models-store.json`, its model catalog, for the context window size and the model picker. From the installed Pi package: its `package.json`, to know the version without running Pi, and its built-in model list | `auth.json`, `models.json`, `settings.json` or its MCP configuration |

Outside your projects, the app reads only the images and MP4 videos the agent
names in the conversation, to show them as thumbnails, after checking from a few
bytes that each one really is an image or a video. Never a CLI's folder or a
network path; a folder or another file outside your projects only opens in the
file explorer.

### What it writes

- **In its own configuration folder:** the open tabs, the settings, the index
  cache, the notes, the archived sessions, where each relocated project is now,
  unsent and scheduled messages, the status line scripts with what they save,
  the separate branches it created, the [help project](#the-help-project) once
  you create it, and, if you turn it on, the backup (or in the folder you
  choose). With remote access on, the list of paired devices: a name, two dates
  and a hash of each one's credential, never the credential itself.
- **In the temp folder:** the images and files you paste or attach, each
  Antigravity tab's log (readable only by you, deleted after 24 hours), and the
  transcript of a conversation you continue with another CLI.
- **In your projects, only:** the shared memory, if you confirm it; a file you
  edit and save in the Files tab; and the separate branches you open, each in
  its own folder next to the project, with the notes that go back to the main
  folder when you remove or merge one.

### Footprints worth knowing

- **Reading the OpenCode database** creates its `-wal` and `-shm` files if
  they're missing, as SQLite does with any reader. The app never runs an
  OpenCode command to read it.
- **If an Antigravity tab's own log doesn't show up**, the app reads the CLI's
  `log/cli-*.log` files, which contain your messages and the account's email,
  only to find the conversation's id, and without keeping any line.
- **Opening an Antigravity tab asks the CLI for your account's models**
  (`agy models`), to fill the model picker: a few seconds after the tab opens,
  the first time after you start the app and then at most once every six hours.
  As in any run of the CLI, the MCP servers you set up in it start too; it all
  ends within seconds. It sends no message and uses none of your quota. The log
  of that run, which has the account's email, goes to the app's temp folder and
  is deleted right after.
- **With OpenCode, the app runs a local OpenCode server** (`opencode serve`)
  while you have OpenCode tabs open, and five minutes after. It listens on
  `127.0.0.1`, on a random port, with a different password on every start; the
  app passes that password to the server in its environment and to each
  OpenCode tab on its command line. The app only asks it for the sessions'
  status, permissions and questions.
- **Environment variables:** the CLIs inherit your environment as it is. The
  app removes `CLAUDE_CODE_CHILD_SESSION` (which turns off history saving) and
  says so, and sets `TERM` in every terminal it opens, so the CLIs draw their
  screen correctly.
- **What Pi sends on its own:** when it starts, Pi checks pi.dev for its latest
  version and model catalog, and reports each install and update there. You
  turn that report off in Pi (`enableInstallTelemetry: false`, or
  `PI_TELEMETRY=0`).

The full list, file by file, is in the repository's `ARCHITECTURE.md`.

---

## The help project

An agent that answers questions about Agent Workbench, with the documentation
of the version you have: this guide, the README in nine languages, the
CHANGELOG, `PRIVACY.md`, `SECURITY.md` and the interface's texts in every
language. It answers in your language, and names buttons as you see them.

### Opening it

- At the bottom of the projects sidebar, **Create help project** creates it
  and opens a conversation in it. The × next to it hides the offer, in every
  window and on the phone too.
- Afterwards, **Agent Workbench help** is a project like any other, marked with
  the app's robot in the green of its buttons (its tabs are underlined in that
  green too), and ⚙ Settings › More › **Open help** opens a new conversation in
  it.

Each question uses your CLI and its quota, like any conversation. With Claude
Code set to Haiku, the help answers with Sonnet: Claude Code uses Sonnet in
plan mode.

### How it works

- **It's a folder:** `help` inside the app's configuration folder. When the
  app updates, it refreshes the documentation there when it starts; it never
  deletes a file you put there.
- **Its conversations start read-only:** plan mode in Claude Code and
  Antigravity CLI, a read-only sandbox in Codex, and Pi without its edit and
  write tools. OpenCode can't start read-only, so the help opens with another
  CLI you have; with only OpenCode, it opens normally.
- **Its instructions tell it not to change anything.** It tells you where
  things are and what to click; changing a setting is up to you. It's still a
  conversation with your CLI: it can read other files on your computer, and if
  it ever proposes a plan or asks something in its terminal, nothing changes
  unless you approve it in the CLI tab.
- **Archive it** like any project when you don't need it; **Open help** brings
  it back.

If the help doesn't know something, it says so. You can always open an issue
at https://github.com/cvelasquez/agent-workbench/issues.
