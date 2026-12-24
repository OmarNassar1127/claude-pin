const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { UUID_PATTERN, sanitize } = require('./text');

// The format of pinned-sessions.json. Raise it only for a change that an older
// claude-pin cannot read; new optional fields do not need it.
const STORE_VERSION = 1;

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function storePath() {
  return path.join(configDir(), 'pinned-sessions.json');
}

const randomSuffix = () => crypto.randomBytes(6).toString('hex');

// Write a file in one step, so that a crash or a full disk never leaves half of it. A
// symlink at `file` is replaced, not followed.
function writeFileAtomic(file, text, mode = 0o600) {
  const tmp = `${file}.tmp-${randomSuffix()}`;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// Our own files can be symlinks into a dotfiles directory; those must stay links.
function followLink(file) {
  try { return fs.realpathSync(file); } catch { return file; }
}

// Is this lock left behind by a cpin that crashed? It holds the process id of its owner;
// an owner that has not written it yet gets a few seconds.
function isStale(lock) {
  let pid, age;
  try {
    pid = parseInt(fs.readFileSync(lock, 'utf8'), 10);
    age = Date.now() - fs.statSync(lock).mtimeMs;
  } catch {
    return false; // just released
  }
  if (!pid) return age > 5000;
  try { process.kill(pid, 0); return false; } catch (err) { return err.code === 'ESRCH'; }
}

// Two cpin processes must not both load, change and save the pin list.
let locked = false;
function withLock(fn) {
  if (locked) return fn();
  fs.mkdirSync(configDir(), { recursive: true });
  const lock = storePath() + '.lock';
  for (let waited = 0, fd; fd === undefined; waited += 20) {
    try {
      fd = fs.openSync(lock, 'wx', 0o600);
      try { fs.writeSync(fd, String(process.pid)); } catch { /* full disk: an empty lock works too */ }
      fs.closeSync(fd);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (isStale(lock)) fs.rmSync(lock, { force: true });
      else if (waited > 10000) throw new Error(`another cpin is busy. If that is wrong, delete ${lock}`);
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  locked = true;
  try {
    return fn();
  } finally {
    locked = false;
    fs.rmSync(lock, { force: true });
  }
}

// The list can be old, edited by hand or synced from elsewhere: drop what is not a pin
// and make the text safe to print. Unknown fields stay.
function cleanPin(p) {
  if (!p || typeof p.id !== 'string' || !UUID_PATTERN.test(p.id)) return null;
  return {
    ...p,
    name: sanitize(p.name),
    note: sanitize(p.note, 1000),
    cwd: typeof p.cwd === 'string' && p.cwd ? p.cwd : null,
    pinned_at: Number.isNaN(Date.parse(p.pinned_at)) ? new Date().toISOString() : p.pinned_at,
  };
}

function load() {
  const p = storePath();
  if (!fs.existsSync(p)) return { version: STORE_VERSION, pins: [] };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read ${p}: ${err.message}`);
  }
  if (!data || !Array.isArray(data.pins || [])) throw new Error(`${p} is not a pin list`);
  if (data.version > STORE_VERSION) throw new Error(`${p} was written by a newer claude-pin. Run: cpin update`);
  data.pins = (data.pins || []).map(cleanPin).filter(Boolean);
  return data;
}

function save(data) {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeFileAtomic(followLink(p), JSON.stringify(data, null, 2) + '\n');
}

// The only way to change the list: fn gets the current data and changes it in place.
function update(fn) {
  return withLock(() => {
    const data = load();
    const result = fn(data);
    save(data);
    return result;
  });
}

function remove(id) {
  return update(data => {
    const before = data.pins.length;
    data.pins = data.pins.filter(p => p.id !== id);
    return before - data.pins.length;
  });
}

function list() {
  return load().pins;
}

module.exports = { configDir, storePath, writeFileAtomic, followLink, randomSuffix, withLock, cleanPin, load, update, remove, list };
