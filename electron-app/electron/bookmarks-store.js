const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const model = require('../src/bookmarks-model');

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function createBookmarksStore(config, defaults) {
  const file = config.file && path.join(path.dirname(config.file), 'bookmarks.json');
  const listeners = new Set();
  const write = state => {
    if (file) writeAtomic(file, state); else config.write({ bookmarkLibrary: state });
    for (const listener of listeners) { try { listener(); } catch {} }
  };
  function read() {
    if (file && fs.existsSync(file)) {
      try { return model.validate(JSON.parse(fs.readFileSync(file, 'utf8'))); }
      catch (error) { throw Error(`无法读取书签库，请检查 bookmarks.json 或恢复备份。${error.message}`); }
    }
    // The legacy config reader falls back to defaults on malformed JSON. Do not
    // silently migrate those defaults over a user's damaged bookmark source.
    if (file && fs.existsSync(config.file)) {
      try { JSON.parse(fs.readFileSync(config.file, 'utf8')); }
      catch { throw Error('旧版配置无法读取，请修复 config.json 后重试；原文件未被修改'); }
    }
    const saved = config.read();
    if (!file && saved.bookmarkLibrary) return model.validate(saved.bookmarkLibrary);
    if (saved.quickLinks != null && !Array.isArray(saved.quickLinks)) throw Error('旧版快捷入口数据无效，请恢复配置备份');
    const legacy = saved.quickLinks?.length || saved.quickLinksSeeded ? saved.quickLinks || [] : defaults;
    const state = model.migrate(legacy, defaults, randomUUID, new Date().toISOString());
    if (file) {
      const backup = path.join(path.dirname(file), 'bookmarks-before-migration.json');
      if (!fs.existsSync(backup)) writeAtomic(backup, { version: 0, quickLinks: legacy });
    }
    write(state);
    return state;
  }
  return { ...model.createStore({ read, write, uuid: randomUUID }), file,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    replace(next, expectedRevision) {
      const current = read();
      if (current.revision !== expectedRevision) throw Error('书签已更新，请重新预览同步');
      model.validate(next);
      if (next.revision <= current.revision) throw Error('书签替换版本无效');
      write(next);
      return next;
    },
  };
}
module.exports = { createBookmarksStore, writeAtomic };
