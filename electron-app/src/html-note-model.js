// HTML note file format and Markdown projections.
//
// An HTML note is a standalone page that opens in any browser. DM owns only the
// <article class="dm-note"> body and a YAML data block in <head>; everything is
// rebuilt on save. Markdown projections feed AI, search and backlinks so those
// features share one text pipeline with Markdown notes.
const { parseDocument, DomUtils } = require('htmlparser2');
const { Marked } = require('marked');
const { splitMetadata } = require('./note-details-model');

const FORMAT_VERSION = 'html/1';
// Keep CJK text readable in files: only markup-significant characters become entities.
const SERIALIZE = { encodeEntities: 'utf8' };
const MANAGED = /<meta\s+name=["']dm-note["']/i;
const METADATA = /<script\s+type=["']application\/yaml["']\s+id=["']dm-metadata["']\s*>\r?\n?([\s\S]*?)\r?\n?<\/script\s*>/i;
const ARTICLE_OPEN = /<article\s+class=["']dm-note["'][^>]*>/i;
// Page width of an HTML note, stored on its <article>.
const WIDTHS = ['narrow', 'standard', 'wide', 'full'];
const normalizeWidth = value => WIDTHS.includes(value) ? value : 'standard';
const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'table', 'div', 'section', 'article', 'figure', 'header', 'footer', 'main', 'aside', 'nav', 'details', 'dl', 'img']);
const SKIPPED_TAGS = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'head', 'title', 'meta', 'link', 'colgroup', 'col', 'svg', 'math']);

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const encodeYaml = yaml => String(yaml || '').replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const decodeYaml = yaml => String(yaml || '').replace(/<\\\/(script)/gi, '</$1').replace(/<\\!--/g, '<!--');

const STYLE = `body{margin:0;background:#f7f7f5;color:#1f2328;font:16px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.dm-note{max-width:820px;margin:0 auto;padding:48px 28px 96px}
.dm-note[data-width=narrow]{max-width:680px}.dm-note[data-width=wide]{max-width:1120px}.dm-note[data-width=full]{max-width:none}
.dm-columns{display:grid;gap:28px;grid-template-columns:repeat(2,minmax(0,1fr));margin:1em 0}
.dm-columns[data-layout="1-2"]{grid-template-columns:minmax(0,1fr) minmax(0,2fr)}.dm-columns[data-layout="2-1"]{grid-template-columns:minmax(0,2fr) minmax(0,1fr)}
.dm-columns[data-layout="1-1-1"]{grid-template-columns:repeat(3,minmax(0,1fr))}.dm-columns[data-layout="1-1-1-1"]{grid-template-columns:repeat(4,minmax(0,1fr))}
.dm-column>:first-child{margin-top:0}
.dm-drawing{margin:1em 0}.dm-drawing img{display:block;max-width:100%;height:auto;border:1px solid #d0d7de;border-radius:10px;background:#fff}
@media screen and (max-width:640px){.dm-columns{grid-template-columns:1fr!important}}
.dm-note img{max-width:100%;height:auto;border-radius:6px}
.dm-note table{border-collapse:collapse;width:100%;margin:1em 0}
.dm-note th,.dm-note td{border:1px solid #d0d7de;padding:6px 10px;vertical-align:top}
.dm-note th{background:#f0f2f4;text-align:left}
.dm-note blockquote{margin:1em 0;padding:.2em 1em;border-left:4px solid #d0d7de;color:#57606a}
.dm-note pre{background:#f0f2f4;border-radius:6px;padding:12px 16px;overflow:auto}
.dm-note code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em}
.dm-note ul[data-type=taskList]{list-style:none;padding-left:4px}
.dm-note ul[data-type=taskList] li{display:flex;gap:8px}
.dm-note ul[data-type=taskList] li>label{flex:none}
@media print{body{background:#fff;color:#1f2328}.dm-note{max-width:none;padding:0}.dm-note img,.dm-note pre,.dm-note table,.dm-note blockquote{break-inside:avoid}.dm-note h1,.dm-note h2,.dm-note h3{break-after:avoid}}
@media screen and (prefers-color-scheme:dark){body{background:#17181c;color:#e6e6e6}.dm-note th{background:#24262c}.dm-note th,.dm-note td{border-color:#3a3d45}.dm-note pre{background:#24262c}.dm-note blockquote{border-color:#3a3d45;color:#a8adb5}}`;

