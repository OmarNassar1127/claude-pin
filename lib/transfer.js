const fs = require('fs');
const path = require('path');
const os = require('os');
const store = require('./store');
const session = require('./session');
const keep = require('./keep');
const chatfile = require('./chatfile');
const { fail, sessionId } = require('./args');
const { stripControl } = require('./text');
const { C, c, shortenCwd, describe, plural } = require('./ui');

function cmdExport(args) {
  const file = args._[0] || args.out;
  if (args.full) return exportFull(args, file);
  const data = store.load();
  const json = JSON.stringify(data, null, 2) + '\n';
  if (!file) { process.stdout.write(json); return; }
  store.writeFileAtomic(file, json);
  console.log(c(C.green, '✓') + ` exported ${data.pins.length} pin(s) to ${file}`);
}

function exportFull(args, file) {
  if (!file) fail('Usage: cpin export --full FILE [ID...]');
  keep.syncAll(); // the kept transcripts must have the latest messages
  let pins = store.list();
  const ids = args.out ? args._ : args._.slice(1);
  if (ids.length) {
    const wanted = new Set(ids.map(id => sessionId({ _: [id] })));
    pins = pins.filter(p => wanted.has(p.id));
  }
  const skipped = chatfile.exportChats(pins, file);
  const size = (fs.statSync(file).size / 1e6).toFixed(1);
  console.log(c(C.green, '✓') + ` exported ${plural(pins.length - skipped.length, 'chat')} (${size} MB) to ${file}`);
  for (const p of skipped) console.log(c(C.yellow, '  ! skipped, no transcript: ') + describe(p));
  console.log(c(C.yellow, '! This file holds the full conversations: code, command output, and any password or key in them.'));
  console.log(c(C.yellow, '  It is not encrypted. Send it over a private channel and delete it after the import.'));
}

function cmdImport(args) {
  const file = args._[0] || args.file;
  if (!file) fail('Usage: cpin import FILE [--map OLD=NEW]\n       cpin import FILE [--replace]   (a file without chats)');
  let full;
  let incoming;
  try {
    full = chatfile.isChatExport(file);
    if (!full) incoming = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`Cannot read/parse ${file}: ${stripControl(err.message)}`);
  }
  if (full) return importFull(args, file);
  const incomingPins = Array.isArray(incoming) ? incoming : incoming && incoming.pins;
  if (!Array.isArray(incomingPins)) fail('Not a valid export: expected a pins array or { pins: [...] }.');
  let added = 0, skipped = 0, invalid = 0;
  store.update(data => {
    if (args.replace) data.pins = [];
    const seen = new Set(data.pins.map(p => p.id));
    for (const raw of incomingPins) {
      const pin = chatfile.importedPin(raw);
      if (!pin) { invalid++; continue; }
      if (seen.has(pin.id)) { skipped++; continue; }
      data.pins.push(pin);
      seen.add(pin.id);
      added++;
    }
  });
  console.log(c(C.green, '✓') + ` imported ${added} pin(s)` +
    (skipped ? c(C.gray, `, ${skipped} already present`) : '') +
    (invalid ? c(C.yellow, `, ${invalid} skipped (bad id)`) : ''));
  if (added) console.log(c(C.dim, '  Note: this file has names and notes only. To move the chats too, use `cpin export --full`.'));
}

function ask(question) {
  process.stdout.write(question);
  const tty = fs.openSync('/dev/tty', 'r');
  const buf = Buffer.alloc(4096);
  const n = fs.readSync(tty, buf, 0, buf.length, null);
  fs.closeSync(tty);
  if (!n) { console.log(''); process.exit(130); } // ctrl-d
  return buf.toString('utf8', 0, n).trim();
}

const isDirectory = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// Decide for each project directory in the file where it is on this computer. A path is
// only changed by --map or by an answer of the user.
function mapDirectories(cwds, maps, file) {
  const pairs = maps.map(m => {
    const [from, to] = String(m).split(/=(.*)/s);
    const target = (to || '').replace(/^~(?=\/|$)/, os.homedir());
    if (!path.isAbsolute(from) || !path.isAbsolute(target)) fail(`--map needs two full paths: --map /old/path=/new/path (not "${stripControl(String(m))}")`);
    return [path.resolve(from), path.resolve(target)];
  });
  const result = new Map();
  const missing = [];
  for (const cwd of cwds) {
    const pair = pairs.find(([from]) => cwd === from || cwd.startsWith(from + '/'));
    result.set(cwd, pair ? path.join(pair[1], cwd.slice(pair[0].length)) : cwd);
    if (!pair && !isDirectory(cwd)) missing.push(cwd);
  }
  if (!missing.length) return result;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail(['These project directories do not exist on this computer:', ...missing.map(m => `  ${m}`),
      'Nothing was imported. Give the new location, for example:',
      `  cpin import ${file} --map ${missing[0]}=/new/path`,
      'To keep a path as it is, map it to itself.'].join('\n'));
  }
  console.log('These project directories do not exist on this computer. Type the new path, or press enter to keep the old one.');
  for (const cwd of missing) {
    let answer;
    do {
      if (answer) console.log(c(C.yellow, `  ${stripControl(answer)} is not a directory`));
      answer = ask(`  ${cwd}\n  > `).replace(/^~(?=\/|$)/, os.homedir());
    } while (answer && !isDirectory(answer));
    if (answer) result.set(cwd, path.resolve(answer));
  }
  return result;
}

function importFull(args, file) {
  if (args.replace) fail('--replace works only with a file without chats.');
  const pins = chatfile.listChats(file);
  const isHere = p => session.findAnySessionPath(p.id) || keep.findKept(p.id);
  const cwds = new Set(pins.filter(p => p.cwd && !isHere(p)).map(p => p.cwd));
  const dirs = mapDirectories(cwds, args.map, file);
  const newCwd = cwd => {
    const dir = dirs.get(cwd) || cwd;
    try { return fs.realpathSync(dir); } catch { return dir; } // Claude Code uses the real path
  };
  let done;
  try {
    done = chatfile.importChats(file, newCwd);
  } catch (err) {
    if (err.done) reportImport(err.done);
    throw err;
  }
  reportImport(done);
}

function reportImport(done) {
  const added = done.new.length + done.newer.length;
  console.log(c(C.green, '✓') + ` imported ${plural(added, 'chat')}`);
  for (const p of done.new) console.log(`  + ${describe(p)} ${c(C.gray, 'in ' + shortenCwd(p.cwd))}`);
  for (const p of done.newer) console.log(`  ↑ ${describe(p)} ${c(C.gray, 'the file had newer messages')}`);
  for (const p of [...done.same, ...done.older]) console.log(c(C.gray, `  · ${describe(p)} already here`));
  for (const p of done.different) {
    console.log(c(C.yellow, '  ! ') + describe(p) + c(C.yellow, ' was left as it is: the chat continued on both computers'));
  }
  if (added) console.log(c(C.dim, '  Open them with: cpin'));
}

module.exports = { cmdExport, cmdImport };
