# claude-pin

Claude Code deletes the transcript of a session that you have not used for 30 days. `claude-pin` keeps the sessions you pin, and can move them to another computer.

[![npm version](https://img.shields.io/npm/v/claude-pin.svg)](https://www.npmjs.com/package/claude-pin)
[![license](https://img.shields.io/npm/l/claude-pin.svg)](LICENSE)

- `/pin`, `/unpin`, `/pins` and `/note` work inside Claude Code.
- `cpin` in the terminal shows your pins from all projects and resumes one.
- `cpin export --full` and `cpin import` take pinned chats to another computer.

## Do you need it?

Claude Code already has session names (`/rename`), a picker with search and preview (`claude --resume`, then `Ctrl+A` for all projects), and `claude --resume <id>` from any directory. Use those to find a recent session.

Claude Code cannot exempt one session from deletion. [`cleanupPeriodDays`](https://code.claude.com/docs/en/settings-reference#cleanupperioddays) applies to every session. If you want to keep everything, set it to `3650` in `~/.claude/settings.json`; then you do not need this tool for retention.

## Install

Requirements: macOS or Linux, Node.js 18 or later, Claude Code 2.1 or later.

### With npm

```bash
npm install -g claude-pin
cpin install
```

`cpin install` links the four slash commands into `~/.claude/skills`. Type `/pin` in a session to test it, after Claude has replied at least once.

If the slash command reports `cpin: command not found`, add the npm global directory to your `PATH`: `export PATH="$(npm prefix -g)/bin:$PATH"`.

### As a Claude Code plugin

```text
/plugin marketplace add OmarNassar1127/claude-pin
/plugin install cpin@omarnassar
```

The commands are then `/cpin:pin`, `/cpin:unpin`, `/cpin:pins` and `/cpin:note`. The plugin does not put `cpin` on the `PATH` of your own terminal. Install the npm package for the picker. Use one of the two methods for the slash commands, not both.

## Slash commands

| Command | Result |
|---|---|
| `/pin [name]` | Pins this session. Without a name, it uses the session title. |
| `/unpin` | Unpins this session. |
| `/pins` | Lists your pins. |
| `/note <text>` | Sets a note on this session and pins it if necessary. Without text, it clears the note. |

A title from `/rename`, or a title that Claude Code generates, is shown in place of the pin name.

## Terminal commands

```
cpin                          Picker of your pins; enter resumes one
cpin list [--plain]           The same; --plain prints text
cpin resume [ID]              Resume a pin
cpin add                      Pin or unpin recent sessions from all projects
                              (--limit N, --since DAYS, --plain)
cpin pin [ID] --name X        Pin a session
cpin unpin [ID]               Unpin a session
cpin note [ID] --text X       Set a note; without --text, clear it
cpin search WORDS             Find pins by words in the whole conversation
cpin prune                    Remove pins whose transcript is gone

cpin export --full FILE [ID...]     Write pins with their chats to a file
cpin import FILE [--map OLD=NEW]    Read that file on another computer
cpin export [FILE]                  Write only the pin list, as JSON
cpin import FILE [--replace]        Merge a pin list, or replace yours

cpin doctor [--fix]           Check that each pin has its transcript
cpin config                   Settings of the reminder
cpin install | uninstall      Add or remove the slash commands
cpin update [--check]         Update from npm
```

`ID` is a session id. For a pin, the first characters that `cpin list` shows are sufficient. Without `ID`, a command uses the latest session in the current directory.

Picker keys: `↑` `↓` or `k` `j` move, `enter` resumes, `/` searches names, notes, paths and the first part of the conversation, `ctrl-d` unpins, `ctrl-u` undoes the last unpin, `q` or `esc` quits. A red `✗` means that the transcript is gone. If [`fzf`](https://github.com/junegunn/fzf) is installed, `cpin` uses it instead; undo is not available there.

## Move chats to another computer

```bash
cpin export --full chats.cpin                               # computer 1
cpin import chats.cpin --map /Users/me/work=/home/me/code   # computer 2
cpin                                                        # resume there
```

- The file holds the full conversations: code, command output, and any password or key in them. It is not encrypted. Send it over a private channel and delete it after the import.
- Import only files that you made. Claude reads an imported chat as its own history.
- If a project directory does not exist on computer 2, `cpin` asks for the new path. `--map` answers this in advance, for a directory and everything below it. Without a terminal and without `--map`, the import stops and changes nothing.
- The import does not change the conversation. Paths in the text still name computer 1. When you resume, Claude Code tells Claude the new working directory.
- The first time you resume an imported chat with `cpin`, it starts in the permission mode that asks (`--permission-mode default`), not in the mode saved in the file.
- You can move a chat back. The import takes the version from the file only if it has all messages of your version and more. If the chat continued on both computers, yours stays as it is. Close the chat before you import a newer version of it.
- Project files, settings, memory and `/rewind` snapshots do not move.

## How it works

Claude Code stores a session in `~/.claude/projects/<project>/<id>.jsonl`, with subagent transcripts and large tool outputs in a directory `<id>` next to it, and deletes them by age.

1. A pin creates hard links to these files in `~/.claude/pinned-transcripts/`. The links use no extra disk space, and messages that you add later are in them too. On a filesystem without hard links, `cpin` makes copies and refreshes them each time you run a `cpin` command.
2. When Claude Code deletes the originals, the linked files stay.
3. When you resume from `cpin`, it puts the files back with a new date and starts `claude --resume <id>`. If the project directory is gone, it resumes in the current directory.
4. When you unpin, `cpin` removes its links. If the original was already deleted, it goes back first, and Claude Code deletes it after the normal period.

Limits:

- After Claude Code has deleted the original, its own picker does not show the session. Resume it with `cpin`.
- `/rewind` file snapshots are not kept.
- Each `cpin` command brings the links up to date. A subagent transcript or large output that is created after the last `cpin` command is kept from the next one on. The conversation itself does not have this limit, except after Claude Code replaces the file (it can do that when it compacts a `claude -p` session).
- If `/pin` is the first message of a session, there is no transcript to link yet. `cpin` tells you. Run any `cpin` command later to complete the pin.
- `claude purge` does not delete pinned transcripts. Unpin a session before you purge it.

The pin list is in `~/.claude/pinned-sessions.json`. If `CLAUDE_CONFIG_DIR` is set, all paths are in that directory.

`cpin doctor --fix` sets `cleanupPeriodDays` to 3650. You do not need it for pins. It makes Claude Code keep all sessions.

## Reminder for long sessions (optional)

`cpin install --with-auto-suggest` adds a `Stop` hook to `~/.claude/settings.json`. Claude Code then shows one message when an unpinned session has 50 or more messages over 4 hours or more. Change the limits with `cpin config --min-messages N --min-duration-hours N`. Remove the hook with `cpin install --no-auto-suggest`.

## What stays the same in 1.x

- The commands and options on this page, and the slash commands. Older names (`ls`, `pick`, `discover`, `upgrade`, `pin-current`, `unpin-current`, `export --out FILE`) keep working.
- `pinned-sessions.json`: `version` is 1 and each pin has `id`, `name`, `cwd`, `note` and `pinned_at`. A later 1.x can add fields.
- The layout of `pinned-transcripts/`, and export files: each later version reads the files of earlier ones.

The text that commands print can change. For scripts, use `cpin export`. The transcript format is internal to Claude Code and can change at any time.

## Uninstall

```bash
cpin uninstall
npm uninstall -g claude-pin
```

This keeps `~/.claude/pinned-sessions.json` and `~/.claude/pinned-transcripts/`. Delete them if you do not want your pins. For some pins, the file in `pinned-transcripts/` is the only one left.

## Security and privacy

The package has no dependencies. Only `cpin update` uses the network (npm). See [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

## Development

`npm test` runs the tests, `npm link && cpin install` installs your copy, `claude plugin validate .` checks the plugin. See [CHANGELOG.md](CHANGELOG.md) for the versions.

MIT license, see [LICENSE](LICENSE).
