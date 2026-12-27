# Architecture

How Agent Workbench is put together, and the rules every change is reviewed
against. Read this before touching the server; read
[`CONTRIBUTING.md`](CONTRIBUTING.md) for how to work on the repository.

Agent Workbench is a **local visual interface for coding-agent CLIs**. It does
not talk to any provider's API. It launches the binary you already have
installed and logged in —`claude`, `codex`, `opencode`, `agy` or `pi`— inside a
pseudo-terminal, and adds around it what a terminal alone doesn't give you:
tabs, browsable history, the conversation as cards, a file tree, a git panel
and a context meter.

---

## 1. The hard rules

These are security requirements, not style preferences. A design that breaks
one is discarded even if it's more convenient.

### 1.1 Credentials are never touched

- The app never reads, copies, parses or forwards any CLI's credentials or
  session tokens. The "never opened" column in [section 4](#4-what-is-read-from-each-cli)
  is the list.
- There is no OAuth, no "sign in" button, and no credential prompt in the UI.
  If you aren't logged in, you log in inside the terminal, the way the CLI
  asks. The app doesn't take part.
- No authentication variable is ever injected into the processes it launches.
  The environment is inherited as is. **An adapter may only remove variables,
  never add them**, and each removal the user should know about is surfaced as
  a notice.
- Two declared exceptions, neither of them of any account.
  `OPENCODE_SERVER_PASSWORD`, a random 48-hex password generated on every start,
  is given **only** to the `opencode serve` process the app launches, because
  that command has no flag to receive it; it's never logged and never sent to
  the browser. And `TERM=xterm-256color`, in every terminal the app opens
  (`terminal-type.ts`), says what kind of terminal the page is: node-pty sets it
  on macOS and Linux but not on Windows, and without it Claude Code draws an
  input box that none of the app's screen readers recognize.

### 1.2 The CLI binaries are used unmodified and unbundled

- No CLI is included in the repository or the npm package, or downloaded on
  install. Each one is looked up in the `PATH`; one is enough.
- A missing CLI doesn't hide its history: its sessions stay in the sidebar,
  dimmed.
- Locating a CLI runs `<command> --version`, with one exception: **Pi is never
  run to find it.** `pi --version` touches Pi's own folder before printing, so
  the version is read from the `package.json` of the installed package, which
  also tells Pi apart from any other program called `pi`.
- **Antigravity CLI is also asked for the account's models** (`agy models`),
  a list that depends on the plan and changes on its own. It starts the whole
  CLI, the user's MCP servers included, so it never runs when the app starts:
  only once a tab of that CLI has been open for five seconds, and at most every
  six hours. It runs in an empty temp folder, with its log apart, which carries
  the account's email and is deleted when it ends. Until there's a list, or if
  there's none, the picker offers the one the app was built with.
- The CLIs aren't patched or wrapped in a way that alters their behavior.
  Launching a subcommand the CLI itself documents is using it, not wrapping it.

### 1.3 The brand

- The product is called **Agent Workbench**. Neither the name, the logo nor any
  feature carries the name of a CLI or its maker.
- A CLI's name is *compatibility data* and lives in two places: its adapter id
  (`AGENT_IDS` in `packages/shared/src/agents.ts`) and that adapter's folder.
  Everything generic uses neutral identifiers (`agentCli`, `sessionIndex`) and,
  when a text must say which CLI, `adapter.label` — never a literal.

### 1.4 The local server

The app runs a Node server that launches processes: exposed, it would be a
remote-execution vector.

- Listens **only** on `127.0.0.1`, on an ephemeral port.
- A random per-start token is required by the WebSocket and **every** HTTP
  route. Requests whose `Origin` isn't the app's own are rejected.
- No telemetry, no analytics, **no outgoing network calls**.
- **The client never names an absolute path.** Every path arriving over the
  WebSocket is relative and resolved inside the `cwd` of a tab the server
  itself opened (`path-guard.ts`, `resolveInside`). Sessions are named by
  `(agent, sessionId)`, folders by a server-side picker id, exports by project
  key. Without this, listening on loopback wouldn't matter: a UI bug could read
  a credentials file with one message.
- The guard runs **before reading**, not only before writing: a versioned file
  that is a link to somewhere outside the project isn't opened.
- **Images and PDFs in the Files tab are served with a pass**
  (`media-passes.ts`), not over the WebSocket: a large PDF would hold up the
  terminals. The page asks for one with the relative path; the server runs the
  same checks as reading the file (inside the tab's folder, outside every CLI's
  folder, not through a link), recognizes it by its bytes (never SVG or HTML,
  which could run code with the page's credential) and answers with
  `/api/files/media/<pass>`. A pass is 128 random bits, expires in ten minutes
  and works only for the credential that asked for it; revoking a device drops
  its passes. The route never receives a file name, and when it serves, it
  resolves the path and checks the signature again.
- **A web page (HTML) in the Files tab is shown formatted in a locked frame**
  (`html-view.ts`), because it runs code that isn't the app's. The server
  builds one document with the page's own styles, scripts, images and fonts
  inside (each file goes through the same checks as reading it) and serves it
  through a route of its own, with a pass, behind the same credential check.
  Nothing answers the page's requests. Four things lock it: an opaque origin
  (`sandbox` without `allow-same-origin`, ever), a policy that loads nothing
  from outside, `Connection-Allowlist`, which also closes WebRTC and DNS
  lookups, and the interface's own `frame-src`, so the frame can't go to
  another address. The view is offered only where every way out was measured to
  be closed: Chrome and Edge 159 or newer, on a computer. Anywhere else the
  file shows as source.
- **What the agent names in the conversation** can be shown or opened even
  outside the project (`named-paths.ts`): an image or an MP4 video as a
  thumbnail, any other file or folder in the system's file explorer. The page
  names a message and a position, never a path: the server takes the path from the
  text it read from the CLI, so only what the agent wrote in that conversation can
  be reached. Outside the project, only the first bytes of a file named like an
  image or an `.mp4` are read, to check its signature, and it's served with a
  pass, by the same route as the images and PDFs of the Files tab. The Files tab
  doesn't play videos, on purpose: it opens them with the system's default app,
  which may be the user's video editor. Never a CLI's folder (its real path is
  compared too) or a network path. The explorer is launched directly
  (`explorer.exe /select,`), never through `cmd`, and the file itself is never
  opened.
- **Opening something with the system never goes through a shell**
  (`reveal.ts`). On Windows the app launches `explorer.exe` by its full path,
  with the path in quotes it writes itself: a folder opens in the explorer and a
  file with its program, as `start` would. `cmd /c start` reads the line again,
  so an `&` in a path without spaces would run whatever follows it, and `cmd`
  expands a `%VAR%` even inside quotes. On macOS and Linux, `open` and
  `xdg-open`, also without a shell.

**Remote access doesn't loosen any of this** (`remote-access.ts`,
`remote-access-service.ts`, `security.ts`). Another computer on the network uses
the app through an SSH tunnel the user opens, so the connection still arrives on
`127.0.0.1` with a loopback `Host` and `Origin`, and those checks are untouched —
a valid credential presented under the machine's network name is still a 403.
What it adds, off by default:

- A **fixed port** instead of the ephemeral one (a tunnel needs a stable port).
  It is chosen at startup; if it's taken, the server falls back to an ephemeral
  one and says so, rather than not starting.
- A **second credential**, because the per-start token is only visible on the
  host's console. A device is paired with a one-time code the host asks for
  (8 characters, 5 minutes, dead after 5 wrong attempts, never compared when no
  code is active), presented as `/?pair=…`; it is exchanged for a long-lived
  `HttpOnly` cookie. The server stores only a SHA-256 of it, in
  `remote-devices.json` — its own file, because `settings.json` is rewritten
  whole by whatever build saves it. Every route still requires a credential: the
  code is a one-time one.
- The server can't tell a remote client by its address — everything is
  loopback — so it tells it **by the credential it came in with**
  (`remoteRefusal`). A paired device can't manage remote access (enable, pair,
  revoke), so a stolen device cookie can't mint more devices. It can't change
  the server's settings (`settings.update`), relocate a project (`location.*`)
  or use a CLI's voice, which runs on the host's microphone (`agent.voice`), and
  it isn't served what would open a window on the host's desktop
  (`files.reveal`, `files.namedReveal`, `vault.reveal`, `vault.openSession`,
  `vault.exportProject`).
  The UI hides or disables those; the server is what refuses them.
