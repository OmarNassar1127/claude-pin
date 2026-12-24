const fs = require('fs');
const { spawnSync, spawn } = require('child_process');
const store = require('./store');
const session = require('./session');
const keep = require('./keep');
const { sanitize, stripControl } = require('./text');
const { C, c, relTime, shortenCwd, metaLine, displayName } = require('./ui');

function resumeAndExit(pin) {
  if (!store.withLock(() => keep.restore(pin.id))) {
    console.error(c(C.red, '✗ the transcript of this session is gone, so it cannot be resumed'));
    console.error(c(C.dim, `  drop the pin: cpin unpin ${pin.id}`));
    process.exit(1);
  }
  let cwd = pin.cwd;
  if (!fs.existsSync(cwd)) {
    // Legacy pins stored a lossily-decoded cwd; recover the real one from the
    // transcript and repair the store so this only ever happens once.
    const found = session.findAnySessionFile(pin.id);
    if (found && found.cwd !== pin.cwd && fs.existsSync(found.cwd)) {
      cwd = found.cwd;
      updatePin(pin.id, stored => { stored.cwd = found.cwd; });
    }
  }
  if (!fs.existsSync(cwd)) {
    // Claude Code finds a session by id from any directory.
    console.error(c(C.yellow, `! ${shortenCwd(cwd)} no longer exists, resuming in the current directory`));
    cwd = process.cwd();
  }
  const name = displayName(pin) || pin.id.slice(0, 8);
  console.log(c(C.green, '▶') + ` resuming ${c(C.bold, name)} ${c(C.gray, 'in ' + shortenCwd(cwd))}`);
  // Claude Code restores the permission mode that is saved in the transcript. Do not let
  // an imported file choose it: the first time, start in the mode that asks.
  const mode = pin.imported ? ['--permission-mode', 'default'] : [];
  const child = spawn('claude', ['--resume', pin.id, ...mode], { cwd, stdio: 'inherit' });
  child.on('error', err => {
    console.error(c(C.red, 'Cannot start claude: ') + err.message);
    process.exit(127);
  });
  child.on('exit', code => {
    if (pin.imported && code === 0) updatePin(pin.id, stored => { delete stored.imported; });
    process.exit(code ?? 0);
  });
}

function updatePin(id, change) {
  store.update(data => data.pins.filter(p => p.id === id).forEach(change));
}

function fzfInteractive(pins) {
  const lines = pins.map(p => {
    const info = session.readSessionInfo(session.transcriptPath(p));
    const name = info.customTitle || info.aiTitle || p.name || '(unnamed)';
    const clean = s => stripControl(s || '');
    // Column 6 (note + chat content) is searched by fzf but hidden from display
    // via --with-nth, so a query can hit the conversation, not just the title.
    const hidden = clean([p.note || '', info.searchText || ''].join(' '));
    return [p.id, clean(name), shortenCwd(p.cwd), relTime(p.pinned_at), clean(info.searchText).slice(0, 80), hidden].join('\t');
  });
  const res = spawnSync('fzf', [
    '--with-nth=2,3,4,5',
    '--delimiter=\t',
    '--prompt=pinned ▸ ',
    '--header=enter: resume  ·  ctrl-d: unpin  ·  esc: quit',
    '--expect=ctrl-d',
    '--height=40%',
    '--reverse',
  ], { input: lines.join('\n'), stdio: ['pipe', 'pipe', 'inherit'], encoding: 'utf8' });
  if (res.status === 130 || !res.stdout) return;
  const [pressed, selected] = res.stdout.split('\n');
  if (!selected) return;
  const id = selected.split('\t')[0];
  const pin = pins.find(p => p.id === id);
  if (!pin) return;
  if (pressed === 'ctrl-d') {
    store.remove(pin.id);
    console.log(c(C.green, '✓') + ` unpinned ${displayName(pin) || pin.id.slice(0, 8)}`);
    const remaining = store.list();
    if (remaining.length) return fzfInteractive(remaining.sort((a, b) => new Date(b.pinned_at) - new Date(a.pinned_at)));
    return;
  }
  resumeAndExit(pin);
}

// Precompute everything render()/search touch on disk (title, existence, meta line,
// searchable text) ONCE per pin. Previously each of these hit the filesystem on every
// keypress for every visible row — the source of the picker's lag. The transcript
// content is folded into the search haystack so search reaches into the chat itself,
// not just the title/note.
function enrichPin(p) {
  const file = session.transcriptPath(p);
  const info = session.readSessionInfo(file);
  const name = info.customTitle || info.aiTitle || p.name || null;
  return {
    ...p,
    _name: name,
    _exists: !!file,
    _meta: metaLine(p),
    _preview: (info.searchText || '').slice(0, 100).trim(),
    _search: [name || '', p.note || '', p.cwd || '', info.searchText || ''].join(' ').toLowerCase(),
  };
}

