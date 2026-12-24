'use strict';
// Zero-dep tests using the built-in node:test runner. Run with `npm test` (node --test).
// These lock in the 0.4.0/0.5.0 fixes: real-cwd extraction, re-pin merge (no note/name
// loss), /note auto-pin, and export/import round-trips.

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CLI = path.join(__dirname, '..', 'bin', 'cpin');
const session = require('../lib/session');

const ID1 = '11111111-2222-3333-4444-555555555555';
const ID2 = '99999999-8888-7777-6666-555555555555';
const ID3 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// Fresh, isolated config dir per call so tests never touch the real store.
function makeEnv() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cpin-test-'));
  // Real cwd contains a hyphen — the exact case the lossy dir-name decode got wrong.
  const realCwd = path.join(tmp, 'my-proj');
  fs.mkdirSync(realCwd, { recursive: true });
  const projDir = path.join(tmp, 'projects', realCwd.replace(/\//g, '-'));
  fs.mkdirSync(projDir, { recursive: true });
  return { tmp, realCwd, projDir };
}

function writeSession(projDir, id, cwd, { title = 'Test Title', user = 'searchable phrase here' } = {}) {
  const lines = [
    JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: user } }),
    JSON.stringify({ type: 'ai-title', aiTitle: title }),
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'an assistant reply' }] } }),
  ];
  fs.writeFileSync(path.join(projDir, `${id}.jsonl`), lines.join('\n') + '\n');
}

function cpin(tmp, args) {
  return execFileSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: tmp, NO_COLOR: '1' },
    encoding: 'utf8',
  });
}

function readStore(tmp) {
  return JSON.parse(fs.readFileSync(path.join(tmp, 'pinned-sessions.json'), 'utf8'));
}

test('readSessionInfo reads the real cwd from the transcript, not the lossy dir name', () => {
  const { projDir, realCwd } = makeEnv();
  const file = path.join(projDir, `${ID1}.jsonl`);
  writeSession(projDir, ID1, realCwd);
  const info = session.readSessionInfo(file);
  assert.strictEqual(info.cwd, realCwd);
  // Decoding the dir name would mangle the hyphen — prove we did NOT rely on it.
  const decodedDirName = path.basename(projDir).replace(/-/g, '/');
  assert.notStrictEqual(decodedDirName, realCwd);
  assert.strictEqual(info.aiTitle, 'Test Title');
  assert.match(info.searchText, /searchable phrase/);
});

test('re-pinning does not wipe an existing note or name', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1, '--name', 'keep-me']);
  cpin(tmp, ['note', ID1, '--text', 'important note']);
  const out = cpin(tmp, ['pin', ID1]); // bare re-pin, no args
  assert.match(out, /already pinned/);
  const pin = readStore(tmp).pins.find(p => p.id === ID1);
  assert.strictEqual(pin.note, 'important note');
  assert.strictEqual(pin.name, 'keep-me');
  assert.strictEqual(pin.cwd, realCwd);
});

test('/note on an unpinned session auto-pins it', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  writeSession(projDir, ID2, realCwd);
  const out = cpin(tmp, ['note', ID2, '--text', 'auto pinned note']);
  assert.match(out, /pinned & noted/);
  const store = readStore(tmp);
  assert.strictEqual(store.pins.length, 1);
  assert.strictEqual(store.pins[0].id, ID2);
  assert.strictEqual(store.pins[0].note, 'auto pinned note');
});

test('export then import round-trips the pin store', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1, '--name', 'first']);

  const exported = cpin(tmp, ['export']);
  const parsed = JSON.parse(exported);
  assert.strictEqual(parsed.pins.length, 1);

  // Import a backup containing one new pin + the existing one (dup should be skipped).
  const backup = path.join(tmp, 'backup.json');
  fs.writeFileSync(backup, JSON.stringify({
    version: 1,
    pins: [
      { id: ID1, name: 'dup', cwd: realCwd, note: null, pinned_at: '2026-01-01T00:00:00.000Z' },
      { id: ID3, name: 'imported', cwd: realCwd, note: 'from backup', pinned_at: '2026-01-02T00:00:00.000Z' },
    ],
  }));
  const out = cpin(tmp, ['import', backup]);
  assert.match(out, /imported 1 pin/);
  const ids = readStore(tmp).pins.map(p => p.id).sort();
  assert.deepStrictEqual(ids, [ID1, ID3].sort());
});

test('import rejects entries with a non-UUID id', () => {
  const { tmp } = makeEnv();
  const backup = path.join(tmp, 'bad.json');
  fs.writeFileSync(backup, JSON.stringify({ pins: [{ id: 'not-a-uuid', name: 'x' }] }));
  const out = cpin(tmp, ['import', backup]);
  assert.match(out, /bad id/);
  // Store should remain empty (file may not even exist if nothing was added).
  const storeFile = path.join(tmp, 'pinned-sessions.json');
  const pins = fs.existsSync(storeFile) ? readStore(tmp).pins : [];
  assert.strictEqual(pins.length, 0);
});

