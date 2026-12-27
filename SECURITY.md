# Security

Agent Workbench runs a local server that launches processes, so security
reports are taken seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private reporting:
**Security → Report a vulnerability** on this repository
([direct link](https://github.com/cvelasquez/agent-workbench/security/advisories/new)).

Include what you did, what happened and what you expected. You'll get an answer
within a few days. Fixes ship in the next release and are credited in the
changelog, unless you prefer otherwise.

Only the latest published version is supported.

## The security model, in short

- The server listens **only on `127.0.0.1`**, on an ephemeral port.
- A random per-start token is required by the WebSocket and every HTTP route,
  and requests with a foreign `Origin` are rejected.
- **Remote access is off by default and never opens the app to the network.**
  With it on, the port is a fixed one —still on `127.0.0.1`— and another
  computer reaches it through an SSH tunnel that you set up. That computer is
  paired once with a one-time code and then presents its own credential, of
  which the app stores only a hash. A paired device can't pair or revoke
  others, and can't make the host open files or folders with its own apps. The
  `Host` and `Origin` checks apply to it as well.
- **The Android app** comes in the same way, through an SSH tunnel it opens
  itself. Its SSH key is generated on the host, shown once in the pairing QR
  and never written to the host's disk; the line you add to `authorized_keys`
  restricts it to the tunnel to the app's port, with no terminal and no
  commands. On the phone, the key and the device credential are encrypted with
  the Android Keystore, the host's SSH fingerprint is pinned on the first
  connection, and unencrypted traffic is allowed only to `127.0.0.1`, the
  phone's end of the tunnel. Its share screen, which any app can open, reads
  only `content://` addresses of other apps and checks each image's signature
  before sending it; an address typed in its settings is saved only if the
  pinned host answers there. See [`PRIVACY.md`](PRIVACY.md).
- **No telemetry and no outgoing network calls.** The CLIs you launch talk to
  their providers exactly as they do in a plain terminal.
- The app **never reads, stores or forwards credentials** of any CLI, has no
  login of its own, and injects no authentication variables into the processes
  it launches.
- The browser never names an absolute path: every path is resolved inside the
  folder of a tab the server itself opened.
- **What the agent names in a conversation** can be shown or opened even outside
  the project. The browser names a message and a position in it, never a path,
  and the server takes the path from the text it read from the CLI. Outside the
  project it reads only the first bytes of a file named like an image or an MP4
  video, and shows it if it is one; anything else only opens in the system's file
  explorer, which doesn't open or run the file. A CLI's folder and network paths
  are always refused, and a paired device can't open the explorer.
- The images and PDFs of the Files tab, and the images and MP4 videos the agent
  names, travel through a route that takes a pass, never a file name. The server
  hands it out after the same checks as reading the file, and it expires in ten
  minutes and works only for the computer or paired device that asked for it.
  Files are recognized by their bytes, and SVG and HTML are never served by it.
- **A web page (HTML) in the Files tab can be shown formatted**, and it runs
  its own code. It runs in a frame with an origin of its own, without the app's
  credential, storage or page, and with no network: it can't request anything
  from the internet or from the app, open a window, download a file or go to
  another address. What it uses from the project travels inside it, and only
  the kinds of file a page is made of. The view is offered only in Chrome and
  Edge 159 or newer, on a computer, where every way out, WebRTC included, was
  measured to be closed.
- Opening a file or a folder with the system never goes through a shell.
- Nothing is written in any CLI's folder, and the Files tab doesn't show those
  folders even when they fall inside a project. Inside a project, the only
  writes are the shared-memory files, after a preview and your confirmation,
  and a file you edit and save yourself in the Files tab: only the contents of a
  file that already exists, and never if it changed on disk since you opened
  it.
- Git: the app never commits, pushes or rewrites history. It runs four git
  commands that write, each after a dialog that shows it: `git worktree add` to
  open a separate branch in its own folder next to the project,
  `git worktree remove` (never with `--force`), `git branch -d`, or `-D` where
  git would compare the branch with something other than its base (only for a
  branch the app created, once its base has all of its commits), and
  `git merge --ff-only` to merge a branch into its base, which creates no
  commit and refuses if the base moved on. Catching up with the base is a
  rebase that the branch's agent runs in its own terminal. The app never
  connects to a remote: it reads their addresses only to name the site (GitHub,
  GitLab), and the address, which can carry a password, never reaches the page.
  When a separate branch is removed, the ignored notes that changed only there
  go back to the main folder; a CLI's configuration is never copied into a
  branch. The conflict check (`git merge-tree`) writes its objects in a
  temporary folder, not in the repository.

The full list of what is read and what is never opened, per CLI, is in
[`ARCHITECTURE.md`](ARCHITECTURE.md#4-what-is-read-from-each-cli).

## What counts

Anything that breaks one of the statements above: a way to reach the server
from another origin or machine, to read or write outside a tab's folder in any
way not described above, to make the app open a credentials file, or to execute
a command through a crafted session id, path, file name or history file. With
remote access: a way in without pairing, a pairing code that works twice or
survives its attempts, a revoked device that still gets in, or a paired device
doing what only the host may. With the Android app: a pairing QR still good
after it was used or cancelled, a key line that allows more than the tunnel, a
way to make the app connect to a host whose fingerprint changed, a secret
stored unencrypted on the phone, or a share that makes the app read or send its
own files.

Reaching the machine over SSH is outside the app: it's your system's SSH server,
with your user's login. The README recommends a key restricted to the tunnel.
