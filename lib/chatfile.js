const fs = require('fs');
const path = require('path');
const store = require('./store');
const session = require('./session');
const keep = require('./keep');
const { sanitize, stripControl } = require('./text');

// The file that carries pinned chats to another computer. One JSON object per line:
//   {"type":"claude-pin-export","version":1}
//   {"type":"chat","pin":{…}}                     then the files of this chat:
//   {"type":"file","path":"transcript.jsonl","size":N}
//   {"type":"data","base64":"…"}                  as often as needed for N bytes
//   {"type":"end"}
// It is not compressed, so an import never writes more than the size of the file.
const FORMAT = 'claude-pin-export';
const VERSION = 1;
const CHUNK = 768 * 1024;
const MAX_LINE = 2 * CHUNK;
const TRANSCRIPT = 'transcript.jsonl';
// No empty, hidden, "." or ".." parts: the path stays inside the folder of the chat.
// eslint-disable-next-line no-control-regex
const SIDE_PATH = new RegExp(`^(${keep.SIDE_DIRS.join('|')})(/[^./\\\\\\x00-\\x1f\\x7f][^/\\\\\\x00-\\x1f\\x7f]{0,250}){1,6}$`);

// Claude Code can be writing to the file: take the bytes up to the last full line.
function completeSize(fd) {
  const buf = Buffer.alloc(64 * 1024);
  for (let end = fs.fstatSync(fd).size; end > 0;) {
    const n = fs.readSync(fd, buf, 0, Math.min(end, buf.length), Math.max(0, end - buf.length));
    const i = buf.subarray(0, n).lastIndexOf(10);
    if (i !== -1) return end - n + i + 1;
    end -= n;
  }
  return 0;
}

function writeFileLines(out, file, name) {
  const line = obj => fs.writeFileSync(out, JSON.stringify(obj) + '\n');
  const fd = fs.openSync(file, 'r');
  try {
    const size = file.endsWith('.jsonl') ? completeSize(fd) : fs.fstatSync(fd).size;
    line({ type: 'file', path: name, size });
    const buf = Buffer.alloc(CHUNK);
    for (let at = 0; at < size;) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - at), at);
      if (!n) throw new Error(`${file} changed during the export. Run it again`);
      line({ type: 'data', base64: buf.toString('base64', 0, n) });
      at += n;
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Write pins with their conversations to `file`. Returns the pins that had none.
function exportChats(pins, file) {
  const tmp = `${file}.tmp-${store.randomSuffix()}`;
  const out = fs.openSync(tmp, 'wx', 0o600);
  const line = obj => fs.writeFileSync(out, JSON.stringify(obj) + '\n');
  const skipped = [];
  try {
    line({ type: FORMAT, version: VERSION });
    for (const pin of pins) {
      const transcript = keep.findKept(pin.id) || session.findAnySessionPath(pin.id);
      if (!transcript) { skipped.push(pin); continue; }
      const { id, name, cwd, note, pinned_at } = pin;
      line({ type: 'chat', pin: { id, name, cwd, note, pinned_at } });
      writeFileLines(out, transcript, TRANSCRIPT);
      for (const f of keep.sideFiles(transcript)) {
        if (SIDE_PATH.test(f)) writeFileLines(out, path.join(keep.sideDir(transcript), f), f);
      }
    }
    line({ type: 'end' });
    fs.closeSync(out);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return skipped;
}

function* readLines(fd, bad) {
  const buf = Buffer.alloc(CHUNK);
  let rest = Buffer.alloc(0);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
    rest = Buffer.concat([rest, buf.subarray(0, n)]);
    let i;
    while ((i = rest.indexOf(10)) !== -1) {
      yield rest.toString('utf8', 0, i);
      rest = rest.subarray(i + 1);
    }
    if (rest.length > MAX_LINE) bad('a line is too long');
  }
  if (rest.length) yield rest.toString('utf8');
}

// A file with only the pin list (`cpin export` without --full) is one JSON value.
function isChatExport(file) {
  if (!fs.statSync(file).isFile()) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(200);
    const head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    return head.startsWith(`{"type":"${FORMAT}"`);
  } finally {
    fs.closeSync(fd);
  }
}

// A pin from a file: only the fields we know, and nothing unexpected in them.
function importedPin(raw) {
  const p = store.cleanPin(raw);
  if (!p) return null;
  const cwd = p.cwd && path.isAbsolute(p.cwd) && stripControl(p.cwd) === p.cwd ? path.normalize(p.cwd) : null;
  return { id: p.id.toLowerCase(), name: sanitize(p.name), cwd, note: p.note, pinned_at: p.pinned_at };
}

