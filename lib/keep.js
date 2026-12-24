const fs = require('fs');
const path = require('path');
const session = require('./session');

// Claude Code deletes transcripts under projects/ that have not been used for
// cleanupPeriodDays. A pin therefore holds its own entry for the transcript in
// pinned-transcripts/, with the same <project>/<id>.jsonl layout. The entry is a
// hard link: no extra disk space, and messages added later show up in it too.
// A copy is the fallback for filesystems without hard links.
const { keptDir, projectsDir, findAnySessionPath, UUID_PATTERN } = session;

function findKept(id) {
  return findAnySessionPath(id, keptDir());
}

function linkOrCopy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  const tmp = `${dst}.tmp-${process.pid}`;
  fs.rmSync(tmp, { force: true });
  try {
    fs.linkSync(src, tmp);
  } catch {
    fs.copyFileSync(src, tmp);
    const { atime, mtime } = fs.statSync(src);
    fs.utimesSync(tmp, atime, mtime);
  }
  fs.renameSync(tmp, dst);
}

function removeKept(file) {
  fs.rmSync(file, { force: true });
  try { fs.rmdirSync(path.dirname(file)); } catch { /* other pins in this project */ }
}

function keep(id) {
  const src = findAnySessionPath(id);
  if (!src) return;
  const dst = path.join(keptDir(), path.basename(path.dirname(src)), path.basename(src));
  const old = findKept(id);
  if (old) {
    const a = fs.statSync(src);
    const b = fs.statSync(old);
    const same = a.ino === b.ino || (a.size === b.size && a.mtimeMs === b.mtimeMs);
    if (same && old === dst) return;
    // A shorter file under the same id is not a newer version of the conversation.
    if (a.size < b.size) return;
  }
  linkOrCopy(src, dst);
  if (old && old !== dst) removeKept(old);
}

// Put a deleted transcript back where Claude Code looks for it. The new mtime
// matters: clean-up goes by file age and would delete the file again.
function restore(id) {
  let file = findAnySessionPath(id);
  if (!file) {
    const kept = findKept(id);
    if (!kept) return null;
    file = path.join(projectsDir(), path.relative(keptDir(), kept));
    linkOrCopy(kept, file);
  }
  const now = new Date();
  fs.utimesSync(file, now, now);
  return file;
}

// Bring pinned-transcripts/ in line with the pin list. Returns failures as
// [{ id, message }]. An unpinned transcript goes back to Claude Code's own
// clean-up, so unpinning never deletes the last copy.
function sync(pins) {
  const failed = [];
  const attempt = (id, fn) => {
    try { fn(); } catch (err) { failed.push({ id, message: err.message }); }
  };
  const pinned = new Set(pins.map(p => p.id).filter(id => UUID_PATTERN.test(id)));
  for (const id of pinned) attempt(id, () => keep(id));

  const root = keptDir();
  if (!fs.existsSync(root)) return failed;
  for (const project of fs.readdirSync(root)) {
    const dir = path.join(root, project);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      const id = path.basename(f, '.jsonl');
      if (!UUID_PATTERN.test(id) || pinned.has(id)) continue;
      attempt(id, () => {
        if (!findAnySessionPath(id)) restore(id);
        removeKept(path.join(dir, f));
      });
    }
  }
  return failed;
}

module.exports = { findKept, restore, sync };