/** Splits a stored HTML note into metadata YAML and editable body HTML. */
function parseFile(raw) {
  const source = String(raw ?? '').replace(/^﻿/, '');
  const managed = MANAGED.test(source);
  const metadata = managed ? decodeYaml(source.match(METADATA)?.[1] || '') : '';
  const title = DomUtils.textContent(DomUtils.findOne(node => node.name === 'title', parseDocument(source.slice(0, 64 * 1024)).children) || []).trim();
  if (managed) {
    const open = ARTICLE_OPEN.exec(source), close = source.toLowerCase().lastIndexOf('</article>');
    if (open && close > open.index) {
      const width = normalizeWidth(/\sdata-width=["']([a-z]+)["']/i.exec(open[0])?.[1]);
      return { managed, metadata, title, width, body: source.slice(open.index + open[0].length, close).trim() };
    }
  }
  // External or damaged pages: keep only the visible body. The editor sanitizes
  // it again and the host keeps such files read-only until the user converts them.
  const document = parseDocument(source);
  const body = DomUtils.findOne(node => node.name === 'body', document.children);
  return { managed: false, metadata, title, width: 'standard', body: (body ? DomUtils.getInnerHTML(body, SERIALIZE) : DomUtils.getOuterHTML(document.children, SERIALIZE)).trim() };
}

/** Builds the complete stored page. `body` must already be editor output. */
// `standalone` pages are exports: no DM marker or metadata, so they never sync
// or open as editable notes, and private YAML fields are not shared.
function composeFile({ title = '', metadata = '', body = '', standalone = false, width = 'standard' } = {}) {
  width = normalizeWidth(width);
  const yaml = standalone ? '' : String(metadata || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="DanceMonkey">
${standalone ? '' : `<meta name="dm-note" content="${FORMAT_VERSION}">\n`}<title>${escapeHtml(title)}</title>
${yaml ? `<script type="application/yaml" id="dm-metadata">\n${encodeYaml(yaml)}\n</script>\n` : ''}<style>${STYLE}</style>
</head>
<body>
<article class="dm-note"${width === 'standard' ? '' : ` data-width="${width}"`}>
${String(body || '').trim()}
</article>
</body>
</html>
`;
}

// ---------- HTML → Markdown ----------
const collapse = text => text.replace(/[ \t\r\n\f]+/g, ' ');
const isBlock = node => node.type === 'tag' && BLOCK_TAGS.has(node.name);
const attr = (node, name) => (node.attribs && node.attribs[name]) || '';

function inline(nodes, context = {}) {
  let out = '';
  for (const node of nodes || []) {
    if (node.type === 'text') { out += collapse(node.data); continue; }
    if (node.type !== 'tag' || SKIPPED_TAGS.has(node.name)) continue;
    const inner = () => inline(node.children, context);
    const wrap = (mark, text = inner()) => text.trim() ? `${mark}${text}${mark}` : text;
    switch (node.name) {
      case 'br': out += context.table ? ' ' : '  \n'; break;
      case 'strong': case 'b': out += wrap('**'); break;
      case 'em': case 'i': out += wrap('*'); break;
      case 's': case 'del': case 'strike': out += wrap('~~'); break;
      case 'code': { const text = DomUtils.textContent(node); out += text ? `\`${text}\`` : ''; break; }
      case 'a': { const text = inner(), href = attr(node, 'href'); out += href && !/^javascript:/i.test(href.trim()) ? `[${text || href}](${href})` : text; break; }
      case 'img': out += image(node); break;
      case 'input': case 'label': break;
      default: out += inner();
    }
  }
  return out;
}
function image(node) {
  const src = attr(node, 'src');
  return src ? `![${collapse(attr(node, 'alt'))}](${/[\s()]/.test(src) ? `<${src}>` : src}${attr(node, 'title') ? ` "${attr(node, 'title').replace(/"/g, '\\"')}"` : ''})` : '';
}
const cleanInline = text => text.replace(/ +\n/g, '  \n').replace(/^ +| +$/g, '');

