const fs = require('fs');
const path = require('path');
const { configDir } = require('./store');
const { UUID_PATTERN, stripControl } = require('./text');

function encodeCwd(cwd) {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

function decodeCwd(encoded) {
  return encoded.replace(/-/g, '/');
}

function projectsDir() {
  return path.join(configDir(), 'projects');
}

// Transcripts that pins hold on to; see lib/keep.js.
function keptDir() {
  return path.join(configDir(), 'pinned-transcripts');
}

function projectDirFor(cwd) {
  const name = encodeCwd(cwd);
  const root = projectsDir();
  if (name.length > 200 && fs.existsSync(root)) {
    // Claude Code cuts long names at 200 characters and appends a hash.
    const cut = fs.readdirSync(root).find(d => d.startsWith(name.slice(0, 200) + '-'));
    if (cut) return path.join(root, cut);
  }
  return path.join(root, name);
}

function sessionFilePath(cwd, sessionId) {
  return path.join(projectDirFor(cwd), `${sessionId}.jsonl`);
}

// Where a pin's transcript is now: its own project, another project (sessions can
// move), or the kept copy if Claude Code deleted the original. Null if gone.
function transcriptPath(pin) {
  const direct = pin.cwd && sessionFilePath(pin.cwd, pin.id);
  if (direct && fs.existsSync(direct)) return direct;
  return findAnySessionPath(pin.id) || findAnySessionPath(pin.id, keptDir());
}

function listSessionFiles(cwd) {
  const dir = projectDirFor(cwd);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.jsonl') && UUID_PATTERN.test(f.slice(0, -6)))
    .map(f => {
      const full = path.join(dir, f);
      const stat = fs.statSync(full);
      return { id: f.replace(/\.jsonl$/, ''), mtime: stat.mtimeMs, path: full };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function mostRecentSessionId(cwd) {
  const files = listSessionFiles(cwd);
  return files.length ? files[0].id : null;
}

// Existence-only lookup: returns the transcript path or null without reading it.
// Cheap — use for boolean checks. Use findAnySessionFile when you need the cwd.
function findAnySessionPath(sessionId, root = projectsDir()) {
  if (!fs.existsSync(root)) return null;
  for (const proj of fs.readdirSync(root)) {
    const candidate = path.join(root, proj, `${sessionId}.jsonl`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function findAnySessionFile(sessionId, knownCwd = null) {
  const candidate = findAnySessionPath(sessionId);
  if (!candidate) return null;
  const proj = path.basename(path.dirname(candidate));
  return { path: candidate, cwd: realCwd(proj, readSessionInfo(candidate), knownCwd) };
}

// The encoded directory name is lossy (every "/", "." and "_" became "-"), so we cannot recover the real cwd from it.
// Read it out of the transcript itself; decode only as a fallback. A session that moved (`/cd`, or an import from
// another computer) names more than one cwd: the one that fits the project directory is the current one.
function realCwd(proj, info, knownCwd = null) {
  const fits = cwd => cwd && encodeCwd(cwd) === proj;
  if (fits(knownCwd)) return knownCwd;
  return info.cwds.find(fits) || info.cwd || decodeCwd(proj);
}

// Single-pass reader: title + working directories + searchable text from one file read.
// The picker needs only the start of the text; `cpin search` passes full = true.
function readSessionInfo(filePath, full = false) {
  const empty = { customTitle: null, aiTitle: null, cwd: null, cwds: [], searchText: '' };
  if (!filePath || !fs.existsSync(filePath)) return empty;
  let content;
  try { content = fs.readFileSync(filePath, 'utf8'); } catch { return empty; }
  let customTitle = null;
  let aiTitle = null;
  const cwds = new Set();
  const texts = [];
  for (const line of content.split('\n')) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (typeof obj.cwd === 'string') cwds.add(obj.cwd);
    if (obj.type === 'custom-title' && typeof obj.customTitle === 'string') customTitle = obj.customTitle;
    else if (obj.type === 'ai-title' && typeof obj.aiTitle === 'string') aiTitle = obj.aiTitle;
    else if ((obj.type === 'user' || obj.type === 'assistant') && obj.message && (full || texts.length < 60)) {
      const c = obj.message.content;
      if (typeof c === 'string') texts.push(c);
      else if (Array.isArray(c)) {
        for (const b of c) if (b && b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      }
    }
  }
  // Strip control chars from every display-bound field. A cwd is left raw: it's a
  // filesystem path used as a spawn cwd (realistically control-free), and altering
  // it could break resume.
  const searchText = stripControl(texts.join(' ')).slice(0, full ? undefined : 4000);
  return {
    customTitle: customTitle === null ? null : (stripControl(customTitle) || null),
    aiTitle: aiTitle === null ? null : (stripControl(aiTitle) || null),
    cwd: [...cwds][0] || null,
    cwds: [...cwds],
    searchText,
  };
}

// Every message has a uuid, also after Claude Code moves or compacts the file. Two
// versions of one conversation are compared by these.
function messageIds(filePath) {
  const ids = new Set();
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj && typeof obj.uuid === 'string') ids.add(obj.uuid);
  }
  return ids;
}

function readSessionTitle(filePath) {
  const info = readSessionInfo(filePath);
  return info.customTitle || info.aiTitle || null;
}

function liveTitle(pin) {
  return readSessionTitle(transcriptPath(pin));
}

function lastActivity(pin) {
  const filePath = transcriptPath(pin);
  if (!filePath) return null;
  return fs.statSync(filePath).mtimeMs;
}

function listAllRecentSessions({ limit = 50, daysBack = 365 } = {}) {
  const root = projectsDir();
  if (!fs.existsSync(root)) return [];
  const cutoff = Date.now() - daysBack * 86400 * 1000;
  const candidates = [];
  for (const proj of fs.readdirSync(root)) {
    const projDir = path.join(root, proj);
    let stat;
    try { stat = fs.statSync(projDir); } catch { continue; }
    if (!stat.isDirectory()) continue;
    let files;
    try { files = fs.readdirSync(projDir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const id = f.replace(/\.jsonl$/, '');
      if (!UUID_PATTERN.test(id)) continue;
      const full = path.join(projDir, f);
      let fileStat;
      try { fileStat = fs.statSync(full); } catch { continue; }
      if (fileStat.mtimeMs < cutoff) continue;
      candidates.push({ id, proj, path: full, mtimeMs: fileStat.mtimeMs });
    }
  }
  // Sort by recency and read content for the top N only — reading every transcript
  // within the window (then discarding most) was the bulk of `cpin add`'s cost.
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates.slice(0, limit).map(it => {
    const info = readSessionInfo(it.path);
    return {
      id: it.id,
      cwd: realCwd(it.proj, info),
      path: it.path,
      mtimeMs: it.mtimeMs,
      title: info.customTitle || info.aiTitle || null,
      searchText: info.searchText,
    };
  });
}

function readSessionStats(filePath) {
  const empty = { messageCount: 0, firstTime: null, lastTime: null, durationMs: 0 };
  if (!filePath || !fs.existsSync(filePath)) return empty;
  let content;
  try { content = fs.readFileSync(filePath, 'utf8'); } catch { return empty; }
  let messageCount = 0;
  let firstTime = null;
  let lastTime = null;
  for (const line of content.split('\n')) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type === 'user' || obj.type === 'assistant') messageCount++;
    if (typeof obj.timestamp === 'string') {
      const t = new Date(obj.timestamp).getTime();
      if (!isNaN(t)) {
        if (firstTime === null || t < firstTime) firstTime = t;
        if (lastTime === null || t > lastTime) lastTime = t;
      }
    }
  }
  return {
    messageCount,
    firstTime,
    lastTime,
    durationMs: (firstTime && lastTime) ? lastTime - firstTime : 0,
  };
}

function readSummary(sessionFilePath) {
  if (!fs.existsSync(sessionFilePath)) return null;
  const fd = fs.openSync(sessionFilePath, 'r');
  const buf = Buffer.alloc(8192);
  const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);
  const text = buf.slice(0, bytesRead).toString('utf8');
  const firstNewline = text.indexOf('\n');
  const firstLine = firstNewline === -1 ? text : text.slice(0, firstNewline);
  try {
    const obj = JSON.parse(firstLine);
    const msg = obj?.message?.content;
    if (typeof msg === 'string') return stripControl(msg).slice(0, 80);
    if (Array.isArray(msg)) {
      const t = msg.find(b => b?.type === 'text')?.text;
      if (t) return stripControl(t).slice(0, 80);
    }
    if (typeof obj?.summary === 'string') return stripControl(obj.summary).slice(0, 80);
  } catch { /* not a parseable JSON line */ }
  return null;
}

module.exports = {
  encodeCwd,
  decodeCwd,
  projectsDir,
  projectDirFor,
  sessionFilePath,
  transcriptPath,
  keptDir,
  listSessionFiles,
  mostRecentSessionId,
  findAnySessionPath,
  findAnySessionFile,
  readSessionInfo,
  messageIds,
  readSessionTitle,
  liveTitle,
  lastActivity,
  listAllRecentSessions,
  readSessionStats,
  readSummary,
  stripControl,
  UUID_PATTERN,
};