- Turning it **on** needs a restart (the port); turning it **off**, or revoking
  a device, takes effect at once and closes that device's sockets with a code
  that tells the page to stop reconnecting.
- **Pairing a phone** (`phone-pairing.ts`) adds a key to that code. The host
  generates an Ed25519 key in memory, puts its 32-byte seed in the QR along
  with its addresses, the SSH user, the app's port and the code, and gives the
  user the `authorized_keys` line for its public half:
  `restrict,port-forwarding,permitopen="127.0.0.1:<port>",command="exit"`
  (`restrict` alone still allows commands). Only the window that asked
  receives it, and the seed is dropped when the code is used, cancelled or
  that window goes away. The app still doesn't write `authorized_keys`: the
  user pastes the line.

- **The files are the truth, not memory.** Two instances of the app share the
  configuration folder and only one owns the fixed port. While remote access is
  on, each instance checks `settings.json` and `remote-devices.json` every two
  seconds and re-reads them before any change, so revoking a device or turning
  remote access off from the *other* instance takes effect on the one that is
  serving, and a stale list can't bring a revoked device back.

The app never enables, configures or probes the SSH server: that stays with the
user.

---

## 2. Layout

A pnpm monorepo, TypeScript throughout.

```
packages/
  server/     Node 20+, Express, ws, node-pty, chokidar; node:sqlite on Node 22.13+
    src/agents/
      adapter.ts           the interface of a CLI adapter
      registry.ts          the list of adapters; which CLI opens each tab
      locate.ts            find a command in the PATH, .cmd shims included
      jsonl-follower.ts    read a JSONL by offset, for any CLI
      sqlite.ts            someone else's SQLite database, read-only
      transport-limits.ts  how much text travels to the browser
      claude-code/  codex/  opencode/  antigravity/  pi/    one folder per CLI
    src/
      terminal-registry.ts    the ptys and their life cycle
      session-index.ts        the projects sidebar, built from every adapter's history
      path-guard.ts           resolveInside: the only way a client path becomes a real one
      named-paths.ts          what the agent names in the conversation, inside the project or not
      media-passes.ts         images, PDFs and MP4 videos: the pass, and the route that serves them
      html-view.ts            a web page of the Files tab, built as one document and served locked
      reveal.ts               opening something with the system, never through a shell
      cli-folders.ts          the CLIs' own folders, kept out of the Files tab
      file-write.ts           saving a file edited in the Files viewer, one of two writes in a project
      memory-hub.ts           shared memory, the other write inside a project
      worktrees/              separate branches (git worktrees): the only git commands that write
      queued-submits.ts       messages a CLI hands back to its editor on interrupt
      app-prompt-queue.ts     the queue the app keeps for a CLI that doesn't write one
      live-question.ts        a question read from the CLI's screen, before its history has it
      mode-cycle.ts           changing a CLI's mode one key at a time, watching its screen
      windows-keys.ts         symbols and emoji as keys, for the CLIs that lose them on Windows
      plan-limits-board.ts    the account's plan limits, from every CLI that publishes them
      scheduled-messages/     messages scheduled for a day and time, and which instance sends each one
      project-locations.ts    where a project whose folder moved is now, on this PC
      native-voice.ts         a CLI's own voice, started from the message box
      voice-command.ts        ending it by watching the screen, never with a key a request could take
      narrator-state.ts       the one tab read aloud, and the window that reads it
      help-project.ts         the help project: a folder with this version's documentation
      handoff/                continue a conversation with another CLI
      global-search.ts        search across the text of every conversation
      vault/                  the app's own copy of the history, of this PC's notes and of its list of separate branches
    scripts/                  the checks run by `pnpm check`
  web/        Vite, React 18, xterm.js, highlight.js
    src/i18n/   the interface texts, nine languages
  shared/     the protocol types, shared by both sides
android/        the Android app: Kotlin and Gradle, outside the workspace (section 7)
help/           the guide and the help agent's instructions, public and in English
scripts/
  build-npm.mjs   builds the npm package into dist-npm/
  demo/           made-up data and five simulated CLIs, for screenshots
assets/           the README screenshots, from `pnpm demo:shots`
```