// Yields { pin }, { path } and { data } in file order. The file can come from anyone, so
// everything is checked here, and the callers see only valid parts.
function* readExport(file) {
  const bad = why => { throw new Error(`${file} is damaged or not made by cpin: ${why}`); };
  const fd = fs.openSync(file, 'r');
  const ids = new Set();
  let paths = null; // of the current chat
  let left = 0; // bytes to come for the current file
  let state = 'start';
  try {
    for (const text of readLines(fd, bad)) {
      let line;
      try { line = JSON.parse(text); } catch { bad('not JSON'); }
      if (!line || typeof line !== 'object') bad('unexpected line');
      if (state === 'end') bad('data after the end');
      if (left > 0 !== (line.type === 'data')) bad('wrong file size');
      if (state === 'start') {
        if (line.type !== FORMAT) bad('no header');
        if (line.version !== VERSION) throw new Error(`${file} was made by a newer claude-pin. Run: cpin update`);
        state = 'chats';
      } else if (line.type === 'data') {
        const data = Buffer.from(String(line.base64), 'base64');
        if (!data.length || data.length > left) bad('wrong file size');
        left -= data.length;
        yield { data };
      } else if (line.type === 'file') {
        const first = paths && !paths.size;
        if (!paths || typeof line.path !== 'string' || paths.has(line.path)) bad('unexpected file');
        if (first ? line.path !== TRANSCRIPT : !SIDE_PATH.test(line.path)) bad('unexpected file name');
        if (!Number.isSafeInteger(line.size) || line.size < 0) bad('wrong file size');
        paths.add(line.path);
        left = line.size;
        yield { path: line.path };
      } else if (line.type === 'chat' || line.type === 'end') {
        if (paths && !paths.size) bad('a chat without a transcript');
        if (line.type === 'end') { state = 'end'; continue; }
        const pin = importedPin(line.pin);
        if (!pin || ids.has(pin.id)) bad('wrong session id');
        ids.add(pin.id);
        paths = new Set();
        yield { pin };
      } else bad('unexpected line');
    }
    if (state !== 'end') bad('it stops halfway');
  } finally {
    fs.closeSync(fd);
  }
}

// Check the whole file and return its pins. Nothing is written.
function listChats(file) {
  const pins = [];
  for (const part of readExport(file)) if (part.pin) pins.push(part.pin);
  return pins;
}

// Put one unpacked chat in its place. A chat that is already on this computer is only
// replaced if the file has all its messages and more.
function placeChat(pin, transcript) {
  return store.update(data => {
    const known = data.pins.find(p => p.id === pin.id);
    const here = session.findAnySessionPath(pin.id) || keep.findKept(pin.id);
    const change = here ? keep.compare(transcript, here) : 'new';
    if (change === 'new' || change === 'newer') {
      const project = path.basename(session.projectDirFor(pin.cwd || 'unknown')).slice(0, 200);
      const target = here || path.join(session.keptDir(), project, `${pin.id}.jsonl`);
      keep.linkSide(transcript, target);
      keep.linkOrCopy(transcript, target);
      (known || pin).imported = true;
    }
    const cwd = here && session.findAnySessionFile(pin.id, pin.cwd)?.cwd;
    if (!known) data.pins.push({ ...pin, cwd: cwd || pin.cwd });
    return change;
  });
}

// Import all chats of a checked file. newCwd(cwd) gives the directory on this computer.
// Returns the pins per result: { new, newer, same, older, different }.
function importChats(file, newCwd) {
  const done = { new: [], newer: [], same: [], older: [], different: [] };
  fs.mkdirSync(session.keptDir(), { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(session.keptDir(), '.import-'));
  const transcript = path.join(stage, TRANSCRIPT);
  let pin = null;
  let out = null;
  const closeFile = () => { if (out !== null) fs.closeSync(out); out = null; };
  const finishChat = () => {
    closeFile();
    if (!pin) return;
    done[placeChat(pin, transcript)].push(pin);
    fs.rmSync(transcript);
    fs.rmSync(keep.sideDir(transcript), { recursive: true, force: true });
  };
  try {
    for (const part of readExport(file)) {
      if (part.pin) {
        finishChat();
        pin = { ...part.pin, cwd: newCwd(part.pin.cwd) };
      } else if (part.path) {
        closeFile();
        const target = part.path === TRANSCRIPT ? transcript : path.join(keep.sideDir(transcript), part.path);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        out = fs.openSync(target, 'wx', 0o600);
      } else {
        fs.writeFileSync(out, part.data);
      }
    }
    finishChat();
  } catch (err) {
    err.done = done;
    throw err;
  } finally {
    closeFile();
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return done;
}

module.exports = { exportChats, isChatExport, importedPin, listChats, importChats };
