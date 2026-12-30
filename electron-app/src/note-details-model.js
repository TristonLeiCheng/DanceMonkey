const { parseDocument, isMap } = require('yaml');
const { Lexer } = require('marked');

function splitMetadata(text) {
  const source = String(text);
  const opening = /^\uFEFF?---[ \t]*(\r?\n)/.exec(source);
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  if (!opening) return { yaml: '', body: source.slice(bom.length), bom, newline, exists: false };
  const rest = source.slice(opening[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) return { yaml: '', body: source.slice(bom.length), bom, newline, exists: false, malformed: true };
  return { yaml: rest.slice(0, closing.index).replace(/\r?\n$/, ''),
    body: rest.slice(closing.index + closing[0].length), bom, newline, exists: true };
}

function validateMetadata(yaml) {
  if (yaml.length > 64 * 1024) throw new Error('元数据最多支持 64 KB');
  if (/^(?:---|\.\.\.)[ \t]*$/m.test(yaml)) throw new Error('请只填写 YAML 字段，不包含 --- 或 ... 分隔线');
  const document = parseDocument(yaml, { stringKeys: true, uniqueKeys: true, prettyErrors: false });
  if (document.errors.length) throw new Error(`YAML 格式有误：${document.errors[0].message}`);
  if (document.contents && !isMap(document.contents)) throw new Error('元数据应为“字段: 值”形式');
  return document.toJS({ maxAliasCount: 100 }) || {};
}

function replaceMetadata(text, yaml) {
  const parts = splitMetadata(text);
  if (parts.malformed) throw new Error('文档头部缺少结束的 ---，请先在源码中修复');
  validateMetadata(yaml);
  if (!yaml.trim()) return parts.exists ? parts.bom + parts.body : text;
  return parts.bom + '---' + parts.newline + yaml.replace(/\r?\n/g, parts.newline).replace(/(?:\r?\n)+$/, '') +
    parts.newline + '---' + parts.newline + parts.body;
}

function localTarget(value) {
  return value && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value);
}

function extractLinks(text) {
  const links = [];
  const visit = tokens => {
    for (const token of tokens || []) {
      if (['code', 'codespan', 'html', 'image', 'escape'].includes(token.type)) continue;
      if (token.type === 'link') {
        if (localTarget(token.href)) links.push({ target: token.href, label: token.text, kind: 'markdown' });
        continue;
      }
      if (token.tokens) visit(token.tokens);
      else if (token.type === 'text') {
        for (const match of (token.raw || '').matchAll(/(?<!!)\[\[([^\]\r\n]+)\]\]/g)) {
          const [target, label] = match[1].split('|');
          if (localTarget(target.trim())) links.push({ target: target.trim(), label: label?.trim() || target.trim(), kind: 'wiki' });
        }
      }
      if (token.items) visit(token.items);
      if (token.header) for (const cell of token.header) visit(cell.tokens);
      if (token.rows) for (const row of token.rows) for (const cell of row) visit(cell.tokens);
    }
  };
  visit(Lexer.lex(splitMetadata(text).body, { gfm: true }));
  return links;
}

const key = value => String(value).normalize('NFC').toLocaleLowerCase();
const stem = file => file.split('/').at(-1).replace(/\.(md|html)$/i, '');
function parseNote(file) {
  const parts = splitMetadata(file.content);
  let metadata = {};
  try { metadata = validateMetadata(parts.yaml); } catch {}
  const aliases = metadata.aliases ?? metadata.alias ?? [];
  return { ...file, title: typeof metadata.title === 'string' ? metadata.title : file.title || stem(file.path),
    aliases: (Array.isArray(aliases) ? aliases : [aliases]).filter(value => typeof value === 'string'), links: extractLinks(file.content) };
}

function resolveRelative(source, target) {
  const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const part of target.replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return parts.join('/');
}

