const fs = require('fs');
const path = require('path');
const session = require('./session');
const store = require('./store');

// Claude Code deletes sessions under projects/ that have not been used for
// cleanupPeriodDays. A pin therefore holds its own entry for the session in
// pinned-transcripts/, with the same layout: <project>/<id>.jsonl is the transcript,
// <project>/<id>/ holds subagent transcripts and large tool outputs. The entries are
// hard links: no extra disk space, and messages added later show up in them too.
// A copy is the fallback for filesystems without hard links.
const { keptDir, projectsDir, findAnySessionPath, messageIds, UUID_PATTERN } = session;

const SIDE_DIRS = ['subagents', 'tool-results'];
const sideDir = transcript => transcript.slice(0, -'.jsonl'.length);

function findKept(id) {
  return findAnySessionPath(id, keptDir());
}

// Relative paths of the files that belong to a transcript. Symlinks are left out.
function sideFiles(transcript) {
  const files = [];
  const walk = rel => {
    let entries;
    try { entries = fs.readdirSync(path.join(sideDir(transcript), rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue; // .DS_Store and the like
      if (e.isDirectory()) walk(path.join(rel, e.name));
      else if (e.isFile()) files.push(path.join(rel, e.name));
    }
  };
  SIDE_DIRS.forEach(walk);
  return files;
}

// Put src in the place of dst in one step. With `aside`, the old dst gets that name.
function linkOrCopy(src, dst, aside) {
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  const tmp = `${dst}.tmp-${store.randomSuffix()}`;
  try {
    try {
      fs.linkSync(fs.realpathSync(src), tmp); // Linux would link a symlink itself
    } catch {
      fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(tmp, 0o600);
      const { atime, mtime } = fs.statSync(src);
      fs.utimesSync(tmp, atime, mtime);
    }
    if (aside) fs.renameSync(dst, aside);
    fs.renameSync(tmp, dst);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const sameFile = (a, b) => (a.ino === b.ino && a.dev === b.dev) || (a.size === b.size && a.mtimeMs === b.mtimeMs);

// Bring the side files of one transcript to another. These only grow, so a smaller
// file never replaces a larger one.
function linkSide(from, to) {
  for (const f of sideFiles(from)) {
    const src = path.join(sideDir(from), f);
    const dst = path.join(sideDir(to), f);
    const a = fs.statSync(src);
    const b = fs.existsSync(dst) ? fs.statSync(dst) : null;
    if (!b || (!sameFile(a, b) && a.size >= b.size)) linkOrCopy(src, dst);
  }
}

// How the messages in file a relate to those in b: 'same', 'older' (b has all of a and
// more), 'newer', or 'different' (each has messages that the other lacks).
function compare(a, b) {
  const inA = messageIds(a);
  const inB = messageIds(b);
  const aInB = [...inA].every(id => inB.has(id));
  const bInA = [...inB].every(id => inA.has(id));
  if (aInB) return bInA ? 'same' : 'older';
  return bInA ? 'newer' : 'different';
}

// Run fn on everything kept for one pin. The transcript goes last: as long as it is
// there, sync() tries again.
function eachKept(file, fn) {
  const dir = path.dirname(file);
  const id = path.basename(file, '.jsonl');
  const others = fs.readdirSync(dir).filter(f => f === id || f.startsWith(`${id}.replaced-`));
  for (const f of [...others, `${id}.jsonl`]) fn(path.join(dir, f));
  try { fs.rmdirSync(dir); } catch { /* other pins in this project */ }
}
const removeKept = file => eachKept(file, f => fs.rmSync(f, { recursive: true, force: true }));

function keep(id) {
  const src = findAnySessionPath(id);
  if (!src) return;
  const dst = path.join(keptDir(), path.basename(path.dirname(src)), path.basename(src));
  const old = findKept(id);
  if (old && old !== dst) { // the session moved to another directory
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    eachKept(old, f => fs.renameSync(f, path.join(path.dirname(dst), path.basename(f))));
  }
  if (!old) {
    linkOrCopy(src, dst);
  } else if (!sameFile(fs.statSync(src), fs.statSync(dst))) {
    // Claude Code replaced the file, or this is a copy that is out of date. After a
    // compaction the new file can lack old messages: keep the old file too.
    const change = compare(src, dst);
    const aside = change === 'different' && `${sideDir(dst)}.replaced-${Date.now()}.jsonl`;
    if (change !== 'older') linkOrCopy(src, dst, aside);
  }
  linkSide(src, dst);
}

// Put a deleted session back where Claude Code looks for it. The new date matters:
// clean-up goes by file age and would delete the files again.
function restore(id) {
  let file = findAnySessionPath(id);
  const kept = findKept(id);
  if (!file) {
    if (!kept) return null;
    file = path.join(projectsDir(), path.relative(keptDir(), kept));
    linkOrCopy(kept, file);
  }
  if (kept) linkSide(kept, file);
  const now = new Date();
  for (const f of sideFiles(file)) fs.utimesSync(path.join(sideDir(file), f), now, now);
  fs.utimesSync(file, now, now);
  return file;
}

// Bring pinned-transcripts/ in line with the pin list. Returns failures as
// [{ id, message }]. An unpinned session goes back to Claude Code's own clean-up, so
// unpinning never deletes the last copy. Call it with the store locked, or use syncAll().
function sync(pins) {
  const failed = [];
  const attempt = (id, fn) => {
    try { fn(); } catch (err) { failed.push({ id, message: err.message }); }
  };
  const pinned = new Set(pins.map(p => p.id));
  for (const id of pinned) attempt(id, () => keep(id));

  const root = keptDir();
  if (!fs.existsSync(root)) return failed;
  if (fs.statSync(root).mode & 0o077) fs.chmodSync(root, 0o700); // conversations hold secrets
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = path.join(root, project.name);
    if (project.name.startsWith('.import-')) { // unpacked by an import that was killed
      if (Date.now() - fs.statSync(dir).mtimeMs > 86400 * 1000) fs.rmSync(dir, { recursive: true, force: true });
      continue;
    }
    for (const f of fs.readdirSync(dir)) {
      const id = path.basename(f, '.jsonl');
      if (!f.endsWith('.jsonl') || !UUID_PATTERN.test(id) || pinned.has(id)) continue;
      attempt(id, () => {
        const live = findAnySessionPath(id);
        if (live) linkSide(path.join(dir, f), live);
        else restore(id);
        removeKept(path.join(dir, f));
      });
    }
  }
  return failed;
}

// Without a pin list there is nothing to compare with.
function syncAll() {
  const list = store.storePath();
  if (!fs.existsSync(list)) return [];
  if (fs.statSync(list).mode & 0o077) fs.chmodSync(list, 0o600); // 0644 before 1.0.0
  return store.withLock(() => sync(store.list()));
}

module.exports = { SIDE_DIRS, sideDir, sideFiles, findKept, linkOrCopy, linkSide, compare, restore, sync, syncAll };