function nodeTui(initialPins) {
  return new Promise((resolve) => {
    let pins = initialPins.map(enrichPin);
    let cursor = -1;
    let inSearch = false;
    let query = '';
    let cleaned = false;
    let scrollTop = 0;
    let lastUnpinned = null; // { pin, index } — most recent unpin, restorable with `u`

    const enterScreen = () => process.stdout.write('\x1b[?1049h\x1b[?25l');
    const exitScreen = () => process.stdout.write('\x1b[?25h\x1b[?1049l');
    const truncate = (s, n) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s);

    const getVisible = () => {
      if (!query) return pins;
      // All terms must match (AND), each anywhere in the haystack — lets you narrow
      // with a few remembered words ("stripe capture mobile") across title/note/content.
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      return pins.filter(p => terms.every(t => p._search.includes(t)));
    };

    const render = () => {
      const visible = getVisible();
      const rows = process.stdout.rows || 24;
      const cols = process.stdout.columns || 80;

      // Master-detail: every pin is one compact line; only the focused row expands
      // (cwd + note + preview). Keeps a big pin list scannable instead of a wall of text.
      // Collapsed rows are 1 line; the focused row adds up to 3 — reserve slack for that.
      const vp = Math.max(3, rows - 8);
      if (cursor === -1) scrollTop = 0;
      else {
        if (cursor < scrollTop) scrollTop = cursor;
        if (cursor >= scrollTop + vp) scrollTop = cursor - vp + 1;
      }
      scrollTop = Math.min(scrollTop, Math.max(0, visible.length - vp));
      const end = Math.min(visible.length, scrollTop + vp);

      // Hint legend: keys pop in cyan, labels stay default-color (readable),
      // only the `·` separators are dim. The `ctrl-u undo` slot is dim until an
      // undo is available — then the key lights yellow.
      const k = (s) => c(C.cyan, s);
      const sep = c(C.dim, ' · ');
      let segments;
      if (inSearch) {
        segments = [`type to filter`, `${k('↑/↓')} move`, `${k('enter')} resume`, `${k('esc')} clear`];
      } else {
        segments = [`${k('↑/↓')} navigate`, `${k('enter')} resume`, `${k('/')} search`, `${k('ctrl-d')} unpin`, `${k('q')} quit`];
      }
      let hintLine = segments.join(sep);
      if (!inSearch) {
        const undoSeg = lastUnpinned ? `${c(C.yellow, 'ctrl-u')} undo` : c(C.dim, 'ctrl-u undo');
        hintLine += sep + undoSeg;
      }

      let out = '\x1b[H';
      let header = c(C.bold, 'claude-pin') + '   ' + hintLine;
      if (visible.length > vp) header += c(C.dim, `   ${scrollTop + 1}–${end} of ${visible.length}`);
      out += header + '\x1b[K\n';
      if (inSearch || query) {
        const caret = inSearch ? c(C.cyan, '▏') : '';
        out += c(C.dim, '  search: ') + query + caret + '\x1b[K\n';
      }
      out += '\x1b[K\n';

      if (!visible.length) {
        const empty = query ? '  (no matches)' : (lastUnpinned ? '  (no pins — press ctrl-u to undo)' : '  (no pins left)');
        out += c(C.gray, empty) + '\x1b[K\n';
      } else {
        for (let i = scrollTop; i < end; i++) {
          const p = visible[i];
          const focused = i === cursor;
          // No arrow — the dot IS the focus marker. Green ● on the focused row,
          // dim · elsewhere. Red ✗ overrides on any row when the transcript is gone
          // (health beats focus).
          let dot;
          if (!p._exists) dot = c(C.red, '✗');
          else if (focused) dot = c(C.green, '●');
          else dot = c(C.dim, '·');
          const nameStr = truncate(p._name || '(unnamed)', 50);
          const name = focused ? c(C.bold, nameStr) : nameStr;
          const noteMark = p.note ? c(C.cyan, ' ✎') : '';
          out += `${dot} ${name}${noteMark}  ${c(C.gray, '· ' + relTime(p.pinned_at))}  ${c(C.gray, p.id.slice(0, 8))}\x1b[K\n`;
          if (focused) {
            out += `   ${c(C.dim, p._meta)}\x1b[K\n`;
            if (p.note) out += `   ${c(C.cyan, truncate('› ' + p.note, cols - 5))}\x1b[K\n`;
            if (p._preview) out += `   ${c(C.gray, truncate('“' + p._preview + '”', cols - 5))}\x1b[K\n`;
          }
        }
      }
      out += '\x1b[J';
      process.stdout.write(out);
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener('data', onKey);
      exitScreen();
    };
    process.on('exit', cleanup);
    process.on('SIGINT', () => { cleanup(); process.exit(130); });
    process.on('SIGTERM', () => { cleanup(); process.exit(143); });

    const doUnpin = () => {
      const visible = getVisible();
      if (cursor === -1 || !visible[cursor]) return;
      const target = visible[cursor];
      const index = pins.findIndex(p => p.id === target.id);
      store.remove(target.id);
      lastUnpinned = { pin: target, index };
      pins = pins.filter(p => p.id !== target.id);
      const newVisible = getVisible();
      if (!pins.length) { render(); return; } // keep the picker open so ctrl-u can undo the last one
      if (!newVisible.length) cursor = -1;
      else if (cursor >= newVisible.length) cursor = newVisible.length - 1;
      render();
    };
    const doUndo = () => {
      if (!lastUnpinned) return;
      const { pin, index } = lastUnpinned;
      // Re-persist (strip the cached _-prefixed display fields) and restore in place.
      const { _name, _exists, _meta, _preview, _search, ...bare } = pin;
      store.update(data => { if (!data.pins.some(p => p.id === pin.id)) data.pins.push(bare); });
      const at = Math.min(Math.max(index, 0), pins.length);
      pins.splice(at, 0, pin);
      lastUnpinned = null;
      const visibleNow = getVisible();
      cursor = visibleNow.findIndex(p => p.id === pin.id);
      if (cursor === -1) cursor = 0;
      render();
    };

    const onKey = (chunk) => {
      const k = chunk.toString();
      if (k === '\x03') { cleanup(); resolve(); return; }
      if (k === '\x04') { doUnpin(); return; } // ctrl-d: unpin (works while searching too)
      if (k === '\x15') { doUndo(); return; }  // ctrl-u: undo (works while searching too)

      if (inSearch) {
        if (k === '\x1b') { query = ''; inSearch = false; cursor = -1; render(); return; }
        // Arrow keys move focus through the filtered list without leaving search —
        // type to narrow, then arrow straight down to the row you want.
        if (k === '\x1b[A' || k === '\x1bOA') {
          const v = getVisible();
          if (v.length) cursor = cursor === -1 ? v.length - 1 : Math.max(0, cursor - 1);
          render(); return;
        }
        if (k === '\x1b[B' || k === '\x1bOB') {
          const v = getVisible();
          if (v.length) cursor = cursor === -1 ? 0 : Math.min(v.length - 1, cursor + 1);
          render(); return;
        }
        if (k === '\r' || k === '\n') {
          // Resume from inside search — no need to exit search first. Picks the
          // focused row, or the top of the filtered list if the user typed and
          // hit enter without arrowing (the common "narrow then go" case).
          const v = getVisible();
          if (!v.length) { inSearch = false; render(); return; }
          const target = cursor !== -1 ? v[cursor] : v[0];
          if (!target) { inSearch = false; render(); return; }
          cleanup();
          process.stdout.write('\n');
          resumeAndExit(target);
          return;
        }
        if (k === '\x7f' || k === '\x08') { query = query.slice(0, -1); cursor = -1; render(); return; }
        // Don't let an arrow's "[A"/"OB" tail leak into the query as literal chars.
        if (/^[\x20-\x7e]+$/.test(k) && !k.startsWith('\x1b')) { query += k; cursor = -1; render(); return; }
        return;
      }

      if (k === 'q' || k === '\x1b') { cleanup(); resolve(); return; }
      if (k === '/') { inSearch = true; render(); return; }

      const visible = getVisible();
      if (k === '\x1b[A' || k === '\x1bOA' || k === 'k') {
        if (!visible.length) return;
        cursor = cursor === -1 ? visible.length - 1 : Math.max(0, cursor - 1);
        render(); return;
      }
      if (k === '\x1b[B' || k === '\x1bOB' || k === 'j') {
        if (!visible.length) return;
        cursor = cursor === -1 ? 0 : Math.min(visible.length - 1, cursor + 1);
        render(); return;
      }
      if (k === '\r' || k === '\n') {
        // Resume the focused row directly — no two-stage select.
        if (cursor === -1 || !visible[cursor]) return;
        cleanup();
        process.stdout.write('\n');
        resumeAndExit(visible[cursor]);
        return;
      }
      if (k === 'd' || k === 'x') { doUnpin(); return; }
      if (k === 'u') { doUndo(); return; }
    };

    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onKey);
    enterScreen();
    render();
  });
}