function list(node, depth) {
  const ordered = node.name === 'ol', task = attr(node, 'data-type') === 'taskList';
  let number = Number.parseInt(attr(node, 'start'), 10) || 1;
  const items = [];
  for (const item of node.children || []) {
    if (item.type !== 'tag' || item.name !== 'li') continue;
    const isTask = task || attr(item, 'data-type') === 'taskItem';
    const checkbox = DomUtils.findOne(child => child.name === 'input' && attr(child, 'type') === 'checkbox', item.children || []);
    const checked = attr(item, 'data-checked') === 'true' || (!!checkbox && 'checked' in checkbox.attribs);
    // TipTap wraps task content in <div>; unwrap so the first paragraph shares the marker line.
    const children = (item.children || []).filter(child => child.name !== 'label').flatMap(child => child.name === 'div' && isTask ? child.children : [child]);
    const marker = ordered ? `${number++}. ` : (isTask || checkbox) ? `- [${checked ? 'x' : ' '}] ` : '- ';
    const body = blocks(children, depth + 1).join('\n') || '';
    const pad = ' '.repeat(ordered ? marker.length : 2);
    items.push(marker + body.split('\n').map((line, index) => index && line ? pad + line : line).join('\n'));
  }
  return items.join('\n');
}

function table(node) {
  const rows = DomUtils.findAll(child => child.name === 'tr', node.children || []).map(row =>
    (row.children || []).filter(cell => cell.name === 'td' || cell.name === 'th').flatMap(cell => {
      const text = cleanInline(inline(cell.children, { table: true })).replace(/\|/g, '\\|').trim();
      const span = Math.max(1, Math.min(20, Number.parseInt(attr(cell, 'colspan'), 10) || 1));
      return [text, ...Array(span - 1).fill('')];
    }));
  if (!rows.length) return '';
  const width = Math.max(...rows.map(row => row.length), 1);
  const line = row => `| ${Array.from({ length: width }, (_, index) => row[index] || '').join(' | ')} |`;
  return [line(rows[0]), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}

function block(node, depth) {
  const name = node.name;
  if (/^h[1-6]$/.test(name)) return `${'#'.repeat(Number(name[1]))} ${cleanInline(inline(node.children))}`;
  if (name === 'p') return cleanInline(inline(node.children));
  if (name === 'ul' || name === 'ol') return list(node, depth);
  if (name === 'blockquote') return blocks(node.children, depth).join('\n\n').split('\n').map(line => line ? `> ${line}` : '>').join('\n');
  if (name === 'pre') {
    const code = DomUtils.findOne(child => child.name === 'code', node.children || []) || node;
    const language = (attr(code, 'class').match(/language-([\w+-]+)/) || [])[1] || '';
    const text = DomUtils.textContent(code).replace(/\n$/, '');
    const fence = text.includes('```') ? '~~~~' : '```';
    return `${fence}${language}\n${text}\n${fence}`;
  }
  if (name === 'hr') return '---';
  if (name === 'img') return image(node);
  if (name === 'table') return table(node);
  return blocks(node.children, depth).join('\n\n');
}

/** Markdown for each block-level child, with consecutive inline content merged. */
function blocks(nodes, depth = 0) {
  const out = [];
  let run = [];
  const flush = () => { const text = cleanInline(inline(run)).trim(); if (text) out.push(text); run = []; };
  for (const node of nodes || []) {
    if (node.type === 'tag' && SKIPPED_TAGS.has(node.name)) continue;
    if (isBlock(node)) { flush(); const text = block(node, depth); if (text.trim()) out.push(text); }
    else if (node.type === 'text' || node.type === 'tag') run.push(node);
  }
  flush();
  return out;
}

function toMarkdown(html) { return blocks(parseDocument(String(html ?? '')).children).join('\n\n'); }

/** Readable text of a note for AI, search and backlinks. Markdown passes through. */
function projectFile(raw) {
  const parsed = parseFile(raw), body = toMarkdown(parsed.body);
  return parsed.metadata.trim() ? `---\n${parsed.metadata.replace(/\n+$/, '')}\n---\n\n${body}` : body;
}
function readableText(file, raw) { return /\.html$/i.test(String(file)) ? projectFile(raw) : raw; }

// ---------- Markdown → HTML ----------
const marked = new Marked({ gfm: true, breaks: false });
/** Converts Markdown into editor-ready HTML. Task lists use TipTap's markup. */
function markdownToBody(markdown) {
  const document = parseDocument(marked.parse(String(markdown ?? '')));
  for (const item of DomUtils.findAll(node => node.name === 'li', document.children)) {
    const holder = item.children?.find(child => child.type === 'tag') ?.name === 'p' ? item.children.find(child => child.type === 'tag') : item;
    const box = holder.children?.find(child => child.type === 'tag');
    if (box?.name !== 'input' || box.attribs.type !== 'checkbox') continue;
    item.attribs['data-type'] = 'taskItem';
    item.attribs['data-checked'] = String('checked' in box.attribs);
    DomUtils.removeElement(box);
    const first = holder.children?.[0];
    if (first?.type === 'text') first.data = first.data.replace(/^\s+/, '');
    if (item.parent?.name === 'ul') item.parent.attribs['data-type'] = 'taskList';
  }
  return DomUtils.getOuterHTML(document.children, SERIALIZE).trim();
}

/** A new HTML note from Markdown (for example a template with YAML metadata). */
function fromMarkdown(markdown, title) {
  const parts = splitMetadata(String(markdown ?? ''));
  return composeFile({ title, metadata: parts.exists ? parts.yaml : '', body: markdownToBody(parts.body) });
}

// ---------- Source formatting ----------
// Block elements go on their own indented lines; inline runs stay on one line so
// re-parsing the formatted source never adds visible whitespace.
const FORMAT_BLOCKS = new Set([...BLOCK_TAGS, 'li', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col', 'label', 'figcaption', 'summary']);
const VOID_TAGS = new Set(['img', 'hr', 'br', 'col', 'input', 'meta', 'link']);
const escapeAttribute = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function openTag(node) {
  return `<${node.name}${Object.entries(node.attribs || {}).map(([key, value]) => value === '' ? ` ${key}` : ` ${key}="${escapeAttribute(value)}"`).join('')}>`;
}
function formatHtml(html) {
  const lines = [];
  const isBlock = node => node.type === 'tag' && FORMAT_BLOCKS.has(node.name);
  const render = (nodes, depth) => {
    const pad = '  '.repeat(depth);
    let run = [];
    const flush = () => {
      const text = run.map(node => DomUtils.getOuterHTML(node, SERIALIZE)).join('').replace(/\s*\n\s*/g, ' ').trim();
      if (text) lines.push(pad + text);
      run = [];
    };
    for (const node of nodes || []) {
      if (!isBlock(node)) { if (node.type === 'text' || node.type === 'tag') run.push(node); continue; }
      flush();
      const children = node.children || [];
      if (VOID_TAGS.has(node.name)) lines.push(pad + openTag(node));
      else if (node.name === 'pre' || !children.some(isBlock)) lines.push(pad + DomUtils.getOuterHTML(node, SERIALIZE));
      else { lines.push(pad + openTag(node)); render(children, depth + 1); lines.push(`${pad}</${node.name}>`); }
    }
    flush();
  };
  render(parseDocument(String(html ?? '')).children, 0);
  return lines.join('\n');
}

module.exports = { FORMAT_VERSION, WIDTHS, normalizeWidth, formatHtml, parseFile, composeFile, toMarkdown, blocks, projectFile, readableText, markdownToBody, fromMarkdown, escapeHtml };
