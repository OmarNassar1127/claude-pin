# Privacy

`claude-pin` is a local-only tool. It does **not** collect, transmit, or share any data with the author, Anthropic, npm, or any third party.

## What `claude-pin` reads

- `~/.claude/projects/*/<session-id>.jsonl`, and the subagent transcripts and large tool outputs next to it: the sessions you pin. `cpin add` also reads the most recent sessions of all projects (50 by default) to show their titles. The optional reminder hook reads the transcript of the current session.
- `~/.claude/settings.json`: to show or change the settings below.

## What `claude-pin` writes

- `~/.claude/pinned-sessions.json`: your pin list, with id, name, working directory, note and date.
- `~/.claude/pinned-transcripts/`: hard links to (or copies of) the files of each pinned session. This keeps the full conversation after Claude Code deletes the original, until you unpin.
- `~/.claude/projects/`: when you resume or unpin a session that Claude Code deleted, its files are put back here. `cpin import` also updates a chat here if the imported file has newer messages.
- `~/.claude/skills/{pin,unpin,pins,note}`: links to the package, created by `cpin install`.
- `~/.claude/settings.json`: only when you run `cpin doctor --fix` (`cleanupPeriodDays`), or add or remove the reminder hook.
- The file you name in `cpin export`. With `--full` it holds the full conversations of your pins, not encrypted.
- An empty marker file in the system temp directory for each session that got the reminder.

## What `claude-pin` sends

Nothing about you or your sessions. `cpin update` runs `npm`, which contacts the npm registry. There is no other network use and there are no dependencies.

## Uninstalling

```bash
cpin uninstall
npm uninstall -g claude-pin
```

The pin list and the pinned transcripts stay. Delete `~/.claude/pinned-sessions.json` and `~/.claude/pinned-transcripts/` to remove them.

## Contact

Questions about privacy or this policy: omar.portero.nassar1@gmail.com or file an issue at https://github.com/OmarNassar1127/claude-pin/issues.

_Last updated: 2026-12-24._