function addTui(items, originallyPinned) {
  return new Promise((resolve) => {
    let cursor = -1;
    const toggled = new Set();
    let cleaned = false;
    let scrollTop = 0;

    const enterScreen = () => process.stdout.write('\x1b[?1049h\x1b[?25l');
    const exitScreen = () => process.stdout.write('\x1b[?25h\x1b[?1049l');

    const finalPinned = (id) => {
      const orig = originallyPinned.has(id);
      return toggled.has(id) ? !orig : orig;
    };

    const viewportSize = () => {
      const rows = process.stdout.rows || 24;
      return Math.max(4, Math.floor((rows - 4) / 2));
    };

    const render = () => {
      const vp = viewportSize();
      if (cursor !== -1) {
        if (cursor < scrollTop) scrollTop = cursor;
        if (cursor >= scrollTop + vp) scrollTop = cursor - vp + 1;
      }
      const end = Math.min(items.length, scrollTop + vp);
      const pendingPin = [...toggled].filter(id => !originallyPinned.has(id)).length;
      const pendingUnpin = [...toggled].filter(id => originallyPinned.has(id)).length;
      let out = '\x1b[H';
      let header = c(C.bold, 'claude-pin · add');
      if (pendingPin || pendingUnpin) {
        const parts = [];
        if (pendingPin) parts.push(`+${pendingPin}`);
        if (pendingUnpin) parts.push(`-${pendingUnpin}`);
        header += c(C.yellow, '   ' + parts.join(' '));
      }
      header += c(C.dim, `   showing ${scrollTop + 1}–${end} of ${items.length}`);
      out += header + '\x1b[K\n';
      out += c(C.dim, '  ↑/↓ navigate · space: toggle · enter: apply · esc/q: cancel') + '\x1b[K\n';
      out += '\x1b[K\n';
      for (let i = scrollTop; i < end; i++) {
        const it = items[i];
        const focused = i === cursor;
        const pinned = finalPinned(it.id);
        const prefix = focused ? c(C.cyan, '▸ ') : '  ';
        const dot = pinned ? c(C.green, '●') : c(C.dim, '·');
        const rawTitle = it.title || c(C.gray, '(no title)');
        const title = focused ? c(C.bold, rawTitle) : rawTitle;
        const idStr = c(C.gray, it.id.slice(0, 8));
        const meta = c(C.dim, shortenCwd(it.cwd) + ' · ' + relTime(new Date(it.mtimeMs).toISOString()));
        out += `${prefix}${dot} ${title} ${idStr}\x1b[K\n    ${meta}\x1b[K\n`;
      }
      out += '\x1b[J';
      process.stdout.write(out);
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener('data', onKey);
      exitScreen();
    };
    process.on('exit', cleanup);
    process.on('SIGINT', () => { cleanup(); process.exit(130); });

    const onKey = (chunk) => {
      const k = chunk.toString();
      if (k === '\x03' || k === 'q' || k === '\x1b') {
        cleanup();
        if (toggled.size) console.log(c(C.gray, `cancelled (${toggled.size} pending change${toggled.size === 1 ? '' : 's'} discarded)`));
        resolve(); return;
      }
      if (k === '\x1b[A' || k === '\x1bOA' || k === 'k') {
        cursor = cursor === -1 ? items.length - 1 : Math.max(0, cursor - 1);
        render(); return;
      }
      if (k === '\x1b[B' || k === '\x1bOB' || k === 'j') {
        cursor = cursor === -1 ? 0 : Math.min(items.length - 1, cursor + 1);
        render(); return;
      }
      if (k === ' ' && cursor !== -1) {
        const id = items[cursor].id;
        if (toggled.has(id)) toggled.delete(id); else toggled.add(id);
        render(); return;
      }
      if (k === '\r' || k === '\n') {
        cleanup();
        if (!toggled.size) { console.log(c(C.gray, 'no changes')); resolve(); return; }
        let pinned = 0, unpinned = 0;
        store.update(data => {
          for (const id of toggled) {
            if (originallyPinned.has(id)) {
              data.pins = data.pins.filter(p => p.id !== id);
              unpinned++;
            } else if (!data.pins.some(p => p.id === id)) {
              const it = items.find(x => x.id === id);
              data.pins.push({
                id: it.id,
                name: sanitize(it.title),
                cwd: it.cwd,
                note: null,
                pinned_at: new Date().toISOString(),
              });
              pinned++;
            }
          }
        });
        if (pinned) console.log(c(C.green, '✓') + ` pinned ${pinned} session${pinned === 1 ? '' : 's'}`);
        if (unpinned) console.log(c(C.green, '✓') + ` unpinned ${unpinned} session${unpinned === 1 ? '' : 's'}`);
        resolve();
      }
    };

    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onKey);
    enterScreen();
    render();
  });
}

module.exports = { resumeAndExit, fzfInteractive, nodeTui, addTui };
