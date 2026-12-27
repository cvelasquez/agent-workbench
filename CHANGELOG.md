# Changelog

All notable changes to Agent Workbench. Versions follow
[semantic versioning](https://semver.org).

## 1.4.1 - 2026-12-26

### Changed

- **HTML files in Files open formatted**, like Markdown, with **Formatted** and
  **Source** at the top. The page runs in a closed view, with no internet and
  without the app's credential. If it uses something from the internet, a line
  says what's missing and where it comes from, and a button opens the page with
  the default app. In Chrome and Edge 159 or newer, on a computer; anywhere else
  you see the source.
- **MP4 videos the agent names play in the conversation**, from the project or
  outside it: the first frame shows under the paragraph that names it, and a
  click plays it large, with sound. The narrator waits while it plays. In Files,
  a video still opens with your default app.
- **Antigravity CLI's model picker lists the models of your account**, one line
  per model. The app asks the CLI for them (`agy models`) a few seconds after
  you open a tab, at most every six hours. Changing the model keeps the effort
  level, or the closest one the new model has, and the effort picker offers only
  the levels of the model in use.
- **Antigravity CLI's plan limits are those of the model in use.** Gemini models
  have one quota, and Claude and GPT models another; the meter used to show the
  most used one, whichever it was. Hover over it to see them all.
- **The guide behind the help project explains how to use your own API key**
  with each of the five CLIs. You set it up in the CLI: the app has no field for
  a key, and never sees yours.

### Fixed

- **Security: ending a live voice conversation with Antigravity CLI could
  approve the command it was asking about**, and the microphone stayed on with
  the button off. Switching to another tab or window, or reloading the page,
  also ends the conversation, so it could happen without touching the button.
  The app now looks at the CLI's screen first, and never presses a key that a
  request could take. The CLI can't end the conversation while a request is
  open: the button stays red, the app says the microphone is still on, and it
  ends by itself once you answer. Ending a dictation had the same risk when its
  recording had already stopped.
- **Security: a message to Codex could answer one of its dialogs.** Codex draws
  some of them over the conversation, such as "Enable full access?", and a "1"
  in your message could accept it. Nothing is sent while one is open, or while
  you're going back in the conversation from its terminal: the app says so, and
  your message stays in the message box.
- **Messages reach Claude Code while its box shows a hint.** With a recent
  update of the CLI (seen in 2.1.358), the app took the first letter of the hint
  for something you had typed and didn't send your message. It happened after a
  connection error ("Send a message to try again"), with the first message of a
  conversation, with a second one in the queue, and with a suggestion on screen,
  which no longer reached the message box either. With one draft stashed in the
  CLI and another typed in its box, sending could also lose the stashed one: now
  nothing is sent, the app says so, and both stay.
- **Claude Code's questions show as cards again.** A recent update of the CLI
  (seen from 2.1.351 on) redrew its question menu, and the conversation only
  said that it was waiting for you. The app reads both menus. With the new one,
  the answer to a question with several choices is sent too: it stayed in the
  CLI.
- **Antigravity CLI's permission and question cards show in long conversations
  too.** Once the conversation filled its terminal, the app didn't recognize
  them and there was no card to answer. Checked end to end with version 1.6.4.
- **Messages reach Codex from a phone.** They could stay typed in its box
  without being sent. The same happened on a computer with a long folder path,
  your own `/statusline`, a message of 22 to 32 lines, a first message starting
  with "1.", or a busy computer. The permissions picker had the same problem.
- **Ending a Codex voice chat never opens another one**, which happened if the
  chat had already dropped by itself. The app now says when a chat ends on its
  own, and takes over one you started in the CLI instead of closing it.
- **A live voice conversation with Antigravity CLI reads well**: what you said
  and the whole answer. It used to show the CLI's own instructions as your
  message, the audio as a broken image, and an answer that started halfway.
- **The narrator waits while the microphone is on.** What it read ended up in
  your dictation. Now it goes quiet, and picks up where it stopped.
- **Shift+Tab keeps switching tabs when one of them has the console open.**
  Arriving at that tab gave the keyboard to the console: the next Shift+Tab, and
  whatever you typed, went to it instead of the message box. A console now gets
  the keyboard only when you open it, choose it or click it.
- An image or a PDF closed while it loads no longer leaves its file open on the
  server.
- The live voice button offers holding Space only where Space starts it: with
  Antigravity CLI, Space dictates.
- The comment that shared memory leaves in the project's `.gitignore` is in
  English, whatever the app's language.

## 1.4.0 - 2026-12-23

### Added

- **Reply to a message of the agent**, as in a chat app and with every CLI. The
  button is at the foot of each of its messages: the message goes quoted above
  what you write, and the agent gets your text first, with the quote below it.
  Select part of the message to quote only that part, and click a quote to go
  back to the original. The quote is saved with your draft, and comes back to
  the message box with your message when you stop it, edit it or go back. A
  command such as `/compact` goes alone, and the quote waits for your next
  message.
- **Images the agent names show in the conversation**, as thumbnails under the
  paragraph that names them: a screenshot it just took, for example, in the
  project or outside it. Click one to see it large. A folder or a file outside
  the project that the agent names opens in the system's file explorer, with
  the file selected: the app never opens or runs it. On a phone the thumbnails
  show, but nothing opens in the explorer.

### Changed

- **The notice shown once per version, and ?, ask for a star on GitHub first**,
  with the donation next to it. Once you've opened GitHub from the app, the
  notice doesn't ask for the star again.

### Fixed

- **Security, on Windows: opening a file or a folder from the app could run a
  command.** If its path had an `&` and no spaces, Windows ran what came after
  the `&`. It happened with **Open with the default app** and the folder
  buttons in Files, with a folder the agent names in the conversation, and with
  the backup's **Open folder**, in every version before this one. Opening
  something no longer goes through the command prompt. If you use Agent
  Workbench on Windows, update.
- **Antigravity CLI works end to end again**, checked with version 1.6.1:
  - Choosing **Plan** no longer leaves the CLI in its automatic mode. The app
    now watches the CLI's screen while it changes the mode, and presses nothing
    if a menu is open there.
  - Its permission requests and its questions show as cards you answer in the
    conversation.
  - Notes, scheduled messages and editing a queued message work while the CLI
    runs something in the background.
  - The effort includes **Very high**, and the context meter counts against the
    same limit the CLI does.
  - A command that fails shows as failed, a tab with a pending question says
    it's waiting for you, and one with a plan to review says it's idle.
  - Files it names as `file:///` links open in Files.
  - An error of the model shows as one notice, which goes away if the CLI
    retries and gets an answer.
  - If the CLI opened without internet, the tab says it couldn't verify your
    account and offers **Relaunch**. It used to lose every message silently.
  - The status line dialog no longer offers to ask its own agent to set it up:
    since 1.5.24 that agent can't edit the CLI's folder.
- **Codex and Antigravity CLI get symbols and emoji whole on Windows.** Arrows,
  curly quotes, long dashes and emoji were lost from what the app sent them;
  only older versions of Windows may still drop some. Codex also keeps the line
  break after a very short first line.
- **Going back with Codex finds more messages**: those with paragraphs, lists,
  quotes or tables, and those taller than its screen. **↩** and **Edit** failed
  on them.
- **Plans shows again what Claude Code writes in its temp folder.** It had
  listed nothing from there since Claude Code 2.1.330.

## 1.3.1 - 2026-12-17

### Changed

- **Tabs show the conversation's title first**, then its branch and folder, so
  several tabs of one project can be told apart. The name uses the same font as
  the folder path in the header, and the tooltip lists the title, the folder,
  the branch and the state, one per line. The phone's list of tabs follows the
  same order.
- **The CLI badge shows on the tabs only when the open ones use more than one
  CLI.** With a mouse, the close button no longer takes room from the name: it
  shows over its end.
- **Removing or merging a separate branch names each conversation** by its
  title, or by the name you gave its tab, instead of repeating the branch's
  folder. With several open, you can tell which one you're keeping in the main
  folder.
- **When a command window keeps a branch's folder open, the remove dialog says
  what it's running**, such as "(cmd.exe, PID 23012 - postgres.exe)", so you can
  tell whether it's safe to end.

### Fixed

- **A branch says ✓ Merged into main only when it brought commits of its own.**
  One that had just caught up with main said so too, with all its work still
  uncommitted. Its row now says how many files are uncommitted, or **no
  changes**, and the remove dialog says it has no commits of its own. Branches
  an agent creates with git said it from the start; that's fixed too.
- **Going back to a message works again with Claude Code 2.1.351**, which
  renamed a title in its menu: **↩** failed on every message. A menu the app
  can't read is now closed too. It used to stay open, and your next message
  would have picked its first option, which restores files.
- Tabs no longer read "CC …" when there was room for their name.

## 1.3.0 - 2026-12-14

### Added

- **Help inside the app.** At the bottom of the projects sidebar, **Create help
  project** opens a conversation with your CLI in a folder that holds this
  version's documentation: a new guide that explains every part of the app and
  what to do when something fails, the README, this changelog and the
  interface's texts. The agent answers in your language, naming buttons as you
  see them, and it starts read-only. Each question uses your CLI and its quota.
  Later, ⚙ Settings › More › **Open help** opens another conversation. The
  folder is written only when you create it, inside the app's own
  configuration folder.
- **Images and PDFs show in Files.** A PNG, JPEG, GIF or WebP opens right there,
  and a PDF too in a desktop browser, with its pages, zoom and search. In a PDF,
  Ctrl+click (⌘+click on a Mac) opens a link in another browser tab and keeps
  the PDF open. Files are recognized by their contents, not by their name, and
  SVG and HTML still don't show.
- **The viewer tells you when a document changes on disk.** If a file in Files
  or a plan in Plans changes while you read it, for example because the agent
  rewrote it, the viewer says so and offers **Show the new version** or **Keep
  this one**. Saving the same content again doesn't count as a change.
- **Go back to before a message with Codex.** With Codex 0.172 or newer, **↩** on
  a message goes back to before it and brings it back to the message box, and
  **Edit** on the "sent" bubble stops the agent and does the same. Codex undoes
  only the conversation: the dialog lists the files that stay as they are. The
  conversation, the context meter and the backup now follow a Codex
  conversation after going back, also when you do it by hand in the CLI.
- **Send a note to a new conversation with Codex and Antigravity CLI**, not only
  with Claude Code. The app writes the note once the CLI's box is ready; if the
  CLI asks something when it starts, you answer it in its tab and the note goes
  out after. If the CLI isn't ready within a minute, nothing is typed: the note
  stays in that tab's message box, with its images, and the app tells you.

### Changed

- **Settings are grouped in sections that fold**, one open at a time, and each
  header shows what's chosen in it, so everything fits on a laptop screen even
  with several CLIs.
- **Searching the conversation looks at what was said**: the messages, the
  questions with their options and the notices, not the commands and the
  tools' output. Copying a card still includes its tools.
- **Queued and sent messages show their images**, instead of "+1 image".
- **A merged branch says so in green** in Changes: **✓ Merged into main** and,
  when nothing is left uncommitted, that removing it loses no commits. The
  merge window marks what was merged the same way, above anything that stops
  the removal, so a blocked removal no longer reads as a failed merge.
- **A branch an agent already pushed to the remote says so.** Its row adds
  "already in origin/main", and the merge window says merging only brings your
  local main up to date. The app reads what this PC last pushed or fetched,
  without connecting anywhere.
- A plan open in Plans has the button that puts its path in your message, as a
  file in Files does.

### Fixed

- On Windows, with the app started outside Windows Terminal, Claude Code drew
  its input box differently, and dictation, editing the queue, the CLI's
  suggestions, question cards and **↩** couldn't find it. Every terminal the
  app opens now says which kind of terminal it is.
- Merging or removing a separate branch no longer asks to combine a note change
  that the main folder already had, inside a bigger change of its own.
- When the main folder already has everything in a branch's notes, the request
  for the branch's agent tells it to copy the main folder's version, so
  removing the branch goes through instead of asking about the same notes
  again.

## 1.2.2 - 2026-12-05

### Changed

- **Choose the model Claude Code opens with.** **Model when opening Claude
  Code**, in Settings, starts every new conversation with the model you pick. A
  conversation that resumes keeps the model it was using, and the CLI's own
  settings aren't touched. The model picker in a conversation now also warns
  that Claude Code saves what you pick there as its default. Needs Claude Code
  2.1.335 or later.
- **A conversation in a separate branch can stay with you when you remove the
  branch.** The removal dialog has **Keep in the main folder**, with a box for
  each conversation of Claude Code, Codex or OpenCode, checked when the branch
  is merged: the same tab carries on in the main folder with all its context,
  and a line for the agent waits in the message box, not yet sent. From a
  branch already removed, **↪** with the same CLI continues the whole
  conversation in the main folder, instead of a summary.
- **Merging and removing a branch take one window.** After **Merge**, the same
  window goes on to the removal plan, with a single **Remove the separate
  branch** button. When removing goes as the plan said, the window closes by
  itself; if anything differs, it stays open with the details.
- **Dictation shows up in the message box as you speak** with Claude Code, in
  gray where the text will land. When you let go, the text is complete, and one
  Ctrl+Z takes it out.

### Fixed

- Long or slow dictations with Claude Code no longer end in "No speech was
  detected" with the text left in the CLI's box: the app waits while the CLI is
  transcribing, and reads a dictation longer than the box shows.

## 1.2.1 - 2026-12-02

### Changed

- **A note stays the same on both PCs.** A note imported from another PC is now
  the same note on both: what you change on one reaches the other when you open
  it, with **Undo** next to it. If both changed, the two versions are merged
  line by line, or kept as two notes if they clash. Closing a note on one PC
  doesn't close it on the other, which tells you and lets you choose. Notes
  reach the backup five seconds after you stop typing, instead of a minute.
- **Separate branches travel with the backup.** On your other PC, a
  conversation you moved to a separate branch shows up on it, **↪** continues
  it there, and the `+` offers that branch if its folder is there too. Merging
  and removing a branch still happen on the PC that created it.
- **The project's `+` in the sidebar asks which branch**, like the one in the
  tab bar. Projects without separate branches open right away, as before.
- **A conversation in a separate branch knows where the main folder is.** A new
  conversation in a branch, one moved to it or one continued there with **↪**
  starts with a line in the message box, not yet sent, that tells the agent
  where the main folder is: files git ignores, like an `.env`, stay there. You
  write your request below it.
- **Closing a tab goes back to the last one you were in**, instead of the
  first. Closing several walks back, and **Shift+Tab** follows the same
  history, also right after closing a tab or reloading. The consoles at the
  bottom do the same, each project with its own.
- **Compact takes the place of the Context label**, so nothing moves: hovering
  or focusing the meter shows it, and from 70% the two take turns every five
  seconds while the conversation can be compacted.
- **Closing the app copies what was waiting** to the backup: the notes, the
  list of branches and the last of each conversation, with a time limit. This
  works with Ctrl+C and, on Windows, the window's close button.

### Fixed

- The conversation bar no longer paints over the right column: when it doesn't
  fit, it drops pieces in order, at any width and in any language. On phones,
  the second plan window wraps to its own line instead of running off the
  screen.
- Holding the microphone with Claude Code's dictation off no longer types
  spaces into the CLI's box and ends in "No speech was detected": the app takes
  them out, says the dictation is off and offers **Turn on**. Canceling before
  the CLI starts recording no longer interrupts the agent.
- Changing the backup folder no longer leaves the notes behind.
- A `.worktreeinclude` too large to copy no longer keeps `CLAUDE.md` out of a
  new branch.
- From source, `pnpm start` closes in order on Ctrl+C: before, it was often
  killed before saving, and left the OpenCode server running.

## 1.2.0 - 2026-11-30

### Added

- **Notes travel with the backup.** **Include the notes** copies this PC's notes,
  with their images and files, to the backup folder, and another PC that shares
  it offers to **Import** them at the top of its **Notes** tab. Importing only
  adds: nothing is overwritten, and a note you closed doesn't come back. It's on
  by default: **if your backup is already on, your notes start being copied when
  you update.** To leave them out, uncheck it in the backup dialog.
- **Choose the effort Claude Code opens with.** **Effort when opening Claude
  Code**, in Settings, starts every tab that opens or wakes up at the level you
  pick, including Max, which the CLI doesn't let you save as its default. The
  CLI's own settings aren't touched, and nothing changes until you pick one.
  Needs Claude Code 2.1.332 or later.

### Changed

- **The + for a new tab asks which branch.** In a project with separate
  branches, **+**, **Alt+T** and **New tab** on a phone show a menu with the main
  folder first, then the tab's own branch and the others, so a session doesn't
  open in the wrong one. In any other project they open right away, as before.
- Shared memory asks agents to write paths inside the home folder as `~` or
  `%USERPROFILE%`, without the user name, so notes work on another PC. Projects
  that already have it show an outdated block in **Memory**, where **Update the
  bridge** replaces it.
- The guide to moving to another PC covers separate branches, dependencies,
  credentials and your notes, and the READMEs say what a paired device can't do
  and what the backup does with the notes, in all nine languages.
- The Chinese interface and README call the AI agent 智能体.
- The privacy policy names files among what the Android app shares, as it does
  since 1.0.0.

### Fixed

- Dragging the divider of the right column no longer leaves the window blank.

## 1.1.2 - 2026-11-23

### Changed

- **The backup turns on in one click.** **Measure** is gone: **Turn on** starts
  it right away. Choosing a folder that already holds a backup, like another
  PC's through a sync service, turns it on by itself and says so. Moving your
  own backup, switched off, to another folder doesn't turn it on.
- **Configure is easier to spot.** When a meter needs its CLI's status line,
  **Configure** is a button in the conversation bar with an orange **!**.
- **Ask the agent to set it up.** The status line dialog opens a new tab of that
  CLI and sends its agent the request to add the line, in the app's language.
  The app still never edits the CLI's settings: the agent does, where you can
  see it.
- A project's previous location shows only when the project is expanded, so
  the sidebar stays tidy when everything is collapsed.

## 1.1.1 - 2026-11-20

### Changed

- **Conversations from your other PC appear on their own.** With the backup on
  and its folder synced between two PCs, what one copies shows up in the
  other's sidebar a few seconds after the sync program brings it, without
  reindexing, ready to continue with **↪**, also with the same CLI.
- The npm page links to the project's website, agent-workbench.dev, and the
  READMEs link to it too.

### Fixed

- Every image of a message shows in the conversation. Claude Code sometimes
  attaches only one of the images in a message; the others showed up as a long
  path instead of a thumbnail, and now they show like the rest.
- A scheduled message no longer fails with "the CLI couldn't be opened" when a
  file of its own is briefly busy on Windows: it is tried again a few seconds
  later.

## 1.1.0 - 2026-11-16

### Added

- **Narrator.** The speaker in the conversation bar reads aloud what the agent
  of that tab writes and asks, and, depending on the CLI, says when it's
  waiting for you, so you can follow it while looking at another tab. One tab
  at a time across all windows; tools, code and your own messages are skipped.
  Choose the voice and speed in Settings. Only voices installed on your
  computer are used, so the text never leaves it. Not available inside the
  Android app.

### Changed

- **Notes are the last tab of the side panel**, after Memory, in the same
  order as on a phone. With the console open, the CLI terminal keeps more rows.
- **A tidier conversation bar on phones.** It fits in one line: the
  magnifier opens the search, and the arrow shows the CLI, Branch, text size
  and narrator buttons with both plan usage windows.
- **Send, stop and voice sit below the message box**, so the text gets its
  full width. On a phone the bar has two fixed rows with the send button
  spanning both; on a narrow desktop column the model and effort move to a
  second row.
- The conversation search has the magnifier inside the box. With the bar
  folded on desktop, or when a narrow column leaves no room for the box, a
  separate magnifier opens it.
- The reasoning effort under the agent's messages shows only when it changes.
- On touch screens, a message's copy and rewind buttons sit on its time line
  instead of over the text.

## 1.0.1 - 2026-11-11

### Fixed

- OpenCode 2.2.7 sessions can start and resume, with history, questions, images,
  queued messages and activity updates. OpenCode 1 remains supported.
- CLI startup failures now suggest checking CLI and Agent Workbench updates,
  with the original error, copying, retrying and update instructions.

## 1.0.0 - 2026-11-09

### Added

- **Native voice controls in the message box.** Dictation with Claude Code,
  live conversation with Codex, and both dictation and live conversation with
  Antigravity CLI, depending on the installed CLI version. Hold the dictation
  button or Space for a second to dictate. Dictated text returns to the message
  box for review and sending. Audio is handled by the CLI on its computer.
- **Locate a project after moving its folder or changing PCs.** Pick the new
  folder, preview the conversations that will appear together, and save a local
  association. Conversations in subfolders follow the project too. Old history
  stays intact and can continue in a new session in the new folder, including
  with the same CLI. Available on the host computer only.
- **File attachments in notes.** Add files alongside images, download them, and
  put the note and its attachments in the message box. Shift+Enter continues
  numbered and bulleted lists in notes too.
- **Android app 1.0.0:** share files from other apps to a note on your computer,
  and download note attachments to a location you choose on your phone.
- **More Codex menus as cards in the conversation:** command approvals, file
  edits, terminal input, MCP tools, plan choices and questions. Recognition
  handles wrapped lines and narrow terminals, including the phone layout.
- **More Antigravity CLI features:** image attachments and images in history,
  question cards, plans and Markdown artifacts, running subagents, and token
  counts read from conversation history.
- **More terminal keys on phones:** Enter and 1, 2, 3 for CLI menus, plus more
  navigation, editing and control keys in the console.

### Changed

- Continuing with another CLI leaves the continuation editable in the message
  box so you can add instructions and choose the model before sending. The
  continuation asks the agent to preserve completed work, referenced plans and
  pending approvals; switching CLI does not approve a plan.
  Conversations kept only in the backup can continue with the same CLI too.
- **Compact** appears when hovering over or focusing the context meter, even
  below 70%; from 70% it stays visible.
- With no saved panel preference, **Memory** is visible by default when more
  than one CLI is available.
- The README in all nine languages describes the new features and links to the
  official YouTube channel.

### Fixed

- Codex permission changes can be requested during a session, with feedback
  until the CLI confirms them. The initial model is not assumed before the
  session reports it.
- Codex completion is detected in background tabs. Unrecognized open menus
  count as waiting so a message cannot land inside them.
- Resizing the terminal no longer leaves stale text beyond the current width,
  which could prevent Codex menus from being recognized.
- Codex session Markdown documents and links with spaces open correctly.
- The message box shows **Stop** only while the agent is working or waiting.

## 0.9.1 - 2026-11-04

### Added

- Move an open conversation to a separate branch with Claude Code, Codex or
  OpenCode, keeping its context. Start from the conversation toolbar or its
  row in the project sidebar.
- See Claude Code's suggested next message in the empty message box and accept
  it with Tab or the button on a phone.
- Codex conversations gain controls for models and permissions, plans,
  recognized questions and approvals, and improvements to queued messages and
  input recovery. Available controls depend on the installed Codex version.
- Collapse the conversation toolbar while keeping the context and plan meters
  visible. Each view remembers its own setting.

### Changed

- A message sent to an idle CLI appears immediately in the conversation while
  it is being delivered. Long conversation histories load more promptly.
- Changes shows the last known state while refreshing after switching tabs.

### Fixed

- Claude Code's existing input is set aside before the app sends a message or
  command, so the two do not get joined together.
- Codex's permission selector follows the options supported by the CLI.

## 0.9.0 - 2026-10-27

### Added

- **Schedule a message.** The clock in the message box sends what you wrote on
  its own at the time you pick (in an hour, tomorrow at 9 AM, or a day and a
  time up to 30 days ahead), in the same conversation, with its context. With
  Claude Code, Codex, OpenCode, Pi and, once its status line is set up,
  Antigravity CLI. It's off by default: turn on **Schedule messages** in
  Settings.
  - If the agent is working at that time, the message waits for it to finish;
    if the tab is asleep, the app opens the CLI and sends it. Until then it
    waits at the end of the conversation with **Send now** and **Cancel
    sending**, which puts the text back in the message box, and the tab shows
    a small clock.
  - More than an hour late (the app was closed, the computer asleep), it isn't
    sent on its own: it says it wasn't sent, with **Send now**. Two copies of
    the app open at once never send it twice. Turning the setting off pauses
    what's scheduled, and closing the tab cancels it, after asking.
  - The CLIs that don't say when they're ready get it once the app sees them
    idle with an empty input box, and it counts as sent when it shows up in the
    conversation; if it doesn't, the app says it can't tell whether it arrived
    and doesn't send it again. OpenCode gets it through its server, with the
    conversation's agent and model.
  - Text only: a message with images or files can't be scheduled.
- **Copy a request for your agent**, in the status line dialog of Claude Code
  and Antigravity CLI, copies a short request for an AI agent to add the line
  to the CLI's settings for you, without touching the rest of the file. With
  scheduled messages on, Settings names the CLI that still needs its status
  line for the clock, with **Configure**.
- **To message box** on a note puts its text and images in the message box of
  the active tab, to add to it and send it to the conversation you're in. The
  note stays. On the phone, the view switches to the chat.
- **The Android app 0.9.0** (on Google Play when this version is out):
  - **Share → Agent Workbench** from any app saves images (PNG, JPEG, GIF or
    WebP) and text to a note on your computer, a new one or one you pick, with
    a comment if you like, and goes back to the app you were in. The phone
    keeps no copy, and nothing waits on it if the computer doesn't answer.
  - **Settings → Change address**: if your computer's IP address changes, type
    the new one instead of pairing again. It's saved only if your computer
    answers there, with its fingerprint. When the app can't find your computer,
    the connection screen offers it.

### Changed

- The Android app is built with R8, as Google Play asks from February 2027:
  its code goes from 10.5 MB to 0.7 MB.

### Fixed

- A question card in a tab whose CLI isn't open (asleep or ended) no longer
  takes your click, says "Answered" and then that the CLI didn't confirm: its
  options are off, and the card says why.
- A question left open when its CLI closed is no longer answered by typing into
  the CLI opened later, which doesn't show that menu again and got a "1" at its
  prompt: the card says "The CLI closed with this question open".
- A Claude Code CLI killed abruptly no longer leaves its tab looking idle: the
  status file it leaves behind counts only while its process is alive.

## 0.8.1 - 2026-10-23

### Added

- **Remove a separate branch and lose the new files it has left.** When all
  that's uncommitted in a branch is new files (screenshots, test scripts, a
  build), the remove dialog says how many there are and how much they weigh,
  and offers **Remove and lose these files**. Only what the dialog showed is
  deleted: if anything changed in the meantime, nothing is. It isn't offered
  with a git repository inside, more than 20,000 files, or a file copied from
  the main folder that the branch doesn't ignore, and the dialog says why. A
  changed tracked file still holds the removal back.
  - **Ask the agent to commit them** no longer asks it whether something should
    be discarded: what doesn't belong in the repository stays as it is, and the
    agent says which and why.
