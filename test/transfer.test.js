'use strict';
// cpin export --full and cpin import: move chats, and survive a hostile file.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Env, ID1, ID2, ID3, encode } = require('../dev/helpers');

const FILE = 'chats.cpin';
const b64 = s => Buffer.from(s).toString('base64');

// Computer a with one pinned chat, exported to b.home/chats.cpin.
function moved(texts = ['zebra']) {
  const a = new Env();
  const b = new Env();
  const file = a.session(ID1, texts);
  a.write(a.side(file, 'subagents/agent-1.jsonl'), '{"sub":1}\n');
  a.write(a.side(file, 'tool-results/out.png'), Buffer.from([0, 255, 10, 13, 128]));
  a.ok('pin', ID1, '--name', 'first', '--note', 'why');
  a.ok('export', '--full', path.join(b.home, FILE));
  return { a, b, file };
}

test('a chat moves with its side files to another project path, byte for byte', () => {
  const { a, b, file } = moved();
  assert.match(b.ok('import', FILE, '--map', `${a.home}=${b.home}`), /imported 1 chat/);
  const kept = b.kept(ID1);
  assert.deepStrictEqual(fs.readFileSync(kept), fs.readFileSync(file));
  for (const f of ['subagents/agent-1.jsonl', 'tool-results/out.png']) {
    assert.deepStrictEqual(fs.readFileSync(b.side(kept, f)), fs.readFileSync(a.side(file, f)));
  }
  const [pin] = b.store.pins;
  assert.deepStrictEqual([pin.name, pin.note, pin.cwd], ['first', 'why', b.cwd]);
  assert.ok(!fs.existsSync(path.join(b.config, 'projects')), 'an import does not write in projects/');
});

test('the first resume of an imported chat asks for permissions, the next one does not change them', () => {
  const { a, b } = moved();
  b.ok('import', FILE, '--map', `${a.home}=${b.home}`);
  const calls = b.fakeProgram('claude');
  b.ok('resume', ID1);
  assert.deepStrictEqual(calls(), [b.cwd, '--resume', ID1, '--permission-mode', 'default']);
  assert.ok(fs.existsSync(b.side(b.transcript(ID1), 'subagents/agent-1.jsonl')), 'restored where Claude Code looks');
  b.ok('resume', ID1.slice(0, 8));
  assert.deepStrictEqual(calls().slice(5), [b.cwd, '--resume', ID1]);
});

test('without --map and without a terminal, an unknown directory stops the import', () => {
  const { a, b } = moved();
  fs.rmSync(a.home, { recursive: true });
  const r = b.run(['import', FILE]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, new RegExp(`do not exist on this computer:\\n {2}${a.cwd}\\n`));
  assert.deepStrictEqual(b.files(), []);
  b.ok('import', FILE, '--map', `${a.cwd}=${a.cwd}`); // keep the old path
  assert.strictEqual(b.store.pins[0].cwd, a.cwd);
});

test('--map changes whole path parts only, and needs full paths', () => {
  const { a, b } = moved();
  fs.rmSync(a.home, { recursive: true });
  assert.strictEqual(b.run(['import', FILE, '--map', `${a.home}/my=${b.home}/x`]).status, 1); // not my-proj
  for (const bad of ['x', 'a=b', `${a.home}=rel`, `=${b.home}`]) {
    assert.match(b.run(['import', FILE, '--map', bad]).stderr, /needs two full paths/);
  }
  assert.deepStrictEqual(b.files(), []);
});

