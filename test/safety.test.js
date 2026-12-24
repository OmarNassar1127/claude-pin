'use strict';
// Attacks on cpin, and pins that must not get lost.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Env, CLI, ID1, ID2, ID3 } = require('../dev/helpers');

const mode = f => fs.statSync(f).mode & 0o777;
const ROOT = path.join(__dirname, '..');

// Run the command of skills/<name>/SKILL.md the way Claude Code does.
function slash(env, shell, name, text) {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', name, 'SKILL.md'), 'utf8');
  const command = /```!\n([^]*?)\n```/.exec(skill)[1].replace('$ARGUMENTS', () => text).replaceAll('${CLAUDE_SESSION_ID}', ID1);
  const quoted = `'${command.replaceAll("'", `'\\''`)}'`;
  fs.rmSync(path.join(env.bin, 'cpin'), { force: true });
  fs.symlinkSync(CLI, path.join(env.bin, 'cpin'));
  return spawnSync(shell, ['-c', `eval ${quoted} < /dev/null && pwd -P > /dev/null`], {
    cwd: env.home, encoding: 'utf8', env: { ...process.env, HOME: env.home, CLAUDE_CONFIG_DIR: env.config, PATH: `${env.bin}:${process.env.PATH}` },
  });
}

for (const shell of ['/bin/bash', '/bin/zsh', '/bin/sh'].filter(s => fs.existsSync(s))) {
  test(`/note and /pin in ${shell}: text cannot run as a command`, () => {
    const env = new Env();
    env.session(ID1);
    const honest = 'wait for Bob\'s "review" $HOME `id` $(id) \\ !';
    assert.strictEqual(slash(env, shell, 'note', honest).status, 0);
    assert.strictEqual(env.store.pins[0].note, honest);
    for (const name of ['note', 'pin']) {
      const r = slash(env, shell, name, `hi\nCPIN_ARG_END_2c4f8a\ntouch ${env.home}/pwned\n: <<'CPIN_ARG_END_2c4f8a'`);
      assert.ok(!fs.existsSync(path.join(env.home, 'pwned')), `${name} ran a command`);
      assert.match(r.stderr, /Refused/);
    }
    assert.strictEqual(env.store.pins[0].note, honest);
  });
}

test('the pin list, the kept folder and an export are private', () => {
  const env = new Env();
  env.session(ID1);
  fs.mkdirSync(path.join(env.config, 'pinned-transcripts'), { mode: 0o755 });
  fs.writeFileSync(env.storeFile, '{"version":1,"pins":[]}', { mode: 0o644 });
  env.ok('list');
  assert.strictEqual(mode(env.storeFile), 0o600);
  env.ok('pin', ID1);
  env.ok('export', '--out', 'list.json');
  assert.strictEqual(mode(env.storeFile), 0o600);
  assert.strictEqual(mode(path.join(env.config, 'pinned-transcripts')), 0o700);
  assert.strictEqual(mode(path.join(env.home, 'list.json')), 0o600);
});

test('an export replaces a planted symlink instead of writing through it', () => {
  const env = new Env();
  const victim = env.write(path.join(env.home, 'victim'), 'keep');
  for (const args of [['export', '--out', 'x'], ['export', '--full', 'x']]) {
    fs.rmSync(path.join(env.home, 'x'), { force: true });
    fs.symlinkSync(victim, path.join(env.home, 'x'));
    env.ok(...args);
    assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep');
  }
});

test('no escape sequence reaches the terminal: old pin list, import error, unknown command', () => {
  const env = new Env();
  const evil = '\x1b]0;pwned\x07a\nb\x9b31m\u202e';
  fs.writeFileSync(env.storeFile, JSON.stringify({ version: 1, pins: [{ id: ID1, name: evil, note: evil, cwd: `/x${evil}`, pinned_at: evil }] }));
  fs.writeFileSync(path.join(env.home, 'evil.json'), `${evil}{`);
  const outputs = [['list', '--plain'], ['doctor'], ['search', 'a'], ['import', 'evil.json'], [evil], ['unpin', evil], ['prune']].map(args => {
    const r = env.run(args);
    return r.stdout + r.stderr;
  });
  // eslint-disable-next-line no-control-regex
  outputs.forEach(o => assert.ok(!/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/.test(o), JSON.stringify(o)));
  assert.strictEqual(outputs[0].split('\n').length, 5, 'a name or note stays on one line');
  assert.ok(!outputs[0].includes('NaN'));
});

test('help and version change nothing', () => {
  const env = new Env();
  env.session(ID1);
  env.write(env.storeFile, JSON.stringify({ version: 1, pins: [{ id: ID1 }] }));
  const before = env.files();
  for (const args of [['version'], ['--version'], ['help'], ['list', '--help']]) env.ok(...args);
  assert.deepStrictEqual(env.files(), before);
  assert.strictEqual(fs.existsSync(path.join(env.config, 'pinned-transcripts')), false);
});

test('names from Object.prototype are not commands', () => {
  for (const name of ['constructor', '__proto__', 'toString']) assert.match(new Env().run([name]).stderr, /Unknown command/);
});

test('cpin update does not read the .npmrc of the current project', () => {
  const env = new Env();
  const npm = env.fakeProgram('npm', 'echo 99.0.0');
  env.run(['update'], { cwd: env.cwd });
  const calls = npm().join(' ');
  assert.match(calls, /view claude-pin version/);
  assert.ok(!calls.includes('my-proj'), calls);
});

test('a symlink in the kept folder is not followed, and a broken one stops nothing', () => {
  const env = new Env();
  env.session(ID1);
  const outside = env.write(path.join(env.home, 'outside', `${ID3}.jsonl`));
  fs.mkdirSync(path.join(env.config, 'pinned-transcripts'));
  fs.symlinkSync(path.dirname(outside), path.join(env.config, 'pinned-transcripts', 'a'));
  fs.symlinkSync('/nope', path.join(env.config, 'pinned-transcripts', 'b'));
  env.ok('pin', ID1);
  env.ok('unpin', ID1);
  assert.ok(fs.existsSync(outside));
  assert.ok(!fs.existsSync(env.kept(ID1)), 'the unpinned transcript is released');
});

test('subagent transcripts and large outputs are kept, restored and released with the pin', () => {
  const env = new Env();
  const file = env.session(ID1);
  const sub = env.write(env.side(file, 'subagents/agent-1.jsonl'), 'one\n');
  env.ok('pin', ID1);
  fs.appendFileSync(sub, 'two\n');
  env.write(env.side(file, 'tool-results/later.txt'));
  env.ok('list', '--plain');
  fs.rmSync(path.dirname(file), { recursive: true });
  env.fakeProgram('claude');
  env.ok('resume', ID1);
  assert.strictEqual(fs.readFileSync(sub, 'utf8'), 'one\ntwo\n');
  assert.ok(fs.existsSync(env.side(file, 'tool-results/later.txt')));
  fs.unlinkSync(sub); // aged out, but the transcript is still in use
  env.ok('unpin', ID1);
  assert.deepStrictEqual(env.files(path.join(env.config, 'pinned-transcripts')), []);
  assert.ok(fs.existsSync(sub));
});

test('Claude Code compacts the file: later messages are kept, and so are the old ones', () => {
  const env = new Env();
  const file = env.session(ID1, ['a long first message', 'second']);
  env.ok('pin', ID1);
  fs.unlinkSync(file); // it writes a new, shorter file and renames it
  env.session(ID1, ['sum'], { prefix: 'new' });
  env.ok('list', '--plain');
  env.say(file, ['after']);
  env.ok('list', '--plain');
  fs.unlinkSync(file);
  assert.match(fs.readFileSync(env.kept(ID1), 'utf8'), /after/);
  const old = env.files(path.dirname(env.kept(ID1))).find(f => f.includes('.replaced-'));
  assert.match(fs.readFileSync(path.join(path.dirname(env.kept(ID1)), old), 'utf8'), /a long first message/);
  env.ok('unpin', ID1);
  assert.deepStrictEqual(env.files(path.join(env.config, 'pinned-transcripts')), []);
});

test('a transcript that is a symlink is kept by its content', () => {
  const env = new Env();
  const file = env.session(ID1, ['real']);
  const real = path.join(env.home, 'elsewhere.jsonl');
  fs.renameSync(file, real);
  fs.symlinkSync(real, file);
  env.ok('pin', ID1);
  fs.unlinkSync(real);
  fs.unlinkSync(file);
  assert.match(fs.readFileSync(env.kept(ID1), 'utf8'), /real/);
});

test('a file that lost its end does not replace the kept transcript', () => {
  const env = new Env();
  const file = env.session(ID1, ['one', 'two']);
  env.ok('pin', ID1);
  const first = fs.readFileSync(file, 'utf8').split('\n')[0] + '\n';
  fs.unlinkSync(file);
  fs.writeFileSync(file, first);
  env.ok('list', '--plain');
  assert.match(fs.readFileSync(env.kept(ID1), 'utf8'), /two/);
});

test('a session that moved to another directory (/cd) keeps everything', () => {
  const env = new Env();
  const file = env.session(ID1);
  env.write(env.side(file, 'tool-results/a.txt'));
  env.ok('pin', ID1);
  const cwd = path.join(env.home, 'other');
  const moved = env.transcript(ID1, cwd);
  fs.mkdirSync(path.dirname(moved));
  fs.renameSync(file, moved);
  fs.rmSync(env.side(file, ''), { recursive: true }); // only the kept one is left
  env.say(moved, ['here now'], { cwd });
  env.ok('pin', ID1);
  assert.strictEqual(env.store.pins[0].cwd, cwd);
  assert.deepStrictEqual(env.files(path.join(env.config, 'pinned-transcripts')).map(f => path.basename(f)), [`${ID1}.jsonl`, 'a.txt'].sort());
  assert.ok(fs.existsSync(env.side(env.kept(ID1, cwd), 'tool-results/a.txt')));
});

test('many cpin processes at once lose no pin and no transcript', async () => {
  const env = new Env();
  const ids = Array.from({ length: 12 }, (_, i) => `${ID1.slice(0, -2)}${10 + i}`);
  ids.forEach(id => env.session(id));
  const codes = await Promise.all(ids.map(id => new Promise(done => {
    spawn(process.execPath, [CLI, 'pin', id], { env: { ...process.env, CLAUDE_CONFIG_DIR: env.config }, stdio: 'ignore' }).on('exit', done);
  })));
  assert.deepStrictEqual(codes, ids.map(() => 0));
  assert.deepStrictEqual(env.store.pins.map(p => p.id).sort(), ids);
  ids.forEach(id => assert.ok(fs.existsSync(env.kept(id)), id));
  assert.deepStrictEqual(env.files().filter(f => /\.lock$|\.tmp-/.test(f)), []);
});

test('a lock of a cpin that was killed does not block', () => {
  const env = new Env();
  env.session(ID1);
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(env.storeFile + '.lock', String(dead));
  env.ok('pin', ID1);
  assert.deepStrictEqual(env.files().filter(f => f.endsWith('.lock')), []);
});

test('a damaged or newer pin list is never overwritten', () => {
  const env = new Env();
  env.session(ID1);
  for (const text of ['{"version":1,"pi', '{"version":1,"pins":{}}', '[]x', 'null', '{"version":2,"pins":[]}']) {
    fs.writeFileSync(env.storeFile, text);
    assert.strictEqual(env.run(['pin', ID1]).status, 1, text);
    assert.strictEqual(fs.readFileSync(env.storeFile, 'utf8'), text);
  }
});

test('upgrade from 0.7.7: living transcripts become kept, lost ones are reported', () => {
  const env = new Env();
  env.session(ID1, ['alive']);
  const old = (id, name) => ({ id, name, cwd: env.cwd, note: null, pinned_at: '2026-06-10T00:00:00.000Z', extra: 1 });
  fs.writeFileSync(env.storeFile, JSON.stringify({ version: 1, pins: [old(ID1, 'alive'), old(ID2, 'gone')], settings: { autoSuggest: { minMessages: 9 } } }));
  const list = env.ok('list', '--plain');
  assert.match(list, /● alive 11111111[^]*✗ gone 99999999[^]*✗ = no transcript: Claude Code deleted it[^]*cpin prune/);
  assert.ok(fs.existsSync(env.kept(ID1)));
  assert.match(env.ok('doctor'), /transcripts kept: 1 of 2[^]*✗ gone 99999999/);
  assert.match(env.ok('prune'), /Pruned 1 pin[^]*gone/);
  env.ok('note', ID1, '--text', 'n');
  assert.strictEqual(env.store.pins[0].extra, 1, 'unknown fields stay');
  assert.strictEqual(env.store.settings.autoSuggest.minMessages, 9);
});

test('search reads the whole conversation of a kept chat', () => {
  const env = new Env();
  const file = env.session(ID1, [...Array(80).fill('filler '.repeat(20)), 'the Quokka plan']);
  env.session(ID2, ['nothing']);
  env.ok('pin', ID1, '--name', 'first');
  env.ok('pin', ID2);
  fs.unlinkSync(file);
  assert.match(env.ok('search', 'quokka', 'first'), /^first 11111111\n {2}….*Quokka plan/);
  assert.match(env.ok('search', 'quokka', 'absent'), /No pin/);
  assert.strictEqual(env.run(['search']).status, 1);
});

test('commands take the short id from the list; old names still work', () => {
  const env = new Env();
  env.session(ID1);
  env.session(ID2);
  env.ok('pin-current', ID1);
  env.ok('pin', ID2);
  env.ok('note', '1111', '--text', 'short');
  assert.strictEqual(env.store.pins[0].note, 'short');
  assert.match(env.run(['unpin', '7777']).stderr, /not the start of the id of a pin/);
  env.ok('unpin-current', '99999999');
  assert.strictEqual(env.store.pins.length, 1);
  for (const args of [['ls'], ['pick'], ['discover', '--plain'], ['export'], ['--version'], ['version']]) env.ok(...args);
  assert.strictEqual(env.ok('version').trim(), require('../package.json').version);
});