- **The remove dialog names the program that has the folder open**, on Windows:
  its name, its executable and its PID, instead of just "another program".
- **A folder the agent names in the conversation opens in the system's file
  explorer** with one click, the way a file opens in the Files tab. Not from a
  paired device, where it would open on the host's desktop.

### Fixed

- Removing a separate branch with paths over 260 characters, on Windows, no
  longer leaves it half-deleted: git now runs with long paths on, and if it
  lets go of the branch without finishing, the app deletes what's left. A
  branch already left like that shows up again in Changes, and removing it
  finishes the job.
- Switching tabs no longer leaves the conversation above the end when its last
  messages have screenshots that load late, and a tab that notified you while
  you were in another one opens at the end.

## 0.8.0 - 2026-10-23

### Added

- **Separate branches: several agents on one project without stepping on each
  other.** **New session on a separate branch**, from a git project in the
  sidebar or from the Changes panel, opens the project on a new branch (or an
  existing one) in its own folder next to it, `<project>.worktrees/`, with its
  own tab. The dialog shows the folder and the git command before creating
  anything. It's optional: nothing changes until you open one.
  - The ignored files the branch needs are copied in: what the project's
    `.worktreeinclude` asks for and, with a box ticked by default, the ignored
    instructions and memory (`CLAUDE.md`, `AGENTS.md`, `.agents/memory/`).
    Never a CLI's configuration.
  - Its sessions show inside its project in the sidebar, and its tab is marked
    with the branch.
  - The Changes panel lists every branch: what isn't committed yet, how many
    commits aren't merged, and whether it's merged.
  - **Remove** takes its folder away with `git worktree remove`, never with
    `--force`. The notes that changed in the branch go back to the main folder;
    if a note changed on both sides, the two versions are merged the way git
    merges code, and you only choose where both changed the same lines. The
    dialog has a single main button: when something is in the way, the button
    is what clears it.
  - A removed branch's conversation can be reopened (**Reopen the branch**
    opens it again in its own folder, and creates the branch again at its last
    commit if it was deleted) or continued in the main folder, with the same
    CLI or another one.
  - A branch the app created whose folder was removed stays listed, with
    **Delete branch** (`git branch -d`, so only once it's merged).
- **Working as a team on those branches.** For each branch, Changes says how
  far its base has moved on, whether merging it would conflict, and which other
  branch touches the same files.
  - **See changes** shows its commits and files against the base.
  - **Ask for a review** opens another CLI in the branch's folder, read-only
    when that CLI has a way to be (Claude Code's plan mode, Codex's read-only
    sandbox, Antigravity's plan mode, Pi without its edit tools), and the row
    shows its verdict. **Send to the branch** and **Catch up** leave the request
    in the branch agent's message box, without sending it.
  - **Merge into** the base runs `git merge --ff-only` in the base's folder:
    no commit is created, and git refuses if the base has moved on. Merging
    into the main folder brings the branch's notes back too.
- **Your plan's usage limits, next to the context meter.** How much of each
  window you've used (5 hours, the week, or the month on Codex's free plan) and
  when each one resets, in red from 90%. Codex needs nothing; Claude Code and
  Antigravity CLI publish them through their status line. For Claude Code,
  **Configure** gives you the line to paste into `~/.claude/settings.json`, and
  it only works with a subscription plan. OpenCode and Pi don't publish their
  limits.
- **Compact.** From 70% of the context, a button in the meter's row sends
  `/compact` to the CLI, without touching what you're writing.
- **Edit a queued message.** Each queued message has **Edit**, and ↑ in the
  empty message box does the same, as in the CLI: the queue comes out of the
  CLI and back to the box to fix, and it's queued again when you send it. All
  queued messages come out together, because no CLI takes out just one. With
  Claude Code, Antigravity CLI and, on Windows, Pi; OpenCode has already stored
  the message by then.
- **The agent's question shows up before you answer it.** Claude Code often
  writes a question to its history only once it's answered, so the card didn't
  show until then. Now the app reads the menu from the CLI's screen while it
  waits, and you answer it from the conversation. Before sending any answer,
  also from a card further up, the screen is read again: if the question
  changed or the menu was touched in the CLI tab, nothing is written and the
  card says so.

### Changed

- **The app now runs git commands that write, only for separate branches:**
  `git worktree add`, `git worktree remove`, `git branch -d` (only for a branch
  the app created and that is merged) and `git merge --ff-only`, each after a
  dialog that shows it. It still never commits, pushes or rewrites history.
- "Continue with…" in the conversation is now an icon of two arrows, with "CLI"
  next to it.
- Opening a new session from the projects sidebar (the +, a new project or a
  separate branch) hides the sidebar; opening one from the history doesn't.
- The console at the bottom no longer opens a terminal by itself when you open
  or switch tabs: only when you expand it, or with its + and its link.
- Checked with the CLIs' latest versions: Claude Code 2.1.309, Codex 0.164,
  OpenCode 1.19.4, Antigravity CLI 1.4.6 and Pi 1.4.0.

### Fixed

- **After compacting**, from the button or from the CLI's terminal, the meter
  says "not measured" until the next response, instead of the size from before
  compacting (or 0 with Codex). Claude Code 2.1.305 and Antigravity CLI 1.4.3
  write `/compact` as one of your messages: it no longer shows as a card, and
  "Context compacted" shows in its place.
- A Claude Code session that is idle while a command keeps running in the
  background (a dev server, a watch loop) no longer shows as working, and no
  longer holds back the notification that it finished.
- In Antigravity CLI, a first message sent while the CLI asks whether to trust
  the folder is no longer lost: nothing is written, the app says why, and the
  text goes back to the box.
- In a multiple-choice question, a typed answer is turned down with a notice
  instead of being sent: the CLI took it as ticking a box, and another option
  got picked.

## 0.7.0 - 2026-10-16

### Added

- **Edit a file from the Files tab.** A text file open in the viewer, a `.env`
  for instance, has **Edit**: change it, and **Save** (or Ctrl+S) writes it
  back with its own line endings. Cancel asks before discarding changes, and Esc
  never discards anything.
  - **If the agent changed the file while you were editing, nothing is
    overwritten.** You discard your changes, or move them to the new version:
    it loads in the editor with the lines you changed listed above it, and you
    carry them over and save. No copy is saved anywhere, so a `.env` with keys
    can't end up in a commit by accident.
  - What you're writing survives switching documents or tabs, a document with
    unsaved changes isn't closed by the × or by the limit of open documents, and
    reloading the page asks first.
  - Only files that already exist inside the project: nothing is created,
    renamed or deleted. A file over 512 KB, one that isn't plain UTF-8 text, or
    a read-only one can be viewed but not saved.
  - It works from the phone and from a paired computer too.
  - Next to ⟳, the viewer also has the button that puts the file's path in your
    message.
- **A message you send while the agent works shows in the conversation.** It
  waits at the end, marked as queued, until the CLI delivers it: Claude Code
  and OpenCode from their history, Pi and Antigravity from what the app sent.
  Codex doesn't queue: it reads the message right away.
  - **Force send now** makes the agent read it at once: Ctrl+X Ctrl+S in Claude
    Code, Alt+M in Antigravity, and in Pi a stop and resend. OpenCode shows the
    queue without the button.
- **Fix a message you just sent, with Claude Code.** A message you stop before
  the agent does anything leaves the conversation and comes back to the message
  box, as in the CLI.
  - **↩ on a message goes back to before it.** A dialog offers to undo the
    conversation and the code, or only the conversation; the app drives the
    CLI's rewind menu, checking its screen at every step, and the message comes
    back to the box to edit.
  - The conversation follows the branches Claude Code leaves when you go back,
    and a message stopped and sent again no longer shows twice.
- **Shift+Enter continues a list** in the message box: numbered, lettered or
  bulleted.

### Changed

- **The Files tab no longer shows any CLI's folder.** A project opened in your
  home folder has `~/.claude` inside it: the tree listed it, and the viewer
  could open what was in it. Now those folders aren't listed or searched, and
  nothing in them is opened, not even through a link or a junction.
- The Antigravity model picker offers only the six models Antigravity CLI 1.3.6
  has.

### Fixed

- **Codex sessions compressed by the Codex desktop app show again in the
  sidebar.** The desktop app compresses old sessions to `.jsonl.zst`, and the
  sidebar lost every Codex session; they're read decompressed in memory now, and
  a tab follows Codex when `codex resume` replaces the compressed file.
- A failed command in Codex 0.162 no longer shows as successful.
- A new Codex session no longer stays "untitled" in the sidebar, and its date
  keeps up while Codex writes.

## 0.6.0 — 2026-10-13

### Added

- **Pi is the fifth CLI.** If you have [Pi](https://pi.dev) installed and
  logged in, it gets what the others have: tabs, its past sessions in the
  sidebar, the conversation as cards, the tab dot, the context meter, backup,
  search and "Continue with…" in both directions. The conversation follows the
  active branch of Pi's session tree, and a tab follows Pi when `/new`,
  `/fork` or `/resume` moves it to another session.
  - **Model and thinking-level pickers.** The models are the ones of your Pi
    account; Pi has no permission modes.
  - **Pasted images.** Pi doesn't attach what you paste, so an image travels as
    a file path that the model opens itself.
  - **The app doesn't run `pi` to find it:** it reads the version from Pi's
    package. That works with npm and with the pi.dev installer; a standalone
    `pi` binary isn't recognized.
  - **Pi's "Trust project folder?" question is never answered for you.** While
    it's open, the tab says the CLI is waiting and the message box doesn't
    send: the message's Enter would accept it. Answer it in the CLI tab.
  - **A queued message isn't lost when you interrupt.** If you interrupt Pi
    before it delivers a message you sent while it was working, Pi puts that
    message back in its own editor. The app clears it there and returns the
    text to the message box, unsent, so the next message doesn't go out glued
    to it.
  - Shared memory reaches Pi through `AGENTS.md`.
- **A file the agent names opens with a click.** When the agent mentions a
  file of the project in its answer —`docs/guide.md`, `src/app.ts:12`— the
  mention is a link: it opens the file in the Files tab, in its own document
  tab. Only what exists in the project becomes a link; a branch name or a
  version stays as plain code.
- **Plans puts a document's path in your message.** Each row has the same
  button as the rows of the file tree, so you can ask the agent about a plan
  without looking for it in Files.

### Changed

- **The README says what the CLIs do on their own.** Agent Workbench sends
  nothing anywhere and doesn't change any CLI's settings; a CLI may still check
  for updates or send its own usage data, as it would if you opened it by hand.
- With no CLI installed, the notice also names Pi. And `~/.pi` no longer shows
  in the "New project" folder picker, installed or not.
- **Closing a project's last console tab leaves it closed.** Another one used
  to open at once, so the only way to have no terminal in a project was hiding
  the whole console, which closes the terminals of every project. The empty
  console offers to open one, and folding and unfolding it opens one again.
- Code inside bold text is drawn as code: a file listed as bold with backticks
  no longer shows the backticks.

### Fixed

- **Changing the effort or the model no longer erases the message you were
  writing.** Picking another effort with a half-written message in the box
  emptied the box, in every window.
- **The copy button of a message is no longer covered by the "Go to your
  previous message" arrow.** While a message sits under the arrow, its buttons
  move to the left of it.
- **A long message no longer shows `<pasted_content …>` tags in the
  conversation** (Claude Code). Recent versions of the CLI wrap what you paste
  in those tags when they save it, and a long message sent from the message
  box reaches the CLI as a paste.

## 0.5.4 — 2026-10-12

### Added

- **The tab of an agent that finishes, or stops to wait for you, pulses
  twice.** It lights up like the selected tab —framed in its project's
  color— in two short pulses, at the same moment the notification sounds. With
  several projects open, the sound tells you someone finished and the pulse
  tells you who. It works with the sound and the system notifications off,
  and comes from the same CLIs: the ones that publish their status.

### Fixed

- **The effort picker shows the effort the CLI is really using after you
  reopen it** (Claude Code). A CLI that is opened again —the next day, or
  after restarting the app— starts with the effort saved in its settings, not
  with the last one of the previous run: "max" only lasts for the session. The
  picker kept showing "Max", so you couldn't choose it again without going to
  the CLI. It now shows the configured effort until the first reply confirms
  it; for a resumed session, that's the effort saved for the model the
  session uses.
- **Switching tabs keeps your place in the conversation.** If you had scrolled
  up to read or copy something, coming back to that tab leaves the
  conversation where you left it instead of jumping to the end. The "Jump to
  the end" button pulses twice and shows its label, so you notice the end
  isn't in view, and counts the messages that arrived in the meantime. A tab
  you left at the end still opens at the end.

## 0.5.3 — 2026-10-09

### Changed

- **"Create a folder here" in the "New project" dialog is a button**, with
  the same look as the rest of the app's buttons, and so is "Create".

### Fixed

- **What you type in the message box shows up in every open window as you
  type**: the computer you use over remote access, the one running the app
  and the phone. Before, another window only picked it up when it connected,
  and the phone kept the text it had when it opened until the app was closed.
  Sending from one window also clears the box in the others.
- **The OneDrive folder shows in the "New project" dialog** (Windows). It was
  missing, and with it everything stored there, because Windows reports it
  as a special kind of folder. Real shortcuts and links to other folders
  still don't show.

## 0.5.2 — 2026-10-07

### Added

- **"Jump to your previous message"**: when you scroll up in the conversation,
  an ↑ button appears at its top right corner and takes you to the last
  message you sent, to read a long answer from its start. Click again to go
  to the one before, all the way back to the first message of the session. If
  that message is further back than what is loaded, it loads the earlier
  messages until it finds it.

### Fixed

- **The agent's progress notes show in the conversation** (Claude Code). Since
  version 2.1.278 of the CLI, some of the short notes the agent writes while
  it works ("Found the cause: …") are saved with its reasoning, and the
  conversation skipped them while the CLI's terminal showed them. They now
  show like any other message, also in old conversations, and reach the
  backup, "Continue with…" and the search. With the backup on, it copies
  every session again once, so the notes of past sessions are kept.

## 0.5.1 — 2026-10-06

### Changed

- **The file preview's button puts the path in your message.** On a file that
  can't be previewed (a video, a binary) or that was cut off, "Insert as
  @path" wrote to the CLI's terminal. It's now "Put the path in your message"
  and leaves the quoted path in the message box, like the button on each row
  of the file tree.
- **"Backup…" and "Remote access…" in Settings are buttons**, with the same
  look as the rest of the app's buttons.

### Fixed

- **An image sent while the agent was working shows as a thumbnail** in the
  conversation (Claude Code). It showed the `@"path"` of the pasted file
  instead. It also works in old conversations, when the agent opened the
  image.

## 0.5.0 — 2026-10-04

### Added

- **Earlier messages load as you scroll up** the conversation, without
  clicking "Load earlier messages". The view stays on what you were reading,
  and a small spinner shows while the page arrives.
- **The tab tooltip shows the session title** next to the folder.
- **Several files and plans open at once**, each in its own tab next to
  "← Files" / "← Plans". They stay open when you switch to another project's
  tab and back, and after reloading the page.
- **Markdown files open formatted** from the Files tab, as plans already did,
  with a switch to see the source. A relative link to another file of the
  project opens it in a new tab.
- **Search inside an open file or plan**, like the conversation search:
  Enter and Shift+Enter move between matches.
- **A Settings window (⚙ in the header)**: the language, the terminal theme,
  which panels show, which console new consoles open (PowerShell 7, Windows
  PowerShell, cmd, Git Bash; bash or zsh on macOS and Linux) and which CLIs the
  app uses. A CLI you turn off isn't searched for, offered or read; that
  applies when you restart the app.
- **Hide the Notes and Console sections** from their own bar, with an icon
  that isn't a ×. They come back from Settings. Hiding the console closes its
  terminals, and asks first.

### Changed

- **The active tab is framed in its project's color**, in both themes: in the
  dark theme it was hard to tell which tab was active.
- **The terminal stays dark when the app is in the light theme.** CLIs pick
  their colors for a dark terminal, and yellow or dim text was unreadable on
  white.
- **The language button moved into Settings.** The theme button stays in the
  header.
- **The Android app is on Google Play**:
  [io.github.cvelasquez.agentworkbench](https://play.google.com/store/apps/details?id=io.github.cvelasquez.agentworkbench).
  The README links to it; building from `android/` remains an option.
- **The Memory tab starts hidden**: shared memory is for people who use
  several CLIs. Show it from Settings.
- **"Local copy" is now called "Backup"**, in every language: a folder you
  choose (a synced one works), kept up to date a minute after each change.

### Fixed

- **The message box keeps its cursor and scroll position** when you switch
  tabs and come back. It used to show the top of a long draft, with the
  cursor hidden at the end.
- **Reloading the page keeps the tab you were on**, instead of jumping to the
  first one.
- **The collapsed Notes bar no longer gets squeezed** to a few pixels when the
  console takes most of the column; the console gives up height instead.
- **The console and the notes keep the height you drag them to** while a long
  plan or file is open; they used to shrink back. The console's divider also
  stays under the pointer: it used to land above it, by the height of the
  notes below.
- **Pairing a phone scrolls down to the QR code**, which used to be below the
  fold.

## 0.4.1 — 2026-10-01

### Added

- **A status row under the conversation.** It shows when a message you sent
  is on its way and when it reached the CLI, and whether the agent is working,
  with how long it has been at it. With a CLI that doesn't report its state
  (Codex), it says the message was delivered and there's no reply yet. With
  Claude Code it also lists the subagents still working in the background:
  the agent may have finished its own turn while it waits for them.
- **Jump to the end of the conversation.** A round ↓ button appears when you
  scroll up or jump to a search result, and counts the messages that arrived
  in the meantime.

### Fixed

- **Ctrl+V pastes in the console** (PowerShell) on Windows. It reached the
  shell as a key PowerShell ignores, and only right-click pasted. The agent's
  terminal doesn't change: `Ctrl+V` still reaches the CLI as a key.

## 0.4.0 — 2026-09-25

### Added

- **Remote access over SSH (optional, off by default).** Leave the app running
  on one computer and use it from the browser of another one on the same
  network, with no CLI installed there. The app keeps listening only on
  `127.0.0.1`: the other computer reaches it through an SSH tunnel, so nothing
  is opened to the network. A new ⇄ dialog turns it on (fixed port, applied on
  restart), gives you the tunnel command to copy, pairs a device with a one-time
  code and lists the paired devices, which you can rename or revoke on the spot.
  A paired device can use the whole app but can't manage remote access or open
  files with the host's apps. See "Remote access over SSH" in the README.
- **System notifications.** A bell button in the header: "finished" and "is
  waiting for you", with the tab's name, shown only when the window isn't in
  view. Same rule as the notification sound; each browser keeps its own choice.
- **A phone-sized layout.** Under 768 px the interface becomes a single
  column: the projects sidebar slides in from the left, the active tab sits in
  the header and opens the list of tabs, and a strip switches between the
  conversation, the CLI, changes, files, plans, memory, notes and the console.
  The CLI and console views add a row of keys a phone keyboard lacks (Esc, Tab,
  arrows, Ctrl+C, Ctrl+O, Ctrl+X). Sending a note to a new conversation
  switches to that conversation. On any touch screen, what used to appear on
  hover is always visible, a long press selects a session row, dragging a
  finger over a terminal scrolls it like a mouse wheel (with momentum, and also
  in full-screen CLIs), and Enter in the message box starts a new line: the
  send button sends. `/?tab=<id>` in the address opens that tab. Nothing
  changes on a desktop-sized window.
- **An Android app** (`android/`, not on Google Play yet). It opens the SSH
  tunnel itself, shows the interface in the phone-sized layout, keeps the
  connection in the background and notifies "finished" and "is waiting for
  you" even with the screen off; tapping a notification opens that tab.
  Android's Back closes what's open in the interface before leaving the app.
  See "The Android app" in the README and [`PRIVACY.md`](PRIVACY.md).
- **Pair a phone**, in the remote access dialog: a QR code with the phone's
  SSH key and a one-time code, and the line that adds that key to
  `authorized_keys`, already restricted to the tunnel. The key is generated in
  memory and never written to disk.
- **An unsent message survives closing the app.** What you're typing in a
  tab's message box, pasted text blocks included, is saved a moment after you
  stop typing and comes back to that tab the next time you open Agent
  Workbench, or on your phone. Sending the message or closing the tab discards
  it. Images and attached files aren't kept.
- **Copy a code block.** Every code block in the conversation, plans, memory
  and file previews has its own copy button, so you can copy just those lines
  instead of the whole message.
- **Text size in notes**: the same aA button as the conversation, in the notes
  header, with three sizes and its own setting. Notes start at the size they
  always had.
- **A support notice, once per version.** The first time a version opens, a
  strip under the header says "If Agent Workbench is useful to you, consider
  supporting it", with a link to Buy Me a Coffee and "Not now". It goes away
  by itself after half a minute and doesn't come back until the next version.
  The link also lives in the `?` shortcuts dialog, and the server prints it
  once at startup.

### Changed

- **The file tree's row button puts the path in your message** where the cursor
  is, instead of copying it: what you had in the clipboard stays there, and
  Ctrl+Z takes the path back out. It's the same text as before, the absolute
  path in quotes. The context menu still copies paths.
- **The right panel hides with `»`**, at the left of its title, like the `«` of
  the projects sidebar. It used to be a `×`, which reads as "close".
- **The header's sound, bell and ⇄ buttons light up when they're on**: the
  sound when it plays with a volume above zero, notifications when they're on
  and allowed, and remote access when it's running with at least one paired
  device. Off, they look like any other button. It used to be hard to tell
  whether notifications were on.
- **The message box border takes the project's color while you type**, the
  same color as the tab's underline, so you can see which project the message
  is going to. It used to be the same green for every project.

### Fixed

- **Two windows on the same tab left the terminal drawn for the other one's
  size** until a divider was moved. A window now sends its size again when it
  gets the focus back.
- **Preferences were lost on every restart**: language, notification volume,
  theme, text size, panel widths. The browser kept them per port, and the app
  starts on a new port each time. They now survive restarts.
- **Switching tabs could open the conversation at the top** instead of at the
  end, once you had scrolled up in any tab.
- **The terminal lost its place when its size changed.** Coming back to the CLI
  tab from Changes or Files showed the start of its history, and the first
  scroll jumped there; on a phone, closing the keyboard left it lines above the
  end, no longer following the output, until something was typed. It now
  stays where it was: at the end if it was at the end.
- **Typing in the terminal of a tab without its CLI showed an error banner**
  that stayed after switching tabs. The keys are now ignored quietly, and the
  error banner closes when you pick another tab.
- **An empty message box showed a scrollbar** with the normal and large text
  sizes.
- **A numbered list split by a code block restarted at 1.**

## 0.3.1 — 2026-09-19

### Fixed

- **macOS: no tab could start a CLI** (`posix_spawnp failed`). The terminal
  library ships its helper binary without the executable bit, so the interface
  loaded but every tab failed to open. The app now repairs it when it starts. It
  affected every version up to 0.3.0: update and restart.

### Changed

- Every push, and every release before it is uploaded, now installs the package
  from scratch and starts it on Windows, Linux and macOS, with Node 20 and 22:
  the server has to come up and a pseudo-terminal has to spawn a process. That
  test is what found the bug above.

## 0.3.0 — 2026-09-19

### Added

- **The interface in nine languages**: English, Spanish, German, French,
  Brazilian Portuguese, Russian, Japanese, Korean and Simplified Chinese. It
  opens in the browser's language and switches from the header without
  reloading. Adding a language is one JSON file
  ([how](CONTRIBUTING.md#adding-a-language)).
- **Attach a file** to a message from the composer.
- **Pasted text as a chip**: a long paste becomes a numbered, editable chip in
  the composer and a collapsed card in the thread, instead of flooding both.
- **Notification sounds** when a CLI finishes or is waiting for you, on any
  tab. Synthesized, no audio files; toggle and volume in the header.
- **Open with the system app** from the file tree.
- **Thread font size** control.
- Notes panel moved to the right side.

### Fixed

- Codex on Windows: a long message could be left unsent because the Enter
  arrived while Codex was still processing the paste.
- A task notification from the CLI was drawn as if the user had written it.
- Whatever the app sends to a CLI in natural language (attachments, handoff
  message, the shared-memory block) is now always in English, regardless of the
  interface language.

### Changed

- The server console, the launcher and the documentation are in English.
- Protocol version 8: a page left open across the update asks you to reload.
- Releases are published from GitHub Actions with npm provenance.

## 0.2.0 — 2026-09-16

- Four CLIs behind adapters: Claude Code, Codex, OpenCode and Antigravity CLI.
- Shared memory across CLIs, continue a conversation with another CLI, search
  across every conversation, and the app's own copy of the history with
  Markdown export.

## 0.1.0 — 2026-09-10

- First release: tabs, browsable history, the conversation as cards, context
  meter, git panel and file tree around the Claude Code CLI.