test('back and forth: newer messages are taken, an older or equal file changes nothing', () => {
  const { a, b, file } = moved();
  b.ok('import', FILE, '--map', `${a.home}=${b.home}`);
  b.fakeProgram('claude');
  b.ok('resume', ID1);
  b.say(b.transcript(ID1), ['quokka']);
  b.ok('export', '--full', path.join(a.home, 'back.cpin'));
  assert.match(a.ok('import', 'back.cpin'), /newer messages/);
  assert.match(fs.readFileSync(file, 'utf8'), /quokka/);
  assert.match(fs.readFileSync(a.kept(ID1), 'utf8'), /quokka/);
  assert.strictEqual(a.store.pins[0].cwd, a.cwd);
  const before = fs.readFileSync(file, 'utf8');
  fs.copyFileSync(path.join(b.home, FILE), path.join(a.home, FILE));
  assert.match(a.ok('import', FILE), /imported 0 chats[^]*already here/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
});

test('an import never overwrites a chat that has its own messages', () => {
  const { b } = moved(); // the file has only "zebra"
  const mine = b.session(ID1, ['zebra', 'only here']);
  b.ok('import', FILE);
  assert.match(fs.readFileSync(mine, 'utf8'), /only here/);
  const other = b.session(ID1, ['something else'], { prefix: 'other' });
  const before = fs.readFileSync(other, 'utf8');
  assert.match(b.ok('import', FILE), /continued on both computers/);
  assert.strictEqual(fs.readFileSync(mine, 'utf8'), before);
  assert.deepStrictEqual(b.files(path.join(b.config, 'projects')), [`${encode(b.cwd)}/${ID1}.jsonl`], 'one file per id');
});

test('export: only chosen ids, no half last line, no symlinks, private file, warning', () => {
  const env = new Env();
  const file = env.session(ID1, ['one']);
  env.session(ID2, ['two']);
  env.write(env.side(file, 'tool-results/ok.txt'));
  fs.symlinkSync('/etc/hosts', env.side(file, 'tool-results/link.txt'));
  env.ok('pin', ID1);
  env.ok('pin', ID2);
  env.ok('pin', ID3); // no transcript
  fs.appendFileSync(file, '{"type":"user","uuid":"half'); // Claude Code is writing
  fs.writeFileSync(path.join(env.home, FILE), 'old', { mode: 0o644 });
  const out = env.ok('export', '--full', FILE, ID1.slice(0, 6), ID3);
  assert.match(out, /exported 1 chat .*[^]*skipped[^]*password or key/);
  const lines = fs.readFileSync(path.join(env.home, FILE), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(lines.filter(l => l.type === 'file').map(l => l.path), ['transcript.jsonl', 'tool-results/ok.txt']);
  assert.ok(!Buffer.from(lines[3].base64, 'base64').includes('half'));
  assert.strictEqual(fs.statSync(path.join(env.home, FILE)).mode & 0o777, 0o600);
  assert.strictEqual(env.run(['export', '--full']).status, 1);
});

// --- hostile files ---

const HEAD = { type: 'claude-pin-export', version: 1 };
const chat = (pin = {}) => ({ type: 'chat', pin: { id: ID1, name: 'n', cwd: '/', ...pin } });
const part = (name, text = '{}\n') => [{ type: 'file', path: name, size: Buffer.byteLength(text) }, { type: 'data', base64: b64(text) }];
const END = { type: 'end' };
const GOOD = [HEAD, chat(), ...part('transcript.jsonl'), END];

function importLines(lines) {
  const env = new Env();
  fs.writeFileSync(path.join(env.home, FILE), lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return { env, r: env.run(['import', FILE]) };
}

test('the file that the hostile cases start from is accepted', () => {
  const { env, r } = importLines(GOOD);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(env.store.pins.length, 1);
});

test('a hostile or damaged file is refused, and nothing is written', () => {
  const file = (p, text) => [HEAD, chat(), ...part('transcript.jsonl'), ...part(p, text), END];
  const cases = {
    'parent path': file('subagents/../../../../evil'),
    'only dots': file('subagents/..'),
    'absolute path': file('/tmp/evil'),
    'other directory': file('mcp-tasks/x'),
    'hidden file': file('tool-results/.x'),
    'NUL in path': file('tool-results/a\0b'),
    'backslash': file('tool-results\\x'),
    'too deep': file('subagents' + '/a'.repeat(50)),
    'path is no text': [HEAD, chat(), ...part('transcript.jsonl'), { type: 'file', path: ['subagents/a'], size: 0 }, END],
    'same path twice': [HEAD, chat(), ...part('transcript.jsonl'), ...part('subagents/a'), ...part('subagents/a'), END],
    'path in id': [HEAD, chat({ id: '../../../evil' }), ...part('transcript.jsonl'), END],
    'id with newline': [HEAD, chat({ id: ID1 + '\n' }), ...part('transcript.jsonl'), END],
    'id is no text': [HEAD, chat({ id: { toString: ID1 } }), ...part('transcript.jsonl'), END],
    'no pin': [HEAD, { type: 'chat' }, ...part('transcript.jsonl'), END],
    'same id twice': [HEAD, chat(), ...part('transcript.jsonl'), chat({ id: ID1.toUpperCase() }), ...part('transcript.jsonl'), END],
    'no transcript': [HEAD, chat(), END],
    'transcript later': [HEAD, chat(), ...part('subagents/a'), ...part('transcript.jsonl'), END],
    'file before chat': [HEAD, ...part('transcript.jsonl'), END],
    'more data than size': [HEAD, chat(), { type: 'file', path: 'transcript.jsonl', size: 1 }, { type: 'data', base64: b64('xx') }, END],
    'less data than size': [HEAD, chat(), { type: 'file', path: 'transcript.jsonl', size: 9 }, { type: 'data', base64: b64('xx') }, END],
    'data after an empty file': [HEAD, chat(), { type: 'file', path: 'transcript.jsonl', size: 0 }, { type: 'data', base64: '' }, END],
    'negative size': [HEAD, chat(), { type: 'file', path: 'transcript.jsonl', size: -1 }, END],
    'size is text': [HEAD, chat(), { type: 'file', path: 'transcript.jsonl', size: '2' }, { type: 'data', base64: b64('xx') }, END],
    'cut off': GOOD.slice(0, -1),
    'more after the end': [...GOOD, chat({ id: ID2 }), ...part('transcript.jsonl'), END],
    'not JSON': [HEAD, 'x\x1b]0;evil\x07', END],
    'null': [HEAD, null, END],
    'one endless line': [HEAD, 'x'.repeat(3e6)],
    'newer format': [{ ...HEAD, version: 2 }, END],
  };
  for (const [name, lines] of Object.entries(cases)) {
    const { env, r } = importLines(lines);
    assert.strictEqual(r.status, 1, `${name}: exit ${r.status} ${r.stdout}`);
    assert.match(r.stderr, /damaged or not made by cpin|newer claude-pin/, name);
    assert.ok(!r.stderr.includes('\x1b'), name);
    assert.deepStrictEqual(env.files(env.home).filter(f => !f.startsWith('bin/')), [FILE], name);
  }
});

test('a hostile pin gets only known, clean fields, and its cwd cannot leave the kept folder', () => {
  const pin = JSON.parse(`{"id":"${ID1}","name":"\\u001b[31mred\\n● fake\\u202e","note":7,"cwd":"/x/../../../etc/../tmp","pinned_at":"\\u001b","__proto__":{"admin":1},"settings":1}`);
  const { env, r } = importLines([HEAD, { type: 'chat', pin }, ...part('transcript.jsonl'), END]);
  assert.strictEqual(r.status, 0, r.stderr);
  const [stored] = env.store.pins;
  assert.deepStrictEqual(Object.keys(stored).sort(), ['cwd', 'id', 'imported', 'name', 'note', 'pinned_at']);
  assert.deepStrictEqual([stored.name, stored.note, stored.cwd], ['[31mred ● fake', null, fs.realpathSync('/tmp')]);
  assert.ok(Date.parse(stored.pinned_at));
  assert.strictEqual({}.admin, undefined);
  assert.strictEqual(env.files().length, 2);
  const bad = importLines([HEAD, chat({ cwd: '/a\x1b[2J' }), ...part('transcript.jsonl'), END]);
  assert.strictEqual(bad.env.store.pins[0].cwd, null);
});
