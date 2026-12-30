const model = require('../src/note-details-model');
const home = require('../src/notes-home');
const { readableText } = require('../src/html-note-model');
const noteFormats = require('../src/note-formats');

const caches = new WeakMap();
const LIMIT = 2 * 1024 * 1024;
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);

/** Parses every personal note (cached by mtime and size), with `relativePath` read from `currentText` when given. */
async function collectNotes(workspace, relativePath, currentText) {
  const all = flatten(workspace.list()).filter(node => node.type === 'file');
  const current = all.find(node => node.path === relativePath);
  if (!current) throw new Error('笔记已移动，请重新打开');
  const cache = caches.get(workspace) || new Map();
  caches.set(workspace, cache);
  const notes = [model.parseNote({ ...current, content: currentText ?? readableText(relativePath, workspace.read(relativePath)) })];
  let bytes = 0, scanned = 0, omitted = 0, unreadable = 0;
  for (const file of all) {
    if (file.path === relativePath || !home.isPersonal(file)) continue;
    if (scanned >= 2000 || file.size > LIMIT || bytes + file.size > 20 * 1024 * 1024) { omitted++; continue; }
    scanned++; bytes += file.size;
    try {
      const stamp = `${file.updatedAt}:${file.size}`;
      let entry = cache.get(file.path);
      if (entry?.stamp !== stamp) {
        entry = { stamp, note: model.parseNote({ ...file, content: readableText(file.path, workspace.read(file.path)) }) };
        cache.set(file.path, entry);
      }
      notes.push(entry.note);
    } catch { unreadable++; }
    if (scanned % 50 === 0) await new Promise(setImmediate);
  }
  const existing = new Set(all.map(file => file.path));
  for (const file of cache.keys()) if (!existing.has(file)) cache.delete(file);
  return { current, notes, omitted, unreadable };
}

async function inspectWorkspace(workspace, relativePath, currentText) {
  const disk = workspace.read(relativePath); // Validate existence, extension and containment even for unsaved text.
  if (currentText === undefined && Buffer.byteLength(disk) > LIMIT) throw new Error('文档信息支持查看 2 MB 以内的笔记');
  if (currentText !== undefined && (typeof currentText !== 'string' || Buffer.byteLength(currentText) > LIMIT)) {
    throw new Error('文档信息支持查看 2 MB 以内的笔记');
  }
  const { current, notes, omitted, unreadable } = await collectNotes(workspace, relativePath, currentText);
  const mentions = model.unlinkedMentions(notes, relativePath);
  return { path: relativePath, root: workspace.root, size: current.size, createdAt: current.createdAt, updatedAt: current.updatedAt,
    ...model.buildRelations(notes, relativePath), mentions: { items: mentions.items, total: mentions.total }, omitted, unreadable };
}

/**
 * Turns the first unlinked mention of `targetPath` inside `sourcePath` into a
 * wiki link. The source is snapshotted first, so the change can be undone from
 * its history.
 */
async function linkMention(workspace, sourcePath, targetPath) {
  if (typeof sourcePath !== 'string' || typeof targetPath !== 'string' || sourcePath === targetPath) throw new Error('无效的链接请求');
  const raw = workspace.read(sourcePath);
  if (Buffer.byteLength(raw) > LIMIT) throw new Error('笔记超过 2 MB，无法自动添加链接');
  const { notes } = await collectNotes(workspace, targetPath);
  const target = notes.find(note => note.path === targetPath);
  const before = notes.filter(note => note.path !== sourcePath);
  const current = model.parseNote({ path: sourcePath, content: readableText(sourcePath, raw) });
  if (model.buildRelations([...before, current], targetPath).incoming.some(item => item.path === sourcePath)) {
    throw new Error('这篇笔记已经链接到当前笔记，请刷新后查看。');
  }
  const format = noteFormats.isHtmlNote(sourcePath) ? 'html' : 'md';
  const mention = model.findMentions(raw, model.mentionTerms(target), format)[0];
  if (!mention) throw new Error('这篇笔记中已没有未链接的提及，请刷新后重试。');
  const link = model.wikiLinkFor(notes, sourcePath, targetPath, mention.text);
  if (!link) throw new Error('无法生成指向当前笔记的链接，请手动添加。');
  const next = raw.slice(0, mention.start) + link + raw.slice(mention.end);
  // The written link must resolve to the target; otherwise nothing is written.
  const check = model.parseNote({ path: sourcePath, content: readableText(sourcePath, next) });
  if (!model.buildRelations([...before, check], targetPath).incoming.some(item => item.path === sourcePath)) {
    throw new Error('无法生成指向当前笔记的链接，请手动添加。');
  }
  workspace.snapshotVersion?.(sourcePath, '添加链接前');
  workspace.write(sourcePath, next);
  return { path: sourcePath, link };
}

module.exports = { inspectWorkspace, linkMention, collectNotes };