`pnpm dev` runs the server with Vite as middleware; `pnpm build` + `pnpm start`
serve the compiled interface. One process serves the interface and the
WebSocket on the same port, so the `Origin` check and the token work the same
in development and production.

There is no Electron or Tauri. The UI avoids browser APIs with no webview
equivalent and talks only over the WebSocket, so wrapping it later is a
packaging change, not an architectural one.

**Protocol:** one WebSocket, JSON messages discriminated by `type`, types in
`shared/`. No `any` at the edges: whatever arrives is `unknown` until a parser
narrows it. Texts the server sends to the user travel as a key plus values
(`ServerText`), and the browser builds the sentence in its language.

---

## 3. The decisions that shape everything else

### 3.1 A process doesn't depend on the WebSocket

The ptys live in a server registry with their own life cycle; the WebSocket is
only transport. If a process died with its socket, an accidental reload would
wipe out a working session.

- Each terminal keeps a ring buffer of recent output to repaint the screen when
  the client reconnects. The client re-attaches by `terminalId`.
- A pty dies only if the user closes it, its process ends, or the server shuts
  down.

### 3.2 A tab isn't a process

A tab can exist without a pty: it's *asleep*. That's what starting the app
gives you. The conversation, the meter, git and the file tree come from the
history file and the `cwd`; the pty is only needed to **write** to the agent,
and the user decides when (`terminal.wake`). Restoring six tabs doesn't start
six CLI processes.

