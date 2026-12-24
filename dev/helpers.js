'use strict';
// Shared by the test files. Every test gets its own config directory, so the real
// ~/.claude is never touched.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CLI = path.join(__dirname, '..', 'bin', 'cpin');
const ID1 = '11111111-2222-3333-4444-555555555555';
const ID2 = '99999999-8888-7777-6666-555555555555';
const ID3 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const encode = p => p.replace(/[^a-zA-Z0-9]/g, '-');

const homes = [];
process.on('exit', () => homes.forEach(h => fs.rmSync(h, { recursive: true, force: true })));

class Env {
  constructor() {
    this.home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cpin-test-')));
    homes.push(this.home);
    this.config = path.join(this.home, '.claude');
    this.cwd = path.join(this.home, 'my-proj');
    this.bin = path.join(this.home, 'bin');
    for (const d of [this.config, this.cwd, this.bin]) fs.mkdirSync(d);
  }
  transcript(id, cwd = this.cwd) { return path.join(this.config, 'projects', encode(cwd), `${id}.jsonl`); }
  kept(id, cwd = this.cwd) { return path.join(this.config, 'pinned-transcripts', encode(cwd), `${id}.jsonl`); }
  side(transcript, file) { return path.join(transcript.slice(0, -6), file); }
  // A transcript with one message per text; the uuids are `<prefix><number>`.
  session(id, texts = ['hello'], { cwd = this.cwd, prefix = 'm' } = {}) {
    const file = this.transcript(id, cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    this.say(file, texts, { cwd, prefix });
    return file;
  }
  say(file, texts, { cwd = this.cwd, prefix = 'm' } = {}) {
    const n = fs.readFileSync(file, 'utf8').split('\n').length - 1;
    texts.forEach((t, i) => fs.appendFileSync(file, JSON.stringify({ type: 'user', uuid: `${prefix}${n + i}`, cwd, message: { role: 'user', content: t } }) + '\n'));
  }
  write(file, text = 'x') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  }
  // A program on the PATH of cpin that stores its arguments and directory.
  fakeProgram(name, script = '') {
    const log = path.join(this.home, `${name}.log`);
    fs.writeFileSync(path.join(this.bin, name), `#!/bin/sh\n{ pwd -P; printf '%s\\n' "$@"; } >> '${log}'\n${script}\n`, { mode: 0o755 });
    return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  }
  run(args, opts = {}) {
    return spawnSync(process.execPath, [CLI, ...args], {
      cwd: this.home, encoding: 'utf8', ...opts,
      env: { ...process.env, HOME: this.home, CLAUDE_CONFIG_DIR: this.config, NO_COLOR: '1', PATH: `${this.bin}:${process.env.PATH}`, ...opts.env },
    });
  }
  ok(...args) {
    const r = this.run(args);
    if (r.status !== 0) throw new Error(`cpin ${args.join(' ')} gave ${r.status}: ${r.stdout}${r.stderr}`);
    return r.stdout;
  }
  get storeFile() { return path.join(this.config, 'pinned-sessions.json'); }
  get store() { return JSON.parse(fs.readFileSync(this.storeFile, 'utf8')); }
  // All files below a directory, as relative paths.
  files(dir = this.config) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? this.files(path.join(dir, e.name)).map(f => path.join(e.name, f)) : [e.name]).sort();
  }
}

module.exports = { Env, CLI, ID1, ID2, ID3, encode };