function createResolver(notes) {
  const byPath = new Map(notes.map(note => [key(note.path), note]));
  return (source, link) => {
    let target;
    try { target = decodeURIComponent(link.target.split(/[?#]/)[0]).trim(); } catch { target = ''; }
    if (!target) return null;
    if (link.kind === 'markdown' && /\.[^/]+$/.test(target) && !/\.(md|html)$/i.test(target)) return null;
    // Without an extension a link may point at a Markdown or an HTML note; Markdown wins.
    const candidates = /\.(md|html)$/i.test(target) ? [target] : [`${target}.md`, `${target}.html`];
    let exact = null, relative = null;
    for (const candidate of candidates) {
      relative = resolveRelative(source, candidate);
      if (relative === null) return { ...link, status: 'missing' };
      exact = byPath.get(key(relative)) || (link.kind === 'wiki' ? byPath.get(key(candidate.replace(/^\//, ''))) : null);
      if (exact) break;
    }
    if (exact) return { ...link, path: exact.path, title: exact.title, status: 'resolved' };
    const label = key(target.replace(/^\//, '').replace(/\.(md|html)$/i, ''));
    const matches = link.kind === 'wiki' && !label.includes('/') ? notes.filter(note =>
      [stem(note.path), note.title, ...note.aliases].some(value => key(value) === label)) : [];
    return matches.length === 1 ? { ...link, path: matches[0].path, title: matches[0].title, status: 'resolved' }
      : { ...link, status: matches.length > 1 ? 'ambiguous' : 'missing' };
  };
}

function buildRelations(files, currentPath) {
  const notes = files.map(file => file.links ? file : parseNote(file));
  const resolve = createResolver(notes);
  const outgoing = new Map(), incoming = [];
  for (const note of notes) {
    let count = 0;
    for (const link of note.links) {
      const resolved = resolve(note.path, link);
      if (!resolved) continue;
      if (key(note.path) === key(currentPath)) {
        const id = resolved.path || `${resolved.kind}:${resolved.target}`;
        if (outgoing.has(id)) outgoing.get(id).count++;
        else outgoing.set(id, { ...resolved, count: 1 });
      } else if (resolved.path && key(resolved.path) === key(currentPath)) count++;
    }
    if (count) incoming.push({ path: note.path, title: note.title, count });
  }
  return { outgoing: [...outgoing.values()], incoming };
}

// ---------- Unlinked mentions ----------
// A note "mentions" another when its text contains that note's file name, title
// or an alias outside code, links and markup. Chinese has no word boundaries,
// so CJK terms need two characters; Latin terms need three and whole words.
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const ASCII_WORD = /[A-Za-z0-9_]/;
function mentionTerms(note) {
  const values = [stem(note.path), note.title, ...(note.aliases || [])].map(value => String(value ?? '').normalize('NFC').trim());
  const seen = new Set();
  return values.filter(term => {
    if (!term || /[[\]|\r\n]/.test(term) || seen.has(key(term))) return false;
    seen.add(key(term));
    return CJK.test(term) ? [...term].length >= 2 : term.length >= 3;
  });
}

const ARTICLE_OPEN = /<article\s+class=["']dm-note["'][^>]*>/i;
function maskedRanges(text, format) {
  const ranges = [];
  const add = (pattern) => { for (const match of text.matchAll(pattern)) ranges.push([match.index, match.index + match[0].length]); };
  if (format === 'html') {
    const open = ARTICLE_OPEN.exec(text), close = text.toLowerCase().lastIndexOf('</article>');
    if (!open || close < open.index) return [[0, text.length]];
    ranges.push([0, open.index + open[0].length], [close, text.length]);
    add(/<(a|code|pre|script|style|kbd|samp)\b[^>]*>[\s\S]*?<\/\1\s*>/gi);
    add(/<[^>]*>/g);
    add(/&[#a-z0-9]+;/gi);
  } else {
    const body = splitMetadata(text).body;
    ranges.push([0, text.length - body.length]);
    add(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*(?=\n|$)|$(?![\s\S]))/gm);
    add(/(`+)[^`\n]*?\1/g);
    add(/!?\[[^\]\n]*\]\([^)\n]*\)/g);
    add(/^ {0,3}\[[^\]\n]+\]:.*$/gm);
    add(/<[^>\n]+>/g);
  }
  add(/\[\[[^\]\n]*\]\]/g);
  add(/\b(?:https?|ftp|file):\/\/[^\s<>)\]]+/gi);
  return ranges;
}
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Occurrences of `terms` in `text` that can safely become wiki links. */
function findMentions(text, terms, format = 'md') {
  const usable = terms.filter(term => format !== 'html' || !/[&<>"']/.test(term)).sort((a, b) => b.length - a.length);
  if (!usable.length) return [];
  const pattern = new RegExp(usable.map(term => `${ASCII_WORD.test(term[0]) ? '(?<![A-Za-z0-9_])' : ''}${escapeRegExp(term)}${ASCII_WORD.test(term.at(-1)) ? '(?![A-Za-z0-9_])' : ''}`).join('|'), 'giu');
  const source = String(text).normalize('NFC');
  if (source !== String(text)) return []; // Offsets must point into the file as stored.
  const ranges = maskedRanges(source, format);
  const result = [];
  for (const match of source.matchAll(pattern)) {
    const start = match.index, end = start + match[0].length;
    if (ranges.some(([from, to]) => start < to && end > from)) continue;
    result.push({ start, end, text: match[0] });
  }
  return result;
}
// The mention's own line, trimmed around it.
function mentionSnippet(text, mention, radius = 28) {
  const lineStart = text.lastIndexOf('\n', mention.start - 1) + 1;
  const lineEnd = (text.indexOf('\n', mention.end) + 1 || text.length + 1) - 1;
  const from = Math.max(lineStart, mention.start - radius), to = Math.min(lineEnd, mention.end + radius);
  return { before: (from > lineStart ? '…' : '') + text.slice(from, mention.start).replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' '),
    match: mention.text, after: text.slice(mention.end, to).replace(/\s+/g, ' ').trimEnd() + (to < lineEnd ? '…' : '') };
}
/** Notes that mention `currentPath` without linking to it (excluding notes that already link). */
function unlinkedMentions(files, currentPath, { limit = 50 } = {}) {
  const notes = files.map(file => file.links ? file : parseNote(file));
  const current = notes.find(note => key(note.path) === key(currentPath));
  if (!current) return { items: [], total: 0 };
  const terms = mentionTerms(current);
  const resolve = createResolver(notes);
  const items = [];
  for (const note of notes) {
    if (note === current || typeof note.content !== 'string') continue;
    if (note.links.some(link => key(resolve(note.path, link)?.path || '') === key(currentPath))) continue;
    const found = findMentions(note.content, terms);
    if (found.length) items.push({ path: note.path, title: note.title, count: found.length, snippet: mentionSnippet(note.content, found[0]) });
  }
  items.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path, 'zh-CN'));
  return { items: items.slice(0, limit), total: items.length, terms };
}
/** The shortest wiki link from `sourcePath` that resolves to `targetPath` and shows `label`. */
function wikiLinkFor(files, sourcePath, targetPath, label) {
  const notes = files.map(file => file.links ? file : parseNote(file));
  const resolve = createResolver(notes);
  const hits = target => key(resolve(sourcePath, { kind: 'wiki', target, label })?.path || '') === key(targetPath);
  const bare = targetPath.replace(/\.(md|html)$/i, '');
  const name = stem(targetPath);
  for (const target of [label, name, `/${bare}`]) {
    if (!hits(target)) continue;
    return key(target) === key(label) && target === label ? `[[${label}]]` : `[[${target}|${label}]]`;
  }
  return null;
}

module.exports = { splitMetadata, validateMetadata, replaceMetadata, extractLinks, parseNote, buildRelations,
  mentionTerms, findMentions, unlinkedMentions, wikiLinkFor };
