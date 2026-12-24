# Security

## Report a problem

Use [private vulnerability reporting](https://github.com/OmarNassar1127/claude-pin/security/advisories/new) on GitHub. Do not open a public issue. Fixes are made for the latest version only.

## What is stored where

All paths are in `~/.claude`, or in `CLAUDE_CONFIG_DIR` if that is set.

| Path | Content | Access |
|---|---|---|
| `pinned-sessions.json` | Ids, names, notes, project paths and dates of your pins | 0600 |
| `pinned-transcripts/` | Full conversations of pinned sessions (hard links or copies) | 0700 |
| The file of `cpin export --full` | Full conversations, not encrypted | 0600 |

A conversation holds what Claude saw: code, command output, instruction files, and any password or key in them. `cpin` stores it as plain text, as Claude Code does. Other users of the computer cannot read these files. Programs that run as you can.

## What never leaves your computer

`cpin` sends nothing about you or your sessions. `cpin update` runs `npm`, which contacts the npm registry. There is no other network use. An export file goes only where you take it.

## Import files

Treat a file for `cpin import` as code: import only files that you made. A transcript becomes the history of a Claude session, so a hostile one can try to steer Claude after you resume it.

What `cpin` does about a hostile file:

- It checks the whole file before it writes anything. It refuses ids that are not session ids, and paths outside the directory of the chat.
- It writes only regular files with mode 0600.
- It takes no settings from the file. The first resume starts in the permission mode that asks.
- It does not replace a chat on your computer, unless the file has all messages of that chat and more.
- An export file is not compressed, so a small file cannot fill the disk.

## Other protections

- `cpin` starts other programs without a shell. Session ids must be UUIDs.
- Control characters are removed from titles, names, notes, paths and error messages before they are shown.
- Text after `/pin` and `/note` goes to `cpin` through a quoted heredoc. If the text contains the end marker of that heredoc, `cpin` stops the shell before it can run the rest of the text. This check reads the command line of the parent process. It cannot work if a wrapper program sits between the shell and `cpin`, or if a sandbox blocks `ps` on macOS.
- `cpin update` runs `npm` in your home directory, so that a `.npmrc` in a project cannot choose the registry.
