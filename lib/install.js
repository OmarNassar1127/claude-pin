const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync, spawn } = require('child_process');
const store = require('./store');
const settings = require('./settings');
const { C, c, shortenCwd } = require('./ui');

const SKILL_NAMES = ['pin', 'unpin', 'pins', 'note'];

const repoRoot = () => path.resolve(__dirname, '..');

function version() {
  return JSON.parse(fs.readFileSync(path.join(repoRoot(), 'package.json'), 'utf8')).version;
}

// Not every Linux has `which`.
function onPath(name) {
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(d => path.join(d, name)).find(f => {
    try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; }
  });
}

// lstat, not exists: a link left behind by an old install points nowhere.
function linkTarget(p) {
  try { return fs.readlinkSync(p); } catch { return null; }
}
const isOurLink = target => /claude-pin[^/]*\/skills\/[a-z]+$/.test(target || '');

function cmdInstall(args) {
  const repo = repoRoot();
  const dir = path.join(store.configDir(), 'skills');
  fs.mkdirSync(dir, { recursive: true });

  let conflicts = 0;
  for (const n of SKILL_NAMES) {
    const src = path.join(repo, 'skills', n);
    const dst = path.join(dir, n);
    const target = linkTarget(dst);
    if (target === src) { console.log(`  ${c(C.gray, '·')} /${n}  ${c(C.gray, '→ already linked')}`); continue; }
    if (target || fs.existsSync(dst)) {
      if (!args.force && !isOurLink(target)) {
        console.log(`  ${c(C.red, '✗')} /${n}  ${c(C.red, '(exists, use --force to replace)')}`);
        conflicts++;
        continue;
      }
      fs.rmSync(dst, { recursive: true, force: true });
    }
    fs.symlinkSync(src, dst, 'dir');
    console.log(`  ${c(C.green, '✓')} /${n}  ${c(C.gray, '→ ' + dst.replace(os.homedir(), '~'))}`);
  }

  const cpin = onPath('cpin');
  console.log('');
  if (cpin) {
    console.log(c(C.green, '✓') + ' cpin on PATH: ' + cpin);
  } else {
    console.log(c(C.yellow, '!') + ' cpin is not on your shell PATH yet — the slash commands need it.');
    console.log(c(C.bold, `    cd ${repo} && npm link`));
  }

  // Stop hook for auto-suggest. Off by default for plain `cpin install`; opt in
  // with --with-auto-suggest, opt out of installed hook with --no-auto-suggest.
  if (args['no-auto-suggest']) {
    const r = settings.removeStopHook();
    if (r.removed) console.log(c(C.gray, '·') + ' Stop hook removed');
  } else if (args['with-auto-suggest']) {
    const r = settings.installStopHook('cpin suggest-pin');
    if (r.installed) console.log(c(C.green, '✓') + ' Stop hook installed: you get one message when a session becomes long');
    else console.log(c(C.gray, '·') + ' Stop hook already present');
    console.log(c(C.dim, '    tune with: cpin config --min-messages N --min-duration-hours H'));
  } else {
    console.log(c(C.dim, '  optional: pass --with-auto-suggest to install the Stop hook that nudges you'));
    console.log(c(C.dim, '            to pin sessions longer than 4h with 50+ messages'));
  }

  if (conflicts) process.exit(1);
  console.log(c(C.dim, '\n  Open any Claude Code session and try /pin'));
}

function cmdUninstall() {
  const dir = path.join(store.configDir(), 'skills');
  for (const n of SKILL_NAMES) {
    const dst = path.join(dir, n);
    const target = linkTarget(dst);
    if (!target && !fs.existsSync(dst)) { console.log(`  ${c(C.gray, '·')} /${n}  (not present)`); continue; }
    if (isOurLink(target) || target === path.join(repoRoot(), 'skills', n)) {
      fs.unlinkSync(dst);
      console.log(`  ${c(C.green, '✓')} /${n}  (symlink removed)`);
    } else {
      console.log(`  ${c(C.yellow, '!')} /${n}  (not installed by claude-pin, left alone)`);
    }
  }
  const r = settings.removeStopHook();
  if (r.removed) console.log(`  ${c(C.green, '✓')} Stop hook removed (${r.removed} entr${r.removed === 1 ? 'y' : 'ies'})`);
}

function semverGreater(a, b) {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return false;
}

function cmdUpdate(args) {
  const current = version();
  console.log(c(C.dim, 'checking npm...'));
  // In a project directory npm would read .npmrc of that project, which can name
  // another registry.
  const inHome = { cwd: os.homedir(), encoding: 'utf8' };
  const view = spawnSync('npm', ['view', 'claude-pin', 'version'], inHome);
  const latest = (view.stdout || '').trim();
  if (view.status !== 0 || !/^\d+\.\d+\.\d+$/.test(latest)) {
    console.error(c(C.red, 'failed to check npm: ') + (view.error ? view.error.message : view.stderr || latest).trim());
    process.exit(1);
  }
  console.log(`  current: ${c(C.bold, current)}`);
  console.log(`  latest:  ${c(C.bold, latest)}`);
  if (current === latest) {
    console.log(c(C.green, '\n✓ already on the latest version'));
    return;
  }
  if (semverGreater(current, latest)) {
    console.log(c(C.green, `\n✓ you're ahead of npm (local ${current} > registry ${latest}) — looks like a dev build`));
    return;
  }
  console.log(c(C.yellow, `\n! update available: ${current} → ${latest}`));
  if (args.check) {
    console.log(c(C.dim, '  run "cpin update" to install'));
    return;
  }
  let isDev = false;
  try {
    const npmRoot = fs.realpathSync(spawnSync('npm', ['root', '-g'], inHome).stdout.trim());
    const installPath = repoRoot();
    isDev = !installPath.startsWith(npmRoot);
    if (isDev) {
      console.log(c(C.yellow, '\n! you appear to be on a dev install (npm link)'));
      console.log(c(C.dim, `  binary resolves to: ${installPath}`));
      console.log(c(C.dim, '  to update the published copy:  npm install -g claude-pin@latest'));
      console.log(c(C.dim, `  to update your dev copy:        cd ${shortenCwd(installPath)} && git pull`));
      return;
    }
  } catch { /* fall through and try the install */ }
  console.log(c(C.cyan, `\n▶ installing claude-pin@${latest}...`));
  const install = spawn('npm', ['install', '-g', `claude-pin@${latest}`], { cwd: os.homedir(), stdio: 'inherit' });
  install.on('exit', code => {
    if (code === 0) console.log(c(C.green, `\n✓ updated to ${latest} — next \`cpin\` invocation uses the new version`));
    process.exit(code ?? 0);
  });
}

module.exports = { cmdInstall, cmdUninstall, cmdUpdate, onPath, version };