### 3.3 node-pty on Windows

Windows 11 is the primary platform and the one that can't break.

- The executable is resolved at startup. A `.cmd`/`.bat` shim (the common case
  for npm-installed CLIs) is launched through `cmd.exe /c`.
- **Behind `cmd /c`, no argument may contain spaces or quotes.** A second pair
  of quotes breaks the whole launch, not just that argument. Adapters validate
  ids by shape (uuid, `ses_…`, Pi's own id rule) before building a command
  line — which also stops an id like `x&<command>` from being executed by `cmd`.
- **Never pass a signal to `kill()` on Windows.** It throws, deferred, from
  inside a node-pty callback no `try/catch` reaches, and takes the server down.
  `kill()` without arguments on `win32`; SIGTERM → SIGKILL elsewhere.
- Every terminal `resize` is forwarded to the pty.

### 3.4 The generic server doesn't name any CLI

Everything the server knows about a CLI lives behind `AgentAdapter`
(`agents/adapter.ts`). The terminal registry, the hub, the index, the watcher
and the socket talk only to that interface.

| The generic code asks… | Member |
|---|---|
| where the binary is, and what to say if it's missing | `locate()`, `missingMessage()` |
| with which arguments it's launched: read-only for a review, the effort and model chosen in Settings | `launch()` → `LaunchPlan` (or a promise of one) |
| how a message is written into the pty, a quoted one included, and what Windows needs as keys | `input` |
| with which environment | `environment()` — may remove, never add |
| what to do once the process is running | `onSpawned()` → `LaunchHook` |
| what history exists and how it's followed | `history` → `HistorySource`, `SessionFollower` |
| whether the process is working, idle or waiting | `status`, or null |
| how a question card is answered | `questions`, or absent |
| which sent messages the CLI handed back to its own editor on interrupt | `queuedSubmits`, or absent |
| how its queue is taken back to the message box to edit it | `queueEdit`, or absent |
| how its rewind menu is driven | `rewind`, or absent |
| a question that is still only on its screen | `screenQuestions`, or absent |
| which mode its screen shows, when its mode cycle isn't always the same | `readMode()`, or absent |
| the suggestion it draws in its empty box | `promptSuggestion`, or absent |
| how dictated text is collected from its box | `nativeVoiceDictation`, or absent |
| how a scheduled message is sent when it doesn't say it's ready | `scheduled`, or absent |
| what moving its conversation to a separate branch needs | `sessionMove`, or absent |
| the account's plan limits it publishes | `planLimits`, or absent |
| which folders the folder picker must never list | `protectedDirs()` |

Rules the interface can't enforce by itself, and that every adapter follows:

- The environment never gains variables.
- Native history is read, never written.
- An adapter doesn't type into the pty: it provides data, and key sequences are
  built in `pty-input.ts`. That includes the one key the app sends on its own
  after an interrupt: with a CLI that returns queued messages to its editor
  (Pi), the app clears that editor and gives the text back to the message box
  (`queued-submits.ts`), only when the session's history shows the turn ended.
  Three declared exceptions drive a CLI's own menus, and read the emulated
  screen before every key: the answer to Claude Code's resume dialog, the rewind
  menus of Claude Code and Codex, and taking a CLI's queue back to the message
  box (`queue-edit.ts` in each adapter that can).
- **A capability is a measurement, not a promise.**

### 3.5 Capabilities

`AgentCapabilities` (`shared/agents.ts`) travels to the browser with each CLI.
The interface never asks "is this CLI X?"; it asks "does it have a permission
cycle?", "does it publish tokens?", "can it take images by path?".

- **A capability is off on both sides.** The interface hides the control, and
  the socket rejects the message with `agent-unsupported` *without writing to
  the pty*. With only the UI side, a stale client would send keys to a CLI that
  doesn't expect them.
- **The parser never fails on a capability.** An unknown field falls back to
  "off"; an unknown CLI in a list is dropped alone. A newer server hides a
  control, it doesn't break the screen.
- **A capability can depend on the CLI's version.** Voice, and the effort and
  model at launch (`launchEfforts`, `launchModels`), are declared only from the
  version they were measured on: an older CLI that doesn't know the argument
  wouldn't start. The level and the model alias are checked by shape and
  against their list before they reach the command line, which can go through
  `cmd /c`. The model is passed only to a conversation that starts: one that
  resumes keeps its own.
- The mapping from capabilities to controls lives in one file without JSX,
  `web/src/agent-ui.ts`, so the checks can import it.

Adding a CLI means: a new folder under `agents/`, its id in `AGENT_IDS`, one
static import in `registry.ts`, its reads declared in section 4 of this file,
and a writer for its history format in `scripts/demo/`.

---

## 4. What is read from each CLI

Each adapter declares what it reads; generic code opens no CLI folder by
itself. Nothing is ever **written** in any CLI's folder.

| CLI | Read | Never opened |
|---|---|---|
| **Claude Code** (`~/.claude`) | `projects/*.jsonl` (history) and `projects/<slug>/memory/*.md`; `sessions/<pid>.json` (live status; the file of a process that already ended doesn't count); `plans/*.md` and session `.md` files, **only** when the conversation being viewed named them; from `settings.json`, only `model`, `modelSettings` and `statusLine` (it can carry `env` with keys, and the parsed object never leaves the function that reads it). The folder is never walked | `.credentials.json` |
| **Codex** (`CODEX_HOME` or `~/.codex`) | `sessions/**/rollout-*.jsonl`, `archived_sessions/`. Conversation controls and recognized questions use the CLI and its session events. `CODEX_HOME` itself is never listed | `auth.json`, `cap_sid`, `.sandbox-secrets/`, `config.toml` (MCP server environments can carry secrets), the `*.sqlite` files |
| **OpenCode** (xdg-basedir folders) | the SQLite database, read-only: named columns of `session`, `message` and `part`, always filtered by id; the models catalog. From the app's own `opencode serve`, over loopback with basic auth: a fixed list of eight endpoints (the eighth, `prompt_async`, only sends a scheduled message) | `auth.json`, `account.json`, `mcp-auth.json`; the `account`, `credential`, `session_share` and `permission` tables; response headers and bodies stored in error records; `opencode.json` (can carry API keys) |
| **Antigravity CLI** (`~/.gemini/antigravity-cli`) | `brain/<id>/…/transcript*.jsonl`, `history.jsonl`, two fields of `settings.json`, and a **copy** of the conversations index (see below). `~/.gemini` is never walked | `mcp/`, MCP config files, the OS keychain, the contents of `conversations/*`, the whole IDE folder `~/.gemini/antigravity/`, the browser profile, and everything of Gemini CLI (`oauth_creds.json`, `google_accounts.json`, `.env`) |
| **Pi** (`PI_CODING_AGENT_DIR` or `~/.pi/agent`) | `sessions/--<folder>--/*.jsonl` (or the files of `PI_CODING_AGENT_SESSION_DIR`); `models-store.json`, the model catalog Pi downloads. From the installed package, not from Pi's folder: its `package.json` and the model list of one provider. With the pi.dev installer, also `install/current-version`. The folder itself is never listed | `auth.json`, `oauth.json`, `mcp-auth.json`, `models.json` (can carry API keys), `mcp.json`, `settings.json` (global and per project) |

Every folder above is in its adapter's `protectedDirs()`: the folder picker
won't list or enter it, installed or not. Neither does the Files tab, even when
the folder falls inside the project (a project opened in the home folder has
`~/.claude` inside it): it isn't listed or searched, and nothing in it is read,
opened or saved. The real path is compared too, so a link or a junction doesn't
hide it.

**Pi's status comes from its session file.** Pi can report its status through
the terminal, but only if the terminal answers a query, and on Windows the
pseudo-terminal drops that answer. The app doesn't add the environment variable
that would force it (an adapter never adds variables), so "working" is read
from the session: from a user message until the reply that ends the turn.

**SQLite databases in WAL mode.** Opening one read-only still creates `-wal`
and `-shm` files next to it. For a small index (Antigravity) the app reads a
private temporary copy, deleted after each read. OpenCode's database is too
large to copy, so that footprint is declared instead: it's the only trace the
app leaves in any CLI's folder. No `opencode` subcommand is ever run to read
history, because any of them modifies the database.

**One-off importers** (`vault/importers/`, run by hand with
`pnpm vault:import`) rescue orphaned history of tools without an adapter. They
aren't part of the server, read a narrow, explicit list of files, and never
touch credentials.

### Where the app writes

- Its own configuration directory: tabs, index cache, notes, archived
  sessions, settings, unsent drafts (`composer-drafts.json`), scheduled messages
  (`scheduled-messages.json`) and the claim each instance takes before sending
  one (`scheduled-claims/`, so two instances never send it twice), a file per
  running instance with its pid (`instances/`, removed on shutdown), where each
  relocated project is now (`project-locations.json`, which never travels with
  the backup), the paired devices of remote access (hashes only), the separate
  branches it created, the conversations it moved to each and the ones that
  went back to the main folder (`worktrees.json`)
  with a copy of each text note copied into them (`worktree-notes/`, to merge it
  later), the status line scripts of Claude Code and Antigravity CLI
  (`integrations/`) and what they publish (`agent-status/`), the help project
  (`help/`, only once the user creates it: this version's documentation and the
  agent's instructions, rewritten only when they change, never following a link
  and never deleting a file the app didn't write), and the history
  copy (or the folder the user picks). The user pastes each status line into the
  CLI's settings, or asks an agent to; the app never edits them.
- In the history copy, besides the conversations and each project's memory, this
  PC's notes, unless the user turns that off: a list per PC
  (`notes/<host>-<hash>/notes.json`, so two PCs that share the folder never
  write the same one) and each image or file once, named by its content
  (`notes/assets/`). The list follows the notes, so a closed one leaves it and
  only its id stays; images and files are never deleted. Each note carries how many edits
  of each PC it includes (a version vector), which is what keeps a note that two
  PCs have the same on both without the two ever being open at once: the one that
  includes every edit of the other wins, and when each lacks some they're merged
  line by line from the version they both come from, or kept as two notes if they
  clash. What this PC knows of those versions is in its own configuration
  directory (`notes-sync.json`), and it's saved after the note and before the
  list that mentions it. A replaced note keeps its previous version to undo;
  closing one never closes it elsewhere. Another PC's notes are validated whole and
  imported only when the user asks: importing only adds, skips what this PC
  already has or closed, and leaves for later a note whose files haven't all
  arrived. The client names that PC by an id the server listed, never by a path.
- Also in the history copy, a list of this PC's separate branches
  (`worktrees/<host>-<hash>/worktrees.json`): the folder, the branch, the one it
  came from, whether it was removed, which conversations were moved to it and
  which went back to the main folder. It carries no note hashes, no reviews and
  no id to act on a branch with. Another
  PC's list is validated whole and used for three things, none of which writes:
  showing on its branch a conversation that is only in the copy, offering those
  branches in the `+` (only if their folder is here and its `.git` makes it a
  worktree of that repository) and comparing them with their base in Changes.
  Removing, merging and returning notes only ever come from this PC's own
  registry.
- The system temp folder: pasted images and attachments, per-tab CLI logs, the
  log of Antigravity's model list while it's read and the empty folder it's read
  from, temporary database copies, and the object folder of a branch's conflict
  check (`git merge-tree` writes its objects there instead of the repository,
  and the folder is deleted when it finishes). On Windows, also the scratch
  files of the PowerShell that names who holds a separate branch's folder,
  which it deletes itself. Folders are created `0o700`, files `0o600`.
- **Two places inside a project.** Shared memory: `.agents/memory/`, the text
  *between the markers* of a block in `AGENTS.md`/`CLAUDE.md`, and a few lines
  at the end of `.gitignore`. Always after a file-by-file preview and the
  user's confirmation. The client sends **options**, never changes or paths;
  the server builds the plan, validates all of it with `resolveInside` before
  the first write, and rebuilds it on confirm instead of trusting what the
  browser saw.
- And a file the user edits in the Files viewer, when they save it
  (`file-write.ts`). Only the contents of a file that already exists, inside the
  tab's `cwd` and outside every CLI's folder: nothing is created, renamed or
  deleted, and no copy is kept. The client sends the relative path, the text
  and the SHA-256 of what it opened; if the file on disk no longer has that
  hash, nothing is written and the server sends back what is there now. The
  file keeps its own line endings, and the write is atomic (`atomic-write.ts`:
  an exclusive temp file and `rename`, keeping the file's mode outside
  Windows). A read-only file, or one the viewer doesn't offer to edit, is never
  replaced.
- **Next to a project, the separate branches** the user opens, always after a
  dialog that shows the git command: each one's folder in
  `<project>.worktrees/`, created and removed by git (`git worktree add` and
  `git worktree remove`, never with `--force`), with the ignored notes copied
  from the main folder (never a CLI's configuration). The rest of what git
  ignores stays there, so a conversation that starts in the branch, or is moved
  to it, opens with an unsent text in the composer that says where the main
  folder is. The app deletes files
  there itself in two cases only, with `fs.rm` and never following a link: the
  untracked files the removal dialog listed, when everything uncommitted is new
  and the user chooses to lose them (their path, size and date are compared on
  confirm and again right before deleting; never offered with a git repository
  inside or more than 20,000 files), and what's left of the folder when git
  lets go of the branch without finishing the deletion (only with no `.git`
  inside). git runs with `-c core.longpaths=true`, for that process only. When
  another program holds the folder on Windows, the dialog names it: a
  PowerShell script asks the system which processes have something open
  inside, and reads only each one's executable and description. When one is
  removed, the notes that changed only in the branch go back to the main folder
  with an atomic write; one that changed on both sides is merged against the
  copy kept when it was copied, the way git merges code, and only the lines
  both sides changed wait for the user. Merging a branch whose base is the main folder
  brings its notes back the same way. `git branch -d` deletes a branch only if
  the app created it and it's already merged. git doesn't compare the branch
  with its base there, but with its copy on the remote or with the branch open
  in the main folder; where that makes `-d` refuse a merged branch, the app runs
  `-D`, after checking once more that the base has every commit. The copy on the
  remote stays: the dialogs offer to leave the agent a request to delete it,
  written in its box and not sent. Merging a branch into its base is
  `git merge --ff-only`, run in the folder where the base is checked out: it
  creates no commit, git refuses if the base moved on, and it refuses again if
  that folder has uncommitted changes in a file the branch touches (the plan
  says so before). These four are the only git commands the app runs that
  write, all in `worktrees/git.ts`: no commit, push, rebase, merge commit or
  squash, and the repository's git configuration is never touched. Catching up
  with the base is a rebase that the branch's agent runs in its own terminal.
  Requests name a project or a registered branch, never a path; "See changes"
  names a file, which the server looks up among the ones the branch changed.
- **A review tab** opens another CLI in the branch's folder to review it, in
  that CLI's read-only mode when it has one (`readOnlyLaunch`, measured per
  CLI: Claude Code's plan mode, Codex's read-only sandbox, Antigravity's plan
  mode, Pi without its edit tools); a CLI without one starts as usual, and the
  dialog says so first. The app stores which CLI reviewed, which conversation
  and which commits, never the review's text.

---

## 5. Checks

The web has no test runner; the server has `pnpm check`, a chain of scripts in
`packages/server/scripts/`. They cover what breaks silently: the incremental
JSONL follower (lines split across reads, UTF-8 cut in half), the context
window, `git status --porcelain=v2 -z` parsing, the path guard, saving a file
from the Files tab and keeping the CLIs' folders out of it, separate branches
(created and removed against throwaway repositories, notes that must not be
lost, links that must not be followed, the conflict check leaving no object in
the repository, reviews, merging only by fast-forward, and no git write or
rebase outside its module), the shared memory bridge, every adapter's event
mapping, the history copy, handoff, global search, remote access (pairing
codes, device credentials, what a paired device is refused, and that with it
off nothing of it is accepted), the plan limits (which reading wins, and the
Claude Code status line script run through Git Bash and PowerShell), the
question read from the screen and the queue taken back to the message box
(against measured screens of each CLI), scheduled messages (what happens at the
time in each state of the tab, against a fake clock and fake tabs, two
instances that never send one twice, and, for the CLIs that don't say when
they're ready, their measured ready screens and the check that the message
showed up in the conversation), relocating a project, the CLIs' own voice
(against measured screens, and never a key a request could take), what Codex
draws below its box and the dialogs it draws over it, the account's models
asked to a CLI (a fake one), the narrator, the notes in the backup (a tampered
copy, a file that hasn't arrived yet, a note both PCs changed, which is merged
or kept as two without losing a line, also over random sequences), each PC's
list of separate branches (a tampered one, a folder that isn't a worktree, two
PCs end to end), the effort a CLI is launched with (no level that isn't its own
reaches the command line), which tab or console you go back to when you close
one, the images and PDFs of the Files tab (recognized by their bytes, their
pass and its route, which closes the file even when the browser drops the
request) and whether a document changed on disk, a web page shown formatted
(nothing from outside the project gets in, the headers that lock it, the
browsers it's offered in, and that it never opens a file by itself), what the
agent names outside the project (an image or a video replaced after the
message, a CLI's folder, a network path) and opening it without a shell,
replying to a message (the format of the quote, and what comes back when it's
stopped or edited), the symbols sent as keys on Windows, changing a CLI's mode
while watching its screen, going back with Codex (the new file it continues the
conversation in, against measured screens), a note sent to a new conversation
of a CLI that doesn't say when it's ready, the help project (rewritten only
when it changes, without following a link or deleting what the app didn't
write, and read-only with every CLI), and the nine locale files. The Android
app has its own tests, on the JVM (section 7).

Two rules for writing one:

- **A check never touches the real thing.** It points the home directory and
  every CLI variable at a folder of its own *before importing anything*, never
  launches a real CLI and never loads node-pty.
- **Compare against literals.** The UI texts and capabilities of existing CLIs
  are compared byte by byte with what they were, so adding a CLI can't quietly
  change another one.

If you touch a covered area, the new case goes into its check.

---

## 6. About the `§` citations in code comments

Comments cite sections like `§3.2` or `§11.12`. They point to the maintainer's
working notes, which are in Spanish and aren't part of the repository. You
don't need them: a comment that cites a section also states the reason in
place, and this file carries the rules. If one doesn't, that's a bug in the
comment — open an issue.

---

## 7. The Android app

`android/` is a native shell around the web interface (Kotlin, Gradle, minSdk
29, targetSdk 36), not a second interface: what it shows is what the computer
serves, in the phone-sized layout the web already has (`narrow-layout.ts`).
The shell adds what a browser tab can't do on a phone.

- **The tunnel** (`tunnel/`). A foreground service of type `connectedDevice`
  opens an SSH connection with sshlib and forwards the phone's
  `127.0.0.1:<port>` to the computer's `127.0.0.1:<port>`: the same port on
  both ends, because the server checks the `Host`. It tries the addresses from
  the QR in order, pins the host key on the first connection and accepts only
  that key's algorithm afterwards, pings every 15 s, and reconnects with growing
  waits (1 s to 5 min) that a network change cuts short. A changed fingerprint,
  or a credential the server refuses, stops it until the user acts. If the
  computer's IP address changes, the user types the new one in the settings,
  which save it only after the pinned host answers there.
- **The viewer** (`ui/MainActivity.kt`). A WebView on
  `http://127.0.0.1:<port>/`, with the device credential set as its cookie. The
  web and the shell know each other through four things, and a change to one
  side needs the other:
  - the user-agent token `AgentWorkbenchAndroid/`, which the web reads
    (`insidePhoneApp`) and the server turns into the device's name;
  - `window.agentWorkbenchBack()`, which the narrow layout registers and the
    shell calls for Android's Back: it closes a dialog, the sheet or the
    drawer, or goes back to the chat, and returns false when nothing is left,
    so the app goes to the background;
  - the `agentworkbench://` links, which the web shows only inside the app:
    `settings` opens the shell's settings screen, `disconnect` closes the tunnel
    and `chime` says whether the page or the system makes the sound;
  - the address of a note's attachment, `/api/notes/files/<id>`, which the shell
    downloads itself.
- **The activity watcher** (`watch/`). A second WebSocket, from OkHttp with the
  same credential, that reads only `hello`, `terminal.list` and
  `terminal.activity`. It applies the notification sound's rule —"is waiting
  for you" at once, "finished" when idle holds for 1.5 s, nothing for the first
  batch after connecting and nothing for `unknown` or `offline`— and stays
  quiet while the viewer is on screen, where the interface itself chimes.
- **Sharing to a note** (`ui/ShareActivity.kt`, `watch/NoteUpload.kt`). The one
  screen of its own that shows something from the computer: Android's share
  sheet opens it with files, images or text, and a third WebSocket lists the
  notes and sends what was shared with the same messages the web uses
  (`notes.create`, `notes.update`, `notes.addImage`, `notes.addFile`). It reads
  only `content://` addresses of other apps, checks every attachment before
  sending the first, and waits for each one's acknowledgement. Nothing is kept
  on the phone.
- **Saving an attachment** (`core/NoteDownloads.kt`). A note's attachment is
  downloaded only from the paired computer's port, after Android's own dialog
  asks where to save it, and written nowhere else.
- **Storage** (`store/`). The SSH key's seed and the credential are encrypted
  with AES-GCM under a key from the Android Keystore; the rest is plain
  preferences. Backups are off.
- **No Google services.** The QR scanner is ZXing, and there's no Firebase,
  analytics or crash reporting.

Its tests run on the JVM (`./gradlew :app:testDebugUnitTest`): the QR payload
parser, the notification rule with a fake clock, the message reader, the
phone's identity, what a share accepts and the order of an upload against a
fake server. One more opens a real tunnel against an SSH server named by
environment variables, and skips when they aren't set. The release build goes
through R8; what libraries look up by name (sshlib's ciphers) is kept in
`proguard-rules.pro`, and the CI builds it too.
