# claude-pin

Claude Code deletes the transcript of a session that you have not used for 30 days. `claude-pin` keeps the sessions you pin.

[![npm version](https://img.shields.io/npm/v/claude-pin.svg)](https://www.npmjs.com/package/claude-pin)
[![license](https://img.shields.io/npm/l/claude-pin.svg)](LICENSE)

- `/pin`, `/unpin`, `/pins` and `/note` work inside Claude Code.
- `cpin` in the terminal shows your pins from all projects and resumes one.

## Do you need it?

Claude Code already has session names (`/rename`), a picker with search and preview (`claude --resume`, then `Ctrl+A` for all projects), and `claude --resume <id>` from any directory. Use those to find a recent session.

Claude Code cannot exempt one session from deletion. [`cleanupPeriodDays`](https://code.claude.com/docs/en/settings-reference#cleanupperioddays) applies to every session. If you want to keep everything, set it to `3650` in `~/.claude/settings.json`; then you do not need this tool for retention.

`claude-pin` adds:

- Retention for the sessions you choose. The others are still deleted on schedule.
- A note on each pin, for example what you are waiting for.
- One short list of pins across all projects.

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
cpin                          Picker of your pins
cpin list --plain             Pins as text
cpin add                      Pin or unpin recent sessions from all projects
                              (--limit N, --since DAYS, --plain)
cpin pin [id] --name X        Pin a session (default: the latest in this directory)
cpin unpin [id]               Unpin a session (same default)
cpin note <id> --text X       Set a note; without --text, clear it
cpin prune                    Remove pins whose transcript is gone
cpin export [--out FILE]      Write the pin list as JSON
cpin import FILE [--replace]  Merge a pin list, or replace yours
cpin doctor [--fix]           Check that each pin has its transcript
cpin config                   Settings of the reminder
cpin install | uninstall      Add or remove the slash commands
cpin update [--check]         Update from npm
```

`export` and `import` move names and notes. They do not move transcripts.

### Picker keys

| Key | Action |
|---|---|
| `↑` `↓` or `k` `j` | Move |
| `enter` | Resume the session |
| `/` | Search names, notes, paths and the first part of the conversation |
| `ctrl-d` | Unpin |
| `ctrl-u` | Undo the last unpin |
| `q` or `esc` | Quit (`esc` in a search clears the search) |

A red `✗` means that the transcript is gone. If [`fzf`](https://github.com/junegunn/fzf) is installed, `cpin` uses it instead; undo is not available there.

## How it works

Claude Code stores a session in `~/.claude/projects/<project>/<id>.jsonl` and deletes it by file age.

1. A pin creates a hard link to that file in `~/.claude/pinned-transcripts/`. The link uses no extra disk space, and messages that you add later are in it too. On a filesystem without hard links, `cpin` makes a copy and refreshes it each time you run a `cpin` command.
2. When Claude Code deletes the original, the linked file stays.
3. When you resume from `cpin`, it puts the file back with a new date and starts `claude --resume <id>`. If the project directory is gone, it resumes in the current directory.
4. When you unpin, `cpin` removes its link. If the original was already deleted, it goes back first, and Claude Code deletes it after the normal period.

Limits:

- After Claude Code has deleted the original, its own picker does not show the session. Resume it with `cpin`.
- Only the conversation is kept. Subagent transcripts, large tool outputs in separate files and `/rewind` file snapshots are still deleted.
- If `/pin` is the first message of a session, there is no transcript to link yet. `cpin` tells you. Run any `cpin` command later to complete the pin.
- `claude purge` does not delete pinned transcripts. Unpin a session before you purge it.
- Pins from version 0.7 or earlier get their link the first time you run `cpin`.

The pin list is in `~/.claude/pinned-sessions.json`. If `CLAUDE_CONFIG_DIR` is set, all paths are in that directory.

`cpin doctor --fix` sets `cleanupPeriodDays` to 3650. You do not need it for pins. It makes Claude Code keep all sessions.

## Reminder for long sessions (optional)

```bash
cpin install --with-auto-suggest   # add
cpin install --no-auto-suggest     # remove
```

This adds a `Stop` hook to `~/.claude/settings.json`. Claude Code then shows one message when an unpinned session has 50 or more messages over 4 hours or more. Change the limits with `cpin config --min-messages N --min-duration-hours N`.

## Uninstall

```bash
cpin uninstall
npm uninstall -g claude-pin
```

This keeps `~/.claude/pinned-sessions.json` and `~/.claude/pinned-transcripts/`. Delete them if you do not want your pins. For some pins, the file in `pinned-transcripts/` is the only one left.

## Security

- The package has no dependencies. Only `cpin update` uses the network (npm).
- Pinned transcripts are plain text, as are the originals. They keep the original file permissions.
- Slash command arguments go to `cpin` through a quoted heredoc, so the shell does not run them.
- `cpin` starts other programs without a shell and accepts only UUIDs as session ids.
- Control characters are removed from titles, names, notes and previews before they are shown.

See also [PRIVACY.md](PRIVACY.md).

## Development

```bash
git clone https://github.com/OmarNassar1127/claude-pin
cd claude-pin
npm test
npm link && cpin install
claude plugin validate .
```

The transcript format is internal to Claude Code and can change. See [CHANGELOG.md](CHANGELOG.md) for the versions.

MIT license, see [LICENSE](LICENSE).