test('stripControl removes ANSI escape sequences and control chars', () => {
  // A title carrying a real ANSI color sequence + ESC byte must come out inert.
  const malicious = '\x1b[31mDANGER\x1b[0m\x07\x00 clean';
  const safe = session.stripControl(malicious);
  assert.ok(!safe.includes('\x1b'), 'ESC byte must be gone');
  assert.ok(!safe.includes('\x07'), 'BEL must be gone');
  assert.ok(!safe.includes('\x00'), 'NUL must be gone');
  // Printable remnants of the sequence are harmless and may remain.
  assert.match(safe, /DANGER/);
  assert.match(safe, /clean/);
});

test('a multi-line note is flattened to one line (no list-row spoofing)', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1]);
  cpin(tmp, ['note', ID1, '--text', 'real note\n● fake pin row 99999999\n  ~/spoofed · pinned 1s ago']);
  const pin = readStore(tmp).pins.find(p => p.id === ID1);
  assert.ok(!pin.note.includes('\n'), 'note must not contain newlines');
  assert.match(pin.note, /real note ● fake pin row/);
});

test('user-supplied names are stripped of C1 control chars (e.g. single-byte CSI)', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1, '--name', 'safe\x9b31mname\x85end']);
  const pin = readStore(tmp).pins.find(p => p.id === ID1);
  assert.ok(!/[\x80-\x9f]/.test(pin.name), 'name must not carry C1 control chars');
  assert.match(pin.name, /safe/);
  assert.match(pin.name, /end/);
});

test('readSessionInfo strips escape sequences from titles and search text', () => {
  const { projDir, realCwd } = makeEnv();
  const file = path.join(projDir, `${ID1}.jsonl`);
  // ai-title and user content both carry an ESC sequence.
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'user', cwd: realCwd, message: { role: 'user', content: '\x1b]0;pwned\x07hello' } }),
    JSON.stringify({ type: 'ai-title', aiTitle: '\x1b[31mRed Title\x1b[0m' }),
  ].join('\n') + '\n');
  const info = session.readSessionInfo(file);
  assert.ok(!info.aiTitle.includes('\x1b'), 'title must not carry ESC');
  assert.ok(!info.searchText.includes('\x1b'), 'searchText must not carry ESC');
  assert.ok(!info.searchText.includes('\x07'), 'searchText must not carry BEL');
  assert.match(info.aiTitle, /Red Title/);
});

// --- 0.8.0 ---

const { spawnSync } = require('node:child_process');
const settings = require('../lib/settings');

// Like cpin(), but returns { status, stdout, stderr } and takes extra options.
function cpinRaw(tmp, args, { env = {}, ...opts } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: tmp, NO_COLOR: '1', ...env },
    encoding: 'utf8',
    ...opts,
  });
}
const keptFile = (tmp, projDir, id) => path.join(tmp, 'pinned-transcripts', path.basename(projDir), `${id}.jsonl`);

test('a pinned transcript survives deletion of the original, with later messages', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  const original = path.join(projDir, `${ID1}.jsonl`);
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1, '--name', 'keeper']);
  fs.appendFileSync(original, '{"type":"user","message":{"content":"written after the pin"}}\n');
  fs.unlinkSync(original); // what Claude Code's clean-up does

  assert.match(fs.readFileSync(keptFile(tmp, projDir, ID1), 'utf8'), /written after the pin/);
  assert.match(cpin(tmp, ['list', '--plain']), /^● Test Title/);
  assert.match(cpin(tmp, ['prune']), /Nothing to prune/);
});

test('a transcript that Claude Code replaced by a new file is kept again', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  const original = path.join(projDir, `${ID1}.jsonl`);
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1]);
  fs.writeFileSync(original + '.new', fs.readFileSync(original, 'utf8') + '{"type":"replaced"}\n');
  fs.renameSync(original + '.new', original);
  cpin(tmp, ['list', '--plain']);
  assert.match(fs.readFileSync(keptFile(tmp, projDir, ID1), 'utf8'), /replaced/);
});

test('unpin gives a deleted transcript back with a new date and drops the kept file', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  const original = path.join(projDir, `${ID1}.jsonl`);
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1]);
  const old = new Date(Date.now() - 90 * 86400 * 1000);
  fs.utimesSync(original, old, old);
  fs.unlinkSync(original);
  cpin(tmp, ['unpin', ID1]);
  assert.ok(Date.now() - fs.statSync(original).mtimeMs < 60000);
  assert.ok(!fs.existsSync(keptFile(tmp, projDir, ID1)));
});

test('restore puts the transcript back; a lost one gives null', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  const original = path.join(projDir, `${ID1}.jsonl`);
  writeSession(projDir, ID1, realCwd);
  cpin(tmp, ['pin', ID1]);
  fs.rmSync(projDir, { recursive: true });
  const script = `const k=require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'keep'))});console.log(k.restore('${ID1}'), k.restore('${ID2}'))`;
  const out = execFileSync(process.execPath, ['-e', script], { env: { ...process.env, CLAUDE_CONFIG_DIR: tmp }, encoding: 'utf8' });
  assert.strictEqual(out.trim(), `${original} null`);
  assert.ok(fs.existsSync(original));
});

