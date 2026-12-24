const store = require('./store');
const session = require('./session');
const { UUID_PATTERN, stripControl } = require('./text');
const { C, c } = require('./ui');

// Flags without a value, so `import --replace FILE` does not eat FILE.
const BOOLEAN_FLAGS = new Set([
  'check', 'fix', 'force', 'full', 'name-from-stdin', 'no-auto-suggest', 'plain',
  'replace', 'reset', 'text-from-stdin', 'with-auto-suggest', 'yes',
]);

function parseArgs(argv) {
  const out = { _: [], map: [] };
  const set = (name, value) => { if (name === 'map') out.map.push(value); else out[name] = value; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { set(a.slice(2, eq), a.slice(eq + 1)); }
      else if (!BOOLEAN_FLAGS.has(a.slice(2)) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) { set(a.slice(2), argv[++i]); }
      else { set(a.slice(2), true); }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function fail(message) {
  console.error(c(C.red, message));
  process.exit(1);
}

// The session a command works on: a full id, the start of the id of a pin as `cpin list`
// shows it, or else the latest session in this directory.
function sessionId(args) {
  const given = args._[0] || args.session;
  if (!given) {
    const latest = session.mostRecentSessionId(process.cwd());
    return latest || fail('No session id given and none could be inferred from cwd.');
  }
  if (UUID_PATTERN.test(given)) return given;
  const hits = /^[0-9a-f-]{4,}$/i.test(given) ? store.list().filter(p => p.id.startsWith(given.toLowerCase())) : [];
  if (hits.length > 1) fail(`${given} fits ${hits.length} pins. Use more characters of the id.`);
  if (!hits.length) fail(`Not a session id, and not the start of the id of a pin: ${stripControl(given).slice(0, 80)}`);
  return hits[0].id;
}

module.exports = { parseArgs, fail, sessionId };
