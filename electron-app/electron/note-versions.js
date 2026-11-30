// Local version history for notes, stored in the vault's hidden
// .dancemonkey/note-history/ folder (hidden folders are never synced or listed).
// One folder per note: index.json plus one file per snapshot.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ID = /^\d{13}(?:-\d{1,3})?$/;

function createNoteVersions(root, { intervalMs = 10 * 60 * 1000, keep = 60, maxBytes = 5 * 1024 * 1024, now = () => Date.now() } = {}) {
  const base = path.join(root, '.dancemonkey', 'note-history');
  const dirFor = relative => path.join(base, crypto.createHash('sha256').update(relative).digest('hex').slice(0, 32));
  function writeAtomic(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  function readIndex(relative) {
    const file = path.join(dirFor(relative), 'index.json');
    try {
      const index = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (index && Array.isArray(index.versions)) return { path: relative, versions: index.versions.filter(item => ID.test(item?.id)) };
    } catch {}
    return { path: relative, versions: [] };
  }
  const writeIndex = (relative, index) => writeAtomic(path.join(dirFor(relative), 'index.json'), JSON.stringify(index, null, 1));
  function read(relative, id) {
    if (!ID.test(String(id))) throw new Error('无效的历史版本');
    if (!readIndex(relative).versions.some(item => item.id === id)) throw new Error('历史版本不存在，可能已被清理');
    return fs.readFileSync(path.join(dirFor(relative), `${id}.txt`), 'utf8');
  }

  /**
   * Saves `content` as a version of `relative`. Without `force`, at most one
   * snapshot per interval is kept (the state before a burst of edits).
   * Identical consecutive versions are skipped.
   */
  function snapshot(relative, content, { reason = '自动保存前', force = false } = {}) {
    if (typeof content !== 'string' || Buffer.byteLength(content) > maxBytes) return null;
    const index = readIndex(relative), last = index.versions.at(-1), time = now();
    if (!force && last && time - last.time < intervalMs) return null;
    if (last) { try { if (read(relative, last.id) === content) return null; } catch {} }
    let id = String(time);
    for (let n = 1; fs.existsSync(path.join(dirFor(relative), `${id}.txt`)); n++) id = `${time}-${n}`;
    writeAtomic(path.join(dirFor(relative), `${id}.txt`), content);
    const entry = { id, time, reason: String(reason).slice(0, 40), size: Buffer.byteLength(content) };
    index.versions.push(entry);
    for (const old of index.versions.splice(0, Math.max(0, index.versions.length - keep))) {
      try { fs.unlinkSync(path.join(dirFor(relative), `${old.id}.txt`)); } catch {}
    }
    writeIndex(relative, index);
    return entry;
  }
  const list = relative => readIndex(relative).versions.slice().reverse();

  /** Keeps history attached when a note (or a folder of notes) moves. */
  function relocate(from, to) {
    const moves = [];
    if (fs.existsSync(base)) {
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        let index;
        try { index = JSON.parse(fs.readFileSync(path.join(base, entry.name, 'index.json'), 'utf8')); } catch { continue; }
        const current = index?.path;
        if (typeof current !== 'string') continue;
        if (current === from || current.startsWith(`${from}/`)) moves.push({ dir: path.join(base, entry.name), index, next: to + current.slice(from.length) });
      }
    }
    for (const move of moves) {
      const target = dirFor(move.next);
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(move.dir, target);
      writeIndex(move.next, { ...move.index, path: move.next });
    }
  }
  return { snapshot, list, read, relocate, base };
}

module.exports = { createNoteVersions };