test('project directories are found for paths with dots, underscores and spaces', () => {
  assert.strictEqual(session.encodeCwd('/a/my_app.v2 x'), '-a-my-app-v2-x');
  const { tmp } = makeEnv();
  const cwd = path.join(fs.realpathSync(tmp), 'my_app.v2');
  fs.mkdirSync(cwd);
  const projDir = path.join(tmp, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(projDir, { recursive: true });
  writeSession(projDir, ID1, cwd);
  fs.writeFileSync(path.join(projDir, 'agent-1234.jsonl'), '{}\n'); // newer, but not a session
  assert.match(cpinRaw(tmp, ['pin'], { cwd }).stdout, /pinned Test Title/);
});

test('an imported pin without a cwd does not break the list', () => {
  const { tmp } = makeEnv();
  const backup = path.join(tmp, 'b.json');
  fs.writeFileSync(backup, JSON.stringify({ pins: [{ id: ID1, name: 'x' }] }));
  assert.match(cpin(tmp, ['import', '--replace', backup]), /imported 1/); // flag before the file
  assert.match(cpin(tmp, ['list', '--plain']), /unknown directory/);
});

test('install replaces its own dangling links and honours CLAUDE_CONFIG_DIR', () => {
  const { tmp } = makeEnv();
  const skills = path.join(tmp, 'skills');
  fs.mkdirSync(skills);
  fs.symlinkSync('/nope/node_modules/claude-pin/skills/pin', path.join(skills, 'pin'));
  assert.strictEqual(cpinRaw(tmp, ['install']).status, 0);
  assert.ok(fs.existsSync(path.join(skills, 'pin', 'SKILL.md')));
});

test('uninstall leaves links of other tools alone; --help changes nothing', () => {
  const { tmp } = makeEnv();
  const skills = path.join(tmp, 'skills');
  fs.mkdirSync(path.join(tmp, 'mine'), { recursive: true });
  fs.mkdirSync(skills);
  fs.symlinkSync(path.join(tmp, 'mine'), path.join(skills, 'note'));
  cpinRaw(tmp, ['install']);
  cpin(tmp, ['uninstall', '--help']);
  assert.deepStrictEqual(fs.readdirSync(skills).sort(), ['note', 'pin', 'pins', 'unpin']);
  cpin(tmp, ['uninstall']);
  assert.deepStrictEqual(fs.readdirSync(skills), ['note']);
});

test('settings.json stays a symlink and keeps its permissions', () => {
  const { tmp } = makeEnv();
  const target = path.join(tmp, 'dotfiles.json');
  fs.writeFileSync(target, '{"theme":"dark"}', { mode: 0o600 });
  fs.symlinkSync(target, path.join(tmp, 'settings.json'));
  cpin(tmp, ['doctor', '--fix']);
  assert.ok(fs.lstatSync(path.join(tmp, 'settings.json')).isSymbolicLink());
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { theme: 'dark', cleanupPeriodDays: settings.SAFE_RETENTION_DAYS });
  assert.strictEqual(fs.statSync(target).mode & 0o777, 0o600);
});

test('suggest-pin sends one systemMessage per session', () => {
  const { tmp, projDir } = makeEnv();
  const lines = [];
  for (let i = 0; i < 60; i++) lines.push(JSON.stringify({ type: 'user', timestamp: new Date(1.76e12 + i * 6e5).toISOString() }));
  fs.writeFileSync(path.join(projDir, `${ID1}.jsonl`), lines.join('\n'));
  const run = () => cpinRaw(tmp, ['suggest-pin'], { env: { TMPDIR: tmp }, input: JSON.stringify({ session_id: ID1 }) });
  assert.match(JSON.parse(run().stdout).systemMessage, /60 msgs over 9h50m/);
  assert.strictEqual(run().stdout, '');
});

test('without hard links a copy is kept and refreshed', () => {
  const { tmp, projDir, realCwd } = makeEnv();
  const original = path.join(projDir, `${ID1}.jsonl`);
  writeSession(projDir, ID1, realCwd);
  const script = `const fs=require('fs');fs.linkSync=()=>{throw new Error('EXDEV')};
    const k=require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'keep'))});
    k.sync([{id:'${ID1}'}]);fs.appendFileSync(${JSON.stringify(original)},'later');k.sync([{id:'${ID1}'}]);`;
  execFileSync(process.execPath, ['-e', script], { env: { ...process.env, CLAUDE_CONFIG_DIR: tmp } });
  assert.strictEqual(fs.statSync(original).nlink, 1);
  assert.match(fs.readFileSync(keptFile(tmp, projDir, ID1), 'utf8'), /later$/);
});
