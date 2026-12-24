const os = require('os');
const session = require('./session');
const { stripControl } = require('./text');

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  cyan: '\x1b[36m', gray: '\x1b[90m',
};
const supportsColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => supportsColor ? `${code}${s}${C.reset}` : s;

function relTime(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return `${Math.floor(diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return `${Math.floor(diff / 86400 / 30)}mo ago`;
}

function shortenCwd(raw) {
  if (!raw) return '(unknown directory)'; // imported pins may lack one
  const cwd = stripControl(raw);
  const home = os.homedir();
  return cwd === home || cwd.startsWith(home + '/') ? '~' + cwd.slice(home.length) : cwd;
}

function metaLine(p) {
  const touched = session.lastActivity(p);
  const parts = [shortenCwd(p.cwd), 'pinned ' + relTime(p.pinned_at)];
  if (touched) parts.push('last ' + relTime(new Date(touched).toISOString()));
  return parts.join(' · ');
}

function displayName(pin) {
  return session.liveTitle(pin) || pin.name || null;
}

const describe = p => `${p.name || '(unnamed)'} ${c(C.gray, p.id.slice(0, 8))}`;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

module.exports = { C, c, relTime, shortenCwd, metaLine, displayName, describe, plural };
