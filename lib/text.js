// Names, notes, titles and import files are untrusted: transcripts hold tool output,
// pasted text and web pages, and any of it can carry terminal escape sequences.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// All C0/C1 control characters (incl. ESC 0x1b) and the characters that reverse the
// direction of text. Without the ESC byte a sequence is dead; what is left of it
// (e.g. "[31m") is harmless literal text.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
function stripControl(s) {
  return typeof s === 'string' ? s.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim() : s;
}

// One clean line of at most `max` characters, or null.
function sanitize(raw, max = 200) {
  if (typeof raw !== 'string') return null;
  return stripControl(raw).slice(0, max) || null;
}

module.exports = { UUID_PATTERN, stripControl, sanitize };
