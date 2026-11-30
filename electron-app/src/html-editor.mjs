// Block editor for HTML notes (TipTap / ProseMirror).
//
// Hosts use the same contract as the Markdown editor where note features meet:
// text() / selection() / applyEdit() / replace() work on a Markdown projection
// so note AI, metadata and backlinks are shared; fileText() is what gets saved.
import { Editor, Node, mergeAttributes, getHTMLFromFragment } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { Fragment } from '@tiptap/pm/model';
import DOMPurify from 'dompurify';
import model from './html-note-model.js';
import details from './note-details-model.js';
import { startHtmlDocument } from './html-note-document.mjs';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle, bracketMatching } from '@codemirror/language';
import { searchKeymap } from '@codemirror/search';
import { html as htmlLanguage } from '@codemirror/lang-html';
import { tags } from '@lezer/highlight';

const BLOCK_MIME = 'application/x-dm-block';
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const SAFE_IMAGE = /^(?:https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i;
const IMAGE_FILE = file => /^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name);

export const BLOCKS = [
  { id: 'paragraph', label: '正文', icon: '¶', group: 'text', keys: 'text zhengwen p' },
  { id: 'h1', label: '一级标题', short: 'H1', group: 'text', keys: 'heading biaoti h1' },
  { id: 'h2', label: '二级标题', short: 'H2', group: 'text', keys: 'heading biaoti h2' },
  { id: 'h3', label: '三级标题', short: 'H3', group: 'text', keys: 'heading biaoti h3' },
  { id: 'h4', label: '四级标题', short: 'H4', group: 'text', keys: 'heading biaoti h4' },
  { id: 'h5', label: '五级标题', short: 'H5', group: 'text', keys: 'heading biaoti h5' },
  { id: 'h6', label: '六级标题', short: 'H6', group: 'text', keys: 'heading biaoti h6' },
  { id: 'bullet', label: '无序列表', group: 'list', keys: 'list liebiao ul' },
  { id: 'ordered', label: '有序列表', group: 'list', keys: 'list liebiao ol number' },
  { id: 'task', label: '任务列表', group: 'list', keys: 'todo task renwu checkbox' },
  { id: 'quote', label: '引用', group: 'structure', keys: 'quote yinyong blockquote' },
  { id: 'code', label: '代码块', group: 'structure', keys: 'code daima' },
  { id: 'divider', label: '分割线', group: 'structure', keys: 'divider hr fengexian line' },
  { id: 'columns2', label: '两栏', group: 'layout', keys: 'columns fenlan lianglan two 2' },
  { id: 'columns3', label: '三栏', group: 'layout', keys: 'columns fenlan sanlan three 3' },
  { id: 'table', label: '表格', group: 'media', keys: 'table biaoge' },
  { id: 'image', label: '图片', group: 'media', keys: 'image tupian img picture' },
  { id: 'drawing', label: '白板', group: 'draw', keys: 'drawing whiteboard baiban huatu pen huabi sketch' },
  { id: 'flowchart', label: '流程图', group: 'draw', keys: 'flowchart liuchengtu diagram tu' },
];
const GROUPS = [['text', '文本'], ['list', '列表'], ['structure', '结构'], ['layout', '布局'], ['media', '表格与媒体'], ['draw', '绘图']];
// Blocks that are inserted next to the current one rather than converting it.
const INSERT_ONLY = new Set(['table', 'image', 'divider', 'columns2', 'columns3', 'drawing', 'flowchart']);
const isDrawingBlock = id => id === 'drawing' || id === 'flowchart';
const isColumnsBlock = id => /^columns\d$/.test(id);

// ---------- Columns (单列页面中的分栏块) ----------
export const LAYOUTS = { '1-1': 2, '1-2': 2, '2-1': 2, '1-1-1': 3, '1-1-1-1': 4 };
const LAYOUT_LABELS = [['1-1', '两栏 1:1'], ['1-2', '两栏 1:2'], ['2-1', '两栏 2:1'], ['1-1-1', '三栏'], ['1-1-1-1', '四栏']];
const COLUMN_CONTENT = '(paragraph | heading | bulletList | orderedList | taskList | blockquote | codeBlock | horizontalRule | table | image | drawing)+';
const Column = Node.create({
  name: 'column', content: COLUMN_CONTENT, isolating: true, defining: true,
  parseHTML: () => [{ tag: 'div[data-type="column"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'column', class: 'dm-column' }), 0],
});
const Columns = Node.create({
  name: 'columns', group: 'block', content: 'column{2,4}', isolating: true, defining: true,
  addAttributes: () => ({ layout: { default: '1-1',
    parseHTML: element => LAYOUTS[element.getAttribute('data-layout')] ? element.getAttribute('data-layout') : '1-1',
    renderHTML: attributes => ({ 'data-layout': attributes.layout }) } }),
  parseHTML: () => [{ tag: 'div[data-type="columns"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'columns', class: 'dm-columns' }), 0],
});
const WIDTH_LABELS = [['narrow', '窄'], ['standard', '标准'], ['wide', '宽'], ['full', '全宽']];
const CONVERTIBLE = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock']);

function blockJSON(id) {
  const paragraph = { type: 'paragraph' };
  const level = /^h([1-6])$/.exec(id)?.[1];
  if (level) return { type: 'heading', attrs: { level: Number(level) } };
  const cell = type => ({ type, content: [paragraph] });
  if (isColumnsBlock(id)) {
    const count = Number(id.slice(-1));
    return { type: 'columns', attrs: { layout: count === 3 ? '1-1-1' : '1-1' }, content: Array.from({ length: count }, () => ({ type: 'column', content: [paragraph] })) };
  }
  return {
    paragraph,
    bullet: { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph] }] },
    ordered: { type: 'orderedList', content: [{ type: 'listItem', content: [paragraph] }] },
    task: { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [paragraph] }] },
    quote: { type: 'blockquote', content: [paragraph] },
    code: { type: 'codeBlock' },
    divider: { type: 'horizontalRule' },
    table: { type: 'table', content: [
      { type: 'tableRow', content: [cell('tableHeader'), cell('tableHeader'), cell('tableHeader')] },
      { type: 'tableRow', content: [cell('tableCell'), cell('tableCell'), cell('tableCell')] },
      { type: 'tableRow', content: [cell('tableCell'), cell('tableCell'), cell('tableCell')] }] },
  }[id];
}

/** Sanitizes untrusted note HTML before the schema parses it. */
export function sanitize(html) {
  return DOMPurify.sanitize(String(html ?? ''), {
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'svg', 'math'],
    FORBID_ATTR: ['style', 'srcset'],
    ADD_ATTR: ['colwidth', 'colspan', 'rowspan', 'data-type', 'data-checked', 'start'],
  });
}

const NoteImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: null, parseHTML: element => Number.parseInt(element.getAttribute('width'), 10) || null,
        renderHTML: attributes => attributes.width ? { width: attributes.width } : {} },
    };
  },
});

// A whiteboard: Excalidraw scene JSON plus its rendered SVG (in images/), so
// the note stays readable in any browser, preview, export and PDF.
const Drawing = Node.create({
  name: 'drawing', group: 'block', atom: true, draggable: true, selectable: true,
  addAttributes: () => ({ src: { default: '' }, scene: { default: '' }, alt: { default: '白板' }, width: { default: null } }),
  parseHTML: () => [{ tag: 'figure[data-type="drawing"]', getAttrs: element => {
    const image = element.querySelector('img');
    return { src: image?.getAttribute('src') || '', alt: image?.getAttribute('alt') || '白板', scene: element.getAttribute('data-scene') || '',
      width: Number.parseInt(image?.getAttribute('width'), 10) || null };
  } }],
  renderHTML: ({ node }) => ['figure', { 'data-type': 'drawing', class: 'dm-drawing', 'data-scene': node.attrs.scene },
    ['img', { src: node.attrs.src, alt: node.attrs.alt, ...(node.attrs.width ? { width: node.attrs.width } : {}) }]],
});

function imageView(resolveImage, { edit = null } = {}) {
  return ({ node, getPos, editor }) => {
    let current = node;
    const dom = document.createElement('figure'); dom.className = edit ? 'hx-image hx-drawing' : 'hx-image'; dom.contentEditable = 'false';
    const img = document.createElement('img'); img.draggable = false;
    const grip = document.createElement('span'); grip.className = 'hx-image-grip'; grip.title = edit ? '拖动调整白板宽度' : '拖动调整图片宽度';
    dom.append(img, grip);
    if (edit) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'hx-drawing-edit'; button.textContent = '编辑白板';
      button.onclick = event => { event.preventDefault(); event.stopPropagation(); if (editor.isEditable) edit(current); };
      dom.append(button);
      dom.addEventListener('dblclick', event => { event.preventDefault(); if (editor.isEditable) edit(current); });
    }
    let shown = '';
    function render() {
      const { src, alt, title, width } = current.attrs;
      img.alt = alt || ''; img.title = title || '';
      img.style.width = width ? `${width}px` : '';
      if (src === shown) return;
      shown = src; img.removeAttribute('src'); dom.classList.remove('hx-image-error');
      // Relative images resolve through the main process; never against app files.
      Promise.resolve(SAFE_IMAGE.test(src) ? src : /^[a-z][\w+.-]*:/i.test(src) ? '' : resolveImage?.(src))
        .then(url => { if (shown === src && url) img.src = url; else if (shown === src) throw new Error(); })
        .catch(() => { if (shown === src) { dom.classList.add('hx-image-error'); img.alt = `无法读取图片：${src}`; } });
    }
    grip.onpointerdown = event => {
      if (!editor.isEditable) return;
      event.preventDefault(); event.stopPropagation();
      const startX = event.clientX, startWidth = img.getBoundingClientRect().width;
      const max = dom.parentElement?.getBoundingClientRect().width || 2000;
      grip.setPointerCapture(event.pointerId);
      const move = moveEvent => { img.style.width = `${Math.max(48, Math.min(max, startWidth + moveEvent.clientX - startX))}px`; };
      const up = () => {
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up);
        const pos = getPos(); if (typeof pos !== 'number') return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, width: Math.round(img.getBoundingClientRect().width) }));
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
    };
    render();
    return { dom,
      update(next) { if (next.type !== current.type) return false; current = next; render(); return true; },
      selectNode() { dom.classList.add('is-selected'); }, deselectNode() { dom.classList.remove('is-selected'); },
      stopEvent: event => event.target === grip || Boolean(event.target.closest?.('.hx-drawing-edit')), ignoreMutation: () => true };
  };
}

const ICON = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  paragraph: '<path d="M13 4v16M17 4v16M19 4H9.5a4.5 4.5 0 0 0 0 9H13"/>',
  bullet: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor"/>',
  ordered: '<path d="M10 6h10M10 12h10M10 18h10M4 4h1.5v4M3.5 8h3.5M3.5 14.5c.3-.6 1-1 1.7-.9.8.1 1.3.8 1 1.5-.3.8-2.7 1.9-2.7 2.9H7"/>',
  task: '<rect x="3" y="4" width="6" height="6" rx="1.5"/><path d="m4.6 7 1 1 2-2M13 7h8"/><rect x="3" y="14" width="6" height="6" rx="1.5"/><path d="M13 17h8"/>',
  quote: '<path d="M5 18c2.5-1.2 4-3.4 4-6.5V7H4v5h4M15 18c2.5-1.2 4-3.4 4-6.5V7h-5v5h4"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
  divider: '<path d="M3 12h18"/><path d="M7 7h10M7 17h10" opacity=".45"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 10v10M15 10v10"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  blocks: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  source: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  preview: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  columns2: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  columns3: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
  drawing: '<path d="M4 20c2.5-1 3-3.5 5.5-3.5S12 19 15 16.5s1.5-6 4.5-8"/><path d="m15.5 4.5 4 4L9 19H5v-4Z"/>',
  flowchart: '<rect x="8" y="2.5" width="8" height="5" rx="1.5"/><path d="M12 7.5V10M12 10l4 3-4 3-4-3Z"/><path d="M12 16v2.5"/><rect x="8" y="18.5" width="8" height="3" rx="1"/>',
  width: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  sparkle: '<path d="m12 3 2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2Z"/>',
  grip: '<circle cx="9" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.3" fill="currentColor" stroke="none"/>',
};
const svg = (name, size = 16) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
const blockIcon = block => block.short ? `<b class="hx-heading-icon">${block.short}</b>` : svg(block.id);
const AI_ACTIONS = [['rewrite', '润色改写'], ['expand', '扩写'], ['shorten', '精简'], ['table', '整理成表格'], ['tasks', '提取待办'], ['custom', '自定义…']];
const MODES = [['blocks', '块编辑'], ['source', '源码'], ['split', '分栏'], ['preview', '预览']];

// Tags and attributes the user wrote in source mode that the note schema did not keep.
const TAG_ALIASES = { b: 'strong', i: 'em', del: 's', strike: 's', ins: 'u' };
function droppedContent(sourceHtml, resultHtml) {
  const count = (html, alias) => {
    // DOMParser documents are inert: no scripts run and no images load.
    const body = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
    const tags = new Map(), attributes = new Map();
    for (const element of body.querySelectorAll('*')) {
      const name = alias ? TAG_ALIASES[element.localName] || element.localName : element.localName;
      tags.set(name, (tags.get(name) || 0) + 1);
      for (const attribute of element.getAttributeNames()) attributes.set(attribute, (attributes.get(attribute) || 0) + 1);
    }
    return { tags, attributes };
  };
  const before = count(sourceHtml, true), after = count(resultHtml, false), lost = [];
  for (const [name, total] of before.tags) { const missing = total - (after.tags.get(name) || 0); if (missing > 0) lost.push(`<${name}>${missing > 1 ? ` ×${missing}` : ''}`); }
  for (const [name, total] of before.attributes) { const missing = total - (after.attributes.get(name) || 0); if (missing > 0) lost.push(`${name} 属性${missing > 1 ? ` ×${missing}` : ''}`); }
  return lost.slice(0, 12);
}

function toolbarMarkup() {
  const button = (command, label, content) => `<button type="button" class="hx-tool" data-hx="${command}" title="${label}" aria-label="${label}">${content}</button>`;
  const block = id => BLOCKS.find(item => item.id === id);
  return `<div class="hx-topbar">
    <div class="hx-modes" role="radiogroup" aria-label="编辑模式">${MODES.map(([id, label]) => `<button type="button" role="radio" data-hx-mode="${id}" aria-checked="false">${svg(id, 15)}<span>${label}</span></button>`).join('')}</div>
    <label class="hx-width" title="页面宽度">${svg('width', 15)}<select data-hx-width aria-label="页面宽度">${WIDTH_LABELS.map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}</select></label>
    <div class="hx-toolbar" role="toolbar" aria-label="HTML 笔记格式">
      <div class="hx-group">${button('undo', '撤销 ⌘/Ctrl+Z', svg('undo'))}${button('redo', '重做 ⌘/Ctrl+Shift+Z', svg('redo'))}</div>
      <div class="hx-group"><select class="hx-style" data-hx-style aria-label="段落样式">
        <option value="paragraph">正文</option>${[1, 2, 3, 4, 5, 6].map(level => `<option value="h${level}">标题 ${level}</option>`).join('')}<option value="other" hidden>—</option></select></div>
      <div class="hx-group">${button('bold', '加粗 ⌘/Ctrl+B', '<b>B</b>')}${button('italic', '斜体 ⌘/Ctrl+I', '<i>I</i>')}${button('underline', '下划线 ⌘/Ctrl+U', '<u>U</u>')}${button('strike', '删除线', '<s>S</s>')}${button('inlineCode', '行内代码', svg('code'))}${button('link', '链接', svg('link'))}</div>
      <div class="hx-group">${['bullet', 'ordered', 'task', 'quote', 'code'].map(id => button(`block:${id}`, `当前块转为${block(id).label}`, svg(id))).join('')}</div>
      <div class="hx-group hx-table-tools" hidden aria-label="表格工具">
        ${button('table:addRowBefore', '上方插入行', '上插行')}${button('table:addRowAfter', '下方插入行', '下插行')}${button('table:addColumnBefore', '左侧插入列', '左插列')}${button('table:addColumnAfter', '右侧插入列', '右插列')}
        ${button('table:deleteRow', '删除当前行', '删行')}${button('table:deleteColumn', '删除当前列', '删列')}${button('table:mergeOrSplit', '合并或拆分单元格', '合并/拆分')}${button('table:toggleHeaderRow', '切换表头行', '表头')}${button('table:deleteTable', '删除表格', '删表')}
      </div>
    </div>
    <span class="hx-mode-hint" data-hx-mode-hint></span>
  </div>`;
}
function blockbarMarkup() {
  return `<div class="hx-blockbar" aria-label="插入内容块"><span class="hx-blockbar-title">插入</span>
    <div class="hx-blockbar-items">${GROUPS.map(([group, label]) => `<div class="hx-block-group" role="group" aria-label="${label}">${BLOCKS.filter(block => block.group === group).map(block =>
      `<button type="button" class="hx-block" draggable="true" data-hx-block="${block.id}" title="${block.label}：拖到正文中的位置，或点击插入">${blockIcon(block)}<span>${block.short ? block.label.replace('级标题', '级') : block.label}</span></button>`).join('')}</div>`).join('')}</div>
    <span class="hx-blockbar-hint">拖到正文或点击插入</span></div>`;
}
const SOURCE_HIGHLIGHT = HighlightStyle.define([
  { tag: [tags.tagName, tags.angleBracket], color: 'var(--ws-accent)' },
  { tag: tags.attributeName, color: 'color-mix(in srgb, var(--ws-accent) 55%, var(--ws-text))' },
  { tag: [tags.attributeValue, tags.string], color: '#3fa66b' },
  { tag: tags.comment, color: 'var(--ws-muted)', fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.documentMeta], color: 'var(--ws-muted)' },
]);

/**
 * Creates the block editor inside `host`.
 * Options: content (stored file text), path, editable, onChange, onSave,
 * resolveImage(src) → URL, importImages([{name, bytes}]) → [{path}], onBusy, onError.
 */
export function createHtmlEditor(host, { content = '', path = '', editable = true, onChange = () => {}, onSave = () => {}, resolveImage, importImages, onBusy = () => {}, onError = () => {}, ai = null } = {}) {
  const parsed = model.parseFile(content);
  let width = parsed.width || 'standard';
  let metadata = parsed.metadata, managed = parsed.managed, destroyed = false, pending = Promise.resolve(), busy = false;
  let lastApplied = null, hovered = null, menu = null, slash = null;
  let mode = 'blocks', source = null, sourceReadOnly = true, sourceTimer = null, previewTimer = null, previewToken = 0, syncingSource = false, applyingSource = false;
  const readOnly = new Compartment();
  const mdCache = new WeakMap();
  host.classList.add('hx-host');
  host.innerHTML = `<div class="hx-shell" data-mode="blocks">${toolbarMarkup()}${blockbarMarkup()}<div class="hx-body">
    <div class="hx-canvas"><div class="hx-page"></div>
      <button type="button" class="hx-add" aria-label="在下方插入内容块" title="在下方插入内容块" hidden>${svg('plus', 15)}</button>
      <button type="button" class="hx-handle" draggable="true" aria-label="拖动以移动内容块，点击打开块菜单" title="拖动移动 · 点击打开菜单" hidden>${svg('grip', 15)}</button></div>
    <section class="hx-source" aria-label="HTML 源码"><div class="hx-source-editor"></div>
      <div class="hx-source-warning" role="alert" hidden><span data-hx-dropped></span><button type="button" data-hx-restore>恢复应用前内容</button></div>
      <footer class="hx-source-footer"><span data-hx-source-state>已同步</span><span>修改约 0.4 秒后应用到笔记。只保留块编辑支持的内容（段落、标题、列表、引用、代码、表格、图片、链接等），脚本、样式和其他标签会被移除。</span></footer></section>
    <section class="hx-preview" aria-label="预览"><iframe title="HTML 笔记预览" sandbox="allow-same-origin" referrerpolicy="no-referrer"></iframe></section>
  </div></div>`;
  const page = host.querySelector('.hx-page'), handle = host.querySelector('.hx-handle'), canvas = host.querySelector('.hx-canvas');
  const frame = host.querySelector('.hx-preview iframe');
  const toolbar = host.querySelector('.hx-toolbar'), shell = host.querySelector('.hx-shell'), addButton = host.querySelector('.hx-add');

  const editor = new Editor({
    element: page,
    editable: editable && managed,
    content: sanitize(parsed.body) || '<p></p>',
    extensions: [
      StarterKit.configure({ dropcursor: { color: 'var(--ws-accent)', width: 3 }, link: { openOnClick: false, autolink: true, defaultProtocol: 'https',
        isAllowedUri: (url, context) => /^(?:https?:|mailto:)/i.test(url) || (!/^[a-z][\w+.-]*:/i.test(url) && context.defaultValidate(url)) } }),
      TableKit.configure({ table: { resizable: true, cellMinWidth: 60 } }),
      NoteImage.extend({ addNodeView: () => imageView(resolveImage) }).configure({ inline: false, allowBase64: true }),
      Drawing.extend({ addNodeView: () => imageView(resolveImage, { edit: node => void openDrawing({ node }) }) }),
      TaskList, TaskItem.configure({ nested: true }), Columns, Column,
      Placeholder.configure({ placeholder: ({ node }) => node.type.name === 'heading' ? '标题' : '输入文字，或输入 / 选择内容块', showOnlyCurrent: true }),
    ],
    editorProps: {
      attributes: { class: 'hx-content dm-note', 'aria-label': 'HTML 笔记正文', spellcheck: 'false' },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !editor.isEditable) return false;
        const block = event.dataTransfer?.getData(BLOCK_MIME);
        const files = Array.from(event.dataTransfer?.files || []).filter(IMAGE_FILE);
        if (!block && !files.length) return false;
        event.preventDefault();
        const pos = boundaryAt(event.clientX, event.clientY);
        if (block) insertBlock(block, pos); else importFiles(files, pos);
        return true;
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files || []).filter(IMAGE_FILE);
        if (!files.length || !editor.isEditable) return false;
        event.preventDefault(); importFiles(files, editor.state.selection.to); return true;
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); onSave(); return true; }
        if (slash && handleSlashKey(event)) return true;
        return false;
      },
      handleClickOn: (_view, _pos, _node, _nodePos, event) => { if (event.target.closest('a')) event.preventDefault(); return false; },
    },
    onUpdate: () => {
      if (destroyed) return;
      if (mode !== 'blocks' && !applyingSource) loadSource();
      schedulePreview(); onChange(); updateSlash();
    },
    onSelectionUpdate: () => { refreshToolbar(); updateSlash(); },
    onTransaction: () => refreshToolbar(),
  });
  const view = editor.view;

  // ---------- Markdown projection ----------
  function blockMarkdown(node) {
    let text = mdCache.get(node);
    if (text === undefined) { text = model.toMarkdown(getHTMLFromFragment(Fragment.from(node), editor.schema)).trim(); mdCache.set(node, text); }
    return text;
  }
  const header = () => metadata.trim() ? `---\n${metadata.replace(/\n+$/, '')}\n---\n\n` : '';
  function segments() {
    const result = []; let offset = header().length;
    editor.state.doc.forEach((node, pos) => {
      const md = blockMarkdown(node); if (!md) return;
      if (result.length) offset += 2;
      result.push({ pos, end: pos + node.nodeSize, from: offset, to: offset + md.length, md });
      offset += md.length;
    });
    return result;
  }
  const bodyText = () => segments().map(segment => segment.md).join('\n\n');
  const text = () => header() + bodyText();
  function title() {
    try { const value = details.validateMetadata(metadata).title; if (typeof value === 'string' && value.trim()) return value.trim(); } catch {}
    return path.split('/').at(-1).replace(/\.html$/i, '') || parsed.title || '';
  }
  const fileText = () => model.composeFile({ title: title(), metadata, width, body: editor.getHTML() });

  // ---------- Selection & AI edits (block granularity) ----------
  function selection() {
    const { from, to, empty } = editor.state.selection;
    if (empty) return { from: 0, to: 0 };
    const hit = segments().filter(segment => segment.end > from && segment.pos < to);
    return hit.length ? { from: hit[0].from, to: hit.at(-1).to } : { from: 0, to: 0 };
  }
  function applyEdit(edit) {
    if (!editor.isEditable) throw new Error('当前 HTML 笔记为只读，请先转换为可编辑笔记。');
    if (edit.base !== text()) throw new Error('笔记已变化，请重新预览。');
    const doc = editor.state.doc;
    if (lastApplied && edit.base === lastApplied.after && edit.insert === lastApplied.removedMd) {
      // Undo restores the original blocks exactly (tables, image widths…), not a Markdown copy.
      const tr = editor.state.tr.replaceWith(lastApplied.from, lastApplied.to, Fragment.fromJSON(editor.schema, lastApplied.removed));
      lastApplied = null; view.dispatch(tr); edit.next = text(); return;
    }
    const all = segments(); let from, to;
    if (edit.from <= header().length && edit.to >= edit.base.length && edit.to > edit.from) { from = 0; to = doc.content.size; }
    else {
      const hit = all.filter(segment => segment.to > edit.from && segment.from < edit.to);
      if (edit.from === edit.to || !hit.length) { const next = all.find(segment => segment.from >= edit.from); from = to = next ? next.pos : doc.content.size; }
      else { from = hit[0].pos; to = hit.at(-1).end; }
    }
    const html = sanitize(model.markdownToBody(String(edit.insert).trim()));
    const removed = doc.slice(from, to).content.toJSON() || [];
    const before = doc.content.size;
    editor.chain().insertContentAt({ from, to }, html || '<p></p>', { updateSelection: true }).run();
    const after = text();
    lastApplied = { from, to: to + editor.state.doc.content.size - before, removed, removedMd: edit.removed, after };
    edit.next = after;
  }
  function replace(next) {
    const parts = details.splitMetadata(String(next ?? ''));
    if (parts.malformed) throw new Error('元数据格式有误。');
    const yaml = parts.exists ? parts.yaml : '', body = parts.body.replace(/^\r?\n/, '');
    if (body === bodyText()) { if (yaml !== metadata) { metadata = yaml; onChange(); } return; }
    metadata = yaml; lastApplied = null;
    editor.commands.setContent(sanitize(model.markdownToBody(body)) || '<p></p>', { emitUpdate: true });
  }
  function loadFile(raw) {
    const next = model.parseFile(raw);
    metadata = next.metadata; managed = next.managed; lastApplied = null; applyWidth(next.width);
    editor.setEditable(editable && managed, false);
    editor.commands.setContent(sanitize(next.body) || '<p></p>', { emitUpdate: false });
    refreshToolbar();
  }

  // ---------- Blocks: insert, convert, move ----------
  // A "block" is a top-level node, or a node directly inside a column.
  function blockDepth($pos) {
    for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'column') return Math.min(depth + 1, $pos.depth || depth + 1);
    return 1;
  }
  function insideColumn(pos) {
    const $pos = editor.state.doc.resolve(pos);
    for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'columns') return $pos.after(depth);
    return null;
  }
  function currentBlock() {
    const { $from } = editor.state.selection;
    if (!$from.depth) return null;
    const depth = blockDepth($from);
    return { node: $from.node(depth), pos: $from.before(depth), end: $from.after(depth) };
  }
  function blockAt(x, y) {
    let found = null;
    editor.state.doc.forEach((node, pos) => {
      if (found) return;
      const dom = view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement)) return;
      const rect = dom.getBoundingClientRect();
      if (y < rect.top - 6 || y > rect.bottom + 6) return;
      found = { node, pos, dom, rect };
      if (node.type.name !== 'columns') return;
      // Inside columns, prefer the block under the pointer within its column.
      node.forEach((column, offset) => {
        const columnPos = pos + 1 + offset, columnDom = view.nodeDOM(columnPos);
        if (!(columnDom instanceof HTMLElement)) return;
        const box = columnDom.getBoundingClientRect();
        // The gaps between columns (and the gutter) address the columns block itself.
        if (x < box.left || x > box.right) return;
        column.forEach((child, childOffset) => {
          const childPos = columnPos + 1 + childOffset, childDom = view.nodeDOM(childPos);
          if (!(childDom instanceof HTMLElement)) return;
          const childRect = childDom.getBoundingClientRect();
          if (y >= childRect.top - 4 && y <= childRect.bottom + 4) found = { node: child, pos: childPos, dom: childDom, rect: childRect, column: box };
        });
      });
    });
    return found;
  }
  function boundaryAt(x, y) {
    const block = blockAt(x, y);
    if (block) return y < block.rect.top + block.rect.height / 2 ? block.pos : block.pos + block.node.nodeSize;
    const coords = view.posAtCoords({ left: x, top: y });
    if (!coords) return editor.state.doc.content.size;
    const $pos = editor.state.doc.resolve(coords.pos);
    return $pos.depth ? $pos.after(blockDepth($pos)) : coords.pos;
  }
  function currentBlockEnd() { return currentBlock()?.end ?? editor.state.doc.content.size; }
  function focusInside(pos) {
    const doc = editor.state.doc, target = Math.min(pos + 1, doc.content.size);
    try { view.dispatch(editor.state.tr.setSelection(TextSelection.near(doc.resolve(target)))); } catch {}
    editor.commands.focus();
  }
  function insertBlock(id, pos = currentBlockEnd()) {
    if (!editor.isEditable) return;
    if (id === 'image') { pickImages(pos); return; }
    if (isDrawingBlock(id)) { void openDrawing({ template: id === 'flowchart' ? 'flowchart' : '', pos }); return; }
    const json = blockJSON(id); if (!json) return;
    // Columns never nest: a columns block requested inside a column goes after it.
    if (isColumnsBlock(id)) pos = insideColumn(pos) ?? pos;
    editor.chain().insertContentAt(pos, json).run();
    focusInside(pos);
  }
  function convertBlock(id, pos) {
    if (!editor.isEditable) return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    if (!CONVERTIBLE.has(node.type.name) || INSERT_ONLY.has(id)) {
      // An empty paragraph is simply replaced by the new block.
      if (node.type.name === 'paragraph' && !node.content.size && id !== 'image' && !isDrawingBlock(id) && !(isColumnsBlock(id) && insideColumn(pos) !== null)) {
        editor.chain().insertContentAt({ from: pos, to: pos + node.nodeSize }, blockJSON(id)).run(); focusInside(pos); return;
      }
      insertBlock(id, pos + node.nodeSize); return;
    }
    const chain = editor.chain().focus().setTextSelection(pos + 1).clearNodes();
    const level = /^h([1-6])$/.exec(id)?.[1];
    if (level) chain.setHeading({ level: Number(level) });
    else ({ paragraph: () => chain.setParagraph(), bullet: () => chain.toggleBulletList(), ordered: () => chain.toggleOrderedList(),
      task: () => chain.toggleTaskList(), quote: () => chain.setParagraph().toggleBlockquote(), code: () => chain.setCodeBlock() })[id]?.();
    chain.run();
  }
  function moveBlock(pos, direction) {
    const doc = editor.state.doc, node = doc.nodeAt(pos); if (!node) return;
    const $pos = doc.resolve(pos), parent = $pos.parent, index = $pos.index();
    let tr = editor.state.tr;
    if (direction < 0) {
      if (index === 0) return;
      const target = pos - parent.child(index - 1).nodeSize;
      tr = tr.delete(pos, pos + node.nodeSize).insert(target, node);
      tr.setSelection(NodeSelection.create(tr.doc, target));
    } else {
      if (index >= parent.childCount - 1) return;
      const next = parent.child(index + 1);
      tr = tr.insert(pos + node.nodeSize + next.nodeSize, node).delete(pos, pos + node.nodeSize);
      tr.setSelection(NodeSelection.create(tr.doc, pos + next.nodeSize));
    }
    view.dispatch(tr.scrollIntoView()); editor.commands.focus();
  }
  function duplicateBlock(pos) {
    const node = editor.state.doc.nodeAt(pos); if (!node) return;
    view.dispatch(editor.state.tr.insert(pos + node.nodeSize, node).scrollIntoView());
  }
  function deleteBlock(pos) {
    const doc = editor.state.doc, node = doc.nodeAt(pos); if (!node) return;
    const parent = doc.resolve(pos).parent;
    // The last block of a column (or page) becomes an empty paragraph instead.
    const tr = parent.childCount === 1
      ? editor.state.tr.replaceWith(pos, pos + node.nodeSize, editor.schema.nodes.paragraph.create())
      : editor.state.tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr); editor.commands.focus();
  }
  function setLayout(pos, layout) {
    const node = editor.state.doc.nodeAt(pos), count = LAYOUTS[layout];
    if (!node || node.type.name !== 'columns' || !count) return;
    const { column, paragraph } = editor.schema.nodes, columns = [];
    node.forEach(child => columns.push(child));
    while (columns.length < count) columns.push(column.create(null, paragraph.create()));
    // Fewer columns: the removed columns' content moves into the last remaining one.
    while (columns.length > count) {
      const removed = columns.pop(), last = columns.pop();
      const content = [];
      last.forEach(child => content.push(child));
      removed.forEach(child => { if (!(child.type.name === 'paragraph' && !child.content.size)) content.push(child); });
      columns.push(column.create(null, content));
    }
    view.dispatch(editor.state.tr.replaceWith(pos, pos + node.nodeSize, node.type.create({ layout }, columns)));
  }
  function unwrapColumns(pos) {
    const node = editor.state.doc.nodeAt(pos); if (!node || node.type.name !== 'columns') return;
    const content = [];
    node.forEach(column => column.forEach(child => content.push(child)));
    view.dispatch(editor.state.tr.replaceWith(pos, pos + node.nodeSize, content));
  }

  // ---------- Page width ----------
  function applyWidth(next) {
    width = model.normalizeWidth(next);
    page.dataset.width = width;
    const select = host.querySelector('[data-hx-width]'); if (select) select.value = width;
  }

  // ---------- Whiteboards ----------
  async function openDrawing({ node = null, template = '', pos = null }) {
    if (!editor.isEditable) return;
    if (!importImages) { onError('当前环境不支持保存白板'); return; }
    let drawing;
    try { drawing = await (window.DMDrawing ? Promise.resolve(window.DMDrawing) : window.DMLoadDrawing()); }
    catch (error) { onError(error.message || '白板加载失败'); return; }
    if (destroyed) return;
    const target = pos ?? currentBlockEnd();
    try {
      await drawing.open({ scene: node?.attrs.scene || '', template, save: async result => {
        if (destroyed || !editor.isEditable) throw new Error('笔记当前不可编辑（可能正在同步或退出），请稍后再保存。');
        const [saved] = await importImages([{ name: 'drawing.svg', bytes: new TextEncoder().encode(result.svg) }]);
        const attrs = { src: saved.path, scene: result.scene, alt: result.alt };
        if (node) {
          const at = locate(node);
          if (at === null) throw new Error('白板所在的内容已被修改或删除，无法写回。');
          view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { ...node.attrs, ...attrs }));
        } else {
          // Inside a column the drawing goes into the column; otherwise after the current block.
          editor.chain().insertContentAt(Math.min(target, editor.state.doc.content.size), { type: 'drawing', attrs }).run();
        }
      } });
    } catch (error) { onError(error.message || '白板打开失败'); }
  }

  // ---------- Images ----------
  function pickImages(pos) {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/svg+xml'; input.multiple = true;
    input.onchange = () => importFiles(Array.from(input.files || []).filter(IMAGE_FILE), pos);
    input.click();
  }
  function importFiles(files, pos) {
    if (!files.length || busy || !importImages) { if (!importImages) onError('当前环境不支持导入图片'); return; }
    busy = true; onBusy(true);
    pending = (async () => {
      if (files.length > 20 || files.some(file => file.size > 20 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 50 * 1024 * 1024) {
        throw new Error('单张图片不能超过 20 MB，一次最多 20 张、共 50 MB。');
      }
      const images = await Promise.all(files.map(async file => ({ name: file.name || 'clipboard.png', bytes: new Uint8Array(await file.arrayBuffer()) })));
      const result = await importImages(images);
      if (destroyed) return;
      const nodes = result.map((item, index) => ({ type: 'image', attrs: { src: item.path, alt: (images[index]?.name || '').replace(/\.[^.]+$/, '') } }));
      editor.chain().insertContentAt(Math.min(pos, editor.state.doc.content.size), nodes).focus().run();
    })().catch(error => onError(error.message || '图片导入失败')).finally(() => { busy = false; onBusy(false); });
  }

  // ---------- Link popover ----------
  function editLink() {
    if (!editor.isEditable) return;
    closeMenu();
    const previous = editor.getAttributes('link').href || '';
    const { from, to } = editor.state.selection;
    const pop = openMenu(view.coordsAtPos(from), `<form class="hx-link-form"><label>链接地址<input name="href" value="${esc(previous)}" placeholder="https://… 或 笔记/路径.md" autocomplete="off"></label>
      <div><button type="submit">确定</button>${previous ? '<button type="button" data-unlink>移除链接</button>' : ''}<button type="button" data-cancel>取消</button></div><p role="alert"></p></form>`);
    const form = pop.querySelector('form'), input = form.elements.href;
    input.focus(); input.select();
    form.onsubmit = event => {
      event.preventDefault();
      const href = input.value.trim();
      if (!href) { editor.chain().focus().setTextSelection({ from, to }).unsetLink().run(); closeMenu(); return; }
      if (/^[a-z][\w+.-]*:/i.test(href) && !/^(?:https?:|mailto:)/i.test(href)) { form.querySelector('[role=alert]').textContent = '只支持 http(s)、mailto 或笔记相对路径'; return; }
      const chain = editor.chain().focus().setTextSelection({ from, to });
      if (from === to) chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
      else chain.extendMarkRange('link').setLink({ href }).run();
      closeMenu();
    };
    form.querySelector('[data-cancel]').onclick = () => { closeMenu(); editor.commands.focus(); };
    form.querySelector('[data-unlink]')?.addEventListener('click', () => { editor.chain().focus().setTextSelection({ from, to }).extendMarkRange('link').unsetLink().run(); closeMenu(); });
  }

  // ---------- Popovers (block menu, slash menu, link) ----------
  let menuCleanup = null;
  function openMenu(coords, html, className = '') {
    closeMenu();
    menu = document.createElement('div'); menu.className = `hx-popover ${className}`; menu.innerHTML = html;
    canvas.append(menu);
    const box = canvas.getBoundingClientRect(), width = menu.offsetWidth || 260;
    menu.style.left = `${Math.max(8, Math.min(coords.left - box.left + canvas.scrollLeft, box.width - width - 8))}px`;
    menu.style.top = `${coords.bottom - box.top + canvas.scrollTop + 6}px`;
    return menu;
  }
  function closeMenu() { const cleanup = menuCleanup; menuCleanup = null; cleanup?.(); menu?.remove(); menu = null; slash = null; }
  function openBlockMenu(target) {
    const node = target.node, convertible = CONVERTIBLE.has(node.type.name);
    const rect = handle.getBoundingClientRect();
    const pop = openMenu({ left: rect.left, bottom: rect.bottom }, `<div role="menu" aria-label="块菜单">
      ${node.type.name === 'columns' ? `<div class="hx-menu-label">分栏布局</div><div class="hx-menu-grid">${LAYOUT_LABELS.map(([id, label]) => `<button type="button" role="menuitem" data-layout="${id}" aria-pressed="${node.attrs.layout === id}"><span>${svg(LAYOUTS[id] === 2 ? 'columns2' : 'columns3', 14)}</span>${label}</button>`).join('')}</div><button type="button" role="menuitem" data-op="unwrap">取消分栏（内容按顺序保留）</button>` : ''}
      ${convertible ? `<div class="hx-menu-label">转换为</div><div class="hx-menu-grid">${BLOCKS.filter(block => !INSERT_ONLY.has(block.id)).map(block => `<button type="button" role="menuitem" data-convert="${block.id}"><span>${blockIcon(block)}</span>${block.label}</button>`).join('')}</div>` : ''}
      ${node.type.name === 'drawing' ? `<button type="button" role="menuitem" data-op="draw"><span>${svg('drawing', 14)}</span>编辑白板</button>` : ''}
      ${ai && !['drawing', 'image'].includes(node.type.name) ? `<div class="hx-menu-label">AI 处理此块</div><div class="hx-menu-grid">${AI_ACTIONS.map(([id, label]) => `<button type="button" role="menuitem" data-ai="${id}"><span>${svg('sparkle', 14)}</span>${label}</button>`).join('')}</div>` : ''}
      <div class="hx-menu-label">操作</div>
      <button type="button" role="menuitem" data-op="up">上移</button><button type="button" role="menuitem" data-op="down">下移</button>
      <button type="button" role="menuitem" data-op="duplicate">复制块</button><button type="button" role="menuitem" data-op="insert">在下方插入正文</button>
      <button type="button" role="menuitem" class="danger" data-op="delete">删除块</button></div>`, 'hx-block-menu');
    pop.querySelector('button')?.focus();
    pop.onclick = event => {
      const button = event.target.closest('button'); if (!button) return;
      const pos = target.pos; closeMenu();
      if (button.dataset.ai) { if (button.dataset.ai === 'custom') askCustom(target); else runBlockAi(target, button.dataset.ai); return; }
      if (button.dataset.convert) convertBlock(button.dataset.convert, pos);
      const op = button.dataset.op;
      if (op === 'up') moveBlock(pos, -1);
      if (op === 'down') moveBlock(pos, 1);
      if (op === 'duplicate') duplicateBlock(pos);
      if (op === 'delete') deleteBlock(pos);
      if (op === 'insert') insertBlock('paragraph', pos + target.node.nodeSize);
      if (op === 'unwrap') unwrapColumns(pos);
      if (op === 'draw') void openDrawing({ node: target.node });
      if (button.dataset.layout) setLayout(pos, button.dataset.layout);
    };
    pop.onkeydown = event => { if (event.key === 'Escape') { closeMenu(); handle.focus(); } };
  }
  // ---------- Block AI ----------
  // One block goes to the note AI service; the answer (Markdown) is previewed
  // and replaces the block, or goes below it, as a single undoable step.
  function locate(node) {
    let found = null;
    editor.state.doc.descendants((child, pos) => { if (found !== null) return false; if (child === node) { found = pos; return false; } return child.type.name === 'columns' || child.type.name === 'column'; });
    return found;
  }
  function askCustom(target) {
    const rect = handle.getBoundingClientRect();
    const pop = openMenu({ left: rect.left, bottom: rect.bottom }, `<form class="hx-link-form hx-ai-form"><label>告诉 AI 如何处理此块<textarea name="instruction" rows="3" maxlength="500" placeholder="例如：改成面向客户的语气，并列出三个要点"></textarea></label>
      <div><button type="submit">开始</button><button type="button" data-cancel>取消</button></div></form>`, 'hx-ai-pop');
    const form = pop.querySelector('form'); form.elements.instruction.focus();
    form.elements.instruction.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } };
    form.onsubmit = event => { event.preventDefault(); const value = form.elements.instruction.value.trim(); if (value) runBlockAi(target, 'custom', value); };
    form.querySelector('[data-cancel]').onclick = () => closeMenu();
  }
  function runBlockAi(target, action, instruction = '') {
    if (!ai || !editor.isEditable) return;
    const block = blockMarkdown(target.node);
    if (!block) { onError('这个内容块没有可处理的文字。'); return; }
    const label = action === 'custom' ? '自定义处理' : AI_ACTIONS.find(([id]) => id === action)?.[1] || 'AI 处理';
    const rect = (target.dom?.isConnected ? target.dom : view.dom).getBoundingClientRect();
    const pop = openMenu({ left: rect.left, bottom: Math.min(rect.bottom, canvas.getBoundingClientRect().bottom - 120) }, `<div class="hx-ai-panel" aria-live="polite">
      <header><span>${svg('sparkle', 14)}</span><strong>${esc(label)}</strong><em data-ai-state>AI 正在处理…</em></header>
      <div class="hx-ai-result hx-content dm-note" data-ai-result></div>
      <p class="hx-ai-error" role="alert" hidden></p>
      <footer><button type="button" data-ai-stop>停止</button><button type="button" data-ai-retry hidden>重试</button><button type="button" data-ai-below hidden>插入到下方</button><button type="button" class="primary" data-ai-replace hidden>替换此块</button><button type="button" data-ai-close>关闭</button></footer></div>`, 'hx-ai-pop');
    pop.scrollIntoView({ block: 'nearest' });
    const requestId = `note-ai-${crypto.randomUUID()}`, result = pop.querySelector('[data-ai-result]');
    let partial = '', finished = '', alive = true;
    const show = text => { result.innerHTML = sanitize(model.markdownToBody(text)); result.scrollTop = result.scrollHeight; };
    const unsubscribe = ai.onChunk?.(({ requestId: id, chunk }) => { if (alive && id === requestId && typeof chunk === 'string') { partial += chunk; show(partial); } });
    const done = state => {
      pop.querySelector('[data-ai-state]').textContent = state;
      pop.querySelector('[data-ai-stop]').hidden = true;
      pop.querySelector('[data-ai-retry]').hidden = false;
      for (const name of ['below', 'replace']) pop.querySelector(`[data-ai-${name}]`).hidden = !finished;
    };
    menuCleanup = () => { if (alive && !finished) void ai.cancel?.(requestId); alive = false; unsubscribe?.(); };
    Promise.resolve(ai.run({ action, instruction, block, requestId })).then(answer => {
      if (!alive) return;
      finished = String(answer?.text || '').trim();
      if (!finished) throw new Error('AI 没有返回内容，请重试。');
      show(finished); done('完成，确认后写入');
      pop.querySelector('[data-ai-replace]').focus({ preventScroll: true });
      pop.scrollIntoView({ block: 'nearest' });
    }).catch(error => {
      if (!alive) return;
      const box = pop.querySelector('.hx-ai-error'); box.hidden = false; box.textContent = error?.message || 'AI 处理失败，请重试。';
      done('未完成');
    });
    pop.onclick = event => {
      const button = event.target.closest('button'); if (!button) return;
      if (button.hasAttribute('data-ai-stop')) { void ai.cancel?.(requestId); return; }
      if (button.hasAttribute('data-ai-close')) { closeMenu(); return; }
      if (button.hasAttribute('data-ai-retry')) { closeMenu(); runBlockAi(target, action, instruction); return; }
      const replace = button.hasAttribute('data-ai-replace');
      if (!replace && !button.hasAttribute('data-ai-below')) return;
      const pos = locate(target.node);
      if (pos === null || !editor.isEditable) {
        const box = pop.querySelector('.hx-ai-error'); box.hidden = false;
        box.textContent = editor.isEditable ? '原内容块已被修改或删除，请重新选择内容块后再试。' : '当前笔记不可编辑，请稍后再试。';
        return;
      }
      const html = sanitize(model.markdownToBody(finished)) || '<p></p>';
      const range = replace ? { from: pos, to: pos + target.node.nodeSize } : pos + target.node.nodeSize;
      lastApplied = null; closeMenu();
      editor.chain().insertContentAt(range, html).focus().run();
    };
    pop.onkeydown = event => { if (event.key === 'Escape') { closeMenu(); editor.commands.focus(); } };
  }

  function slashQuery() {
    const { $from, empty } = editor.state.selection;
    if (!empty || !editor.isEditable || $from.parent.type.name !== 'paragraph') return null;
    const before = $from.parent.textBetween(0, $from.parentOffset);
    const match = /^\/([^\s/]{0,12})$/.exec(before);
    return match && $from.parentOffset === $from.parent.content.size ? { query: match[1].toLowerCase(), from: $from.start(), to: $from.pos, block: $from.before() } : null;
  }
  function updateSlash() {
    const state = slashQuery();
    if (!state) { if (slash) closeMenu(); return; }
    const items = BLOCKS.filter(block => !state.query || block.keys.includes(state.query) || block.label.includes(state.query) || block.id.startsWith(state.query));
    if (!items.length) { closeMenu(); return; }
    const index = slash && slash.query === state.query ? Math.min(slash.index, items.length - 1) : 0;
    const pop = openMenu(view.coordsAtPos(state.to), `<div role="listbox" aria-label="选择内容块">${items.map((block, i) => `<button type="button" role="option" aria-selected="${i === index}" data-slash="${block.id}"><span>${blockIcon(block)}</span>${block.label}</button>`).join('')}</div>`, 'hx-slash-menu');
    slash = { ...state, items, index };
    pop.onmousedown = event => event.preventDefault();
    pop.onclick = event => { const button = event.target.closest('[data-slash]'); if (button) chooseSlash(button.dataset.slash); };
  }
  function handleSlashKey(event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      slash.index = (slash.index + (event.key === 'ArrowDown' ? 1 : -1) + slash.items.length) % slash.items.length;
      menu.querySelectorAll('[role=option]').forEach((option, i) => option.setAttribute('aria-selected', String(i === slash.index)));
      menu.querySelectorAll('[role=option]')[slash.index]?.scrollIntoView({ block: 'nearest' });
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') { chooseSlash(slash.items[slash.index].id); return true; }
    if (event.key === 'Escape') { closeMenu(); return true; }
    return false;
  }
  function chooseSlash(id) {
    const state = slash || slashQuery(); closeMenu(); if (!state) return;
    editor.chain().focus().deleteRange({ from: state.from, to: state.to }).run();
    convertBlock(id, state.block);
  }

  // ---------- Drag handle ----------
  function placeHandle(event) {
    if (event.target.closest?.('.hx-handle, .hx-add, .hx-popover')) return; // Keep the block under the handle.
    if (!editor.isEditable || mode !== 'blocks' || menu?.classList.contains('hx-block-menu')) return;
    const block = blockAt(event.clientX, event.clientY);
    if (!block) return;
    hovered = block;
    const box = canvas.getBoundingClientRect(), contentBox = block.column || view.dom.getBoundingClientRect();
    const top = block.rect.top - box.top + canvas.scrollTop + Math.min(block.rect.height, 32) / 2 - 12;
    handle.hidden = false;
    // Inside a column the handle sits in the column gap; the ＋ only fits at the page edge.
    addButton.hidden = Boolean(block.column);
    handle.style.top = addButton.style.top = `${top}px`;
    handle.style.left = `${contentBox.left - box.left + canvas.scrollLeft - (block.column ? 25 : 28)}px`;
    addButton.style.left = `${contentBox.left - box.left + canvas.scrollLeft - 54}px`;
  }
  function hideHandle() { handle.hidden = addButton.hidden = true; }
  canvas.addEventListener('mousemove', placeHandle);
  canvas.addEventListener('mouseleave', () => { if (!menu) hideHandle(); });
  addButton.addEventListener('click', () => {
    if (!hovered || !editor.isEditable) return;
    const target = hovered, rect = addButton.getBoundingClientRect();
    const pop = openMenu({ left: rect.left, bottom: rect.bottom }, `<div role="menu" aria-label="在下方插入">${BLOCKS.map(block => `<button type="button" role="menuitem" data-insert="${block.id}"><span>${blockIcon(block)}</span>${block.label}</button>`).join('')}</div>`, 'hx-insert-menu');
    pop.querySelector('button')?.focus();
    pop.onclick = event => { const button = event.target.closest('[data-insert]'); if (!button) return; closeMenu(); insertBlock(button.dataset.insert, target.pos + target.node.nodeSize); };
    pop.onkeydown = event => { if (event.key === 'Escape') { closeMenu(); addButton.focus(); } };
  });
  handle.addEventListener('dragstart', event => {
    if (!hovered || !editor.isEditable) { event.preventDefault(); return; }
    const selection = NodeSelection.create(editor.state.doc, hovered.pos);
    view.dispatch(editor.state.tr.setSelection(selection));
    view.dragging = { slice: selection.content(), move: true };
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('text/html', getHTMLFromFragment(selection.content().content, editor.schema));
    event.dataTransfer.setDragImage(hovered.dom, 12, 12);
    host.classList.add('hx-dragging');
  });
  handle.addEventListener('dragend', () => { view.dragging = null; host.classList.remove('hx-dragging'); });
  handle.addEventListener('click', () => { if (hovered && editor.isEditable) openBlockMenu(hovered); });
  handle.addEventListener('keydown', event => {
    if (!hovered) return;
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); moveBlock(hovered.pos, event.key === 'ArrowUp' ? -1 : 1); }
  });

  // ---------- Block bar ----------
  const palette = host.querySelector('.hx-blockbar');
  palette.addEventListener('dragstart', event => {
    const item = event.target.closest('[data-hx-block]');
    if (!item || !editor.isEditable) { event.preventDefault(); return; }
    event.dataTransfer.setData(BLOCK_MIME, item.dataset.hxBlock);
    event.dataTransfer.setData('text/plain', '');
    event.dataTransfer.effectAllowed = 'copy';
    host.classList.add('hx-dragging');
  });
  palette.addEventListener('dragend', () => host.classList.remove('hx-dragging'));
  // Clicking fills the current empty paragraph; otherwise the block goes below the current one.
  palette.addEventListener('mousedown', event => { if (event.target.closest('[data-hx-block]')) event.preventDefault(); });
  palette.addEventListener('click', event => {
    const item = event.target.closest('[data-hx-block]'); if (!item || !editor.isEditable) return;
    const id = item.dataset.hxBlock, current = currentBlock();
    if (current?.node.type.name === 'paragraph' && !current.node.content.size && id !== 'image') convertBlock(id, current.pos);
    else insertBlock(id);
  });

  // ---------- Toolbar ----------
  toolbar.onmousedown = event => { if (event.target.closest('button')) event.preventDefault(); };
  toolbar.onclick = event => {
    const button = event.target.closest('[data-hx]'); if (!button || button.disabled || !editor.isEditable) return;
    const command = button.dataset.hx, chain = editor.chain().focus();
    if (command.startsWith('block:')) {
      const id = command.slice(6);
      const current = currentBlock(); if (current) convertBlock(id, current.pos);
      return;
    }
    if (command.startsWith('table:')) { chain[command.slice(6)]().run(); return; }
    if (command === 'link') { editLink(); return; }
    ({ undo: () => chain.undo(), redo: () => chain.redo(), bold: () => chain.toggleBold(), italic: () => chain.toggleItalic(),
      underline: () => chain.toggleUnderline(), strike: () => chain.toggleStrike(), inlineCode: () => chain.toggleCode() })[command]?.().run();
  };
  const style = toolbar.querySelector('[data-hx-style]');
  style.onchange = () => {
    const current = currentBlock(); if (current) convertBlock(style.value, current.pos);
  };
  function refreshToolbar() {
    if (destroyed) return;
    const on = (command, active) => toolbar.querySelector(`[data-hx="${command}"]`)?.setAttribute('aria-pressed', String(Boolean(active)));
    on('bold', editor.isActive('bold')); on('italic', editor.isActive('italic')); on('underline', editor.isActive('underline'));
    on('strike', editor.isActive('strike')); on('inlineCode', editor.isActive('code')); on('link', editor.isActive('link'));
    on('block:bullet', editor.isActive('bulletList')); on('block:ordered', editor.isActive('orderedList')); on('block:task', editor.isActive('taskList'));
    on('block:quote', editor.isActive('blockquote')); on('block:code', editor.isActive('codeBlock'));
    const heading = [1, 2, 3, 4, 5, 6].find(level => editor.isActive('heading', { level }));
    style.value = heading ? `h${heading}` : editor.isActive('paragraph') ? 'paragraph' : 'other';
    toolbar.querySelector('.hx-table-tools').hidden = !editor.isActive('table');
    const writable = editor.isEditable;
    toolbar.querySelectorAll('button, select').forEach(control => { control.disabled = !writable; });
    if (writable) { toolbar.querySelector('[data-hx="undo"]').disabled = !editor.can().undo(); toolbar.querySelector('[data-hx="redo"]').disabled = !editor.can().redo(); }
    palette.classList.toggle('is-disabled', !writable);
    host.querySelector('[data-hx-width]').disabled = !writable;
    host.classList.toggle('hx-readonly', !writable);
    if (source && sourceReadOnly !== !writable) {
      sourceReadOnly = !writable;
      source.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(sourceReadOnly)) });
    }
  }

  // ---------- Modes: blocks / source / split / preview ----------
  // The TipTap document stays the single source of truth: source edits are
  // sanitized and parsed into it, and the preview renders its HTML.
  function storedMode() { try { const value = localStorage.getItem('dm-html-mode'); return MODES.some(([id]) => id === value) ? value : 'blocks'; } catch { return 'blocks'; } }
  function setSourceState(text) { const element = host.querySelector('[data-hx-source-state]'); if (element) element.textContent = text; }
  function ensureSource() {
    if (source) return source;
    sourceReadOnly = !editor.isEditable;
    source = new EditorView({ parent: host.querySelector('.hx-source-editor'), state: EditorState.create({ doc: '', extensions: [
      lineNumbers(), highlightActiveLine(), drawSelection(), history(), bracketMatching(), htmlLanguage({ autoCloseTags: true }),
      syntaxHighlighting(SOURCE_HIGHLIGHT), EditorView.lineWrapping,
      keymap.of([{ key: 'Mod-s', run: () => { flushSource(); onSave(); return true; } }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      readOnly.of(EditorState.readOnly.of(sourceReadOnly)),
      EditorView.contentAttributes.of({ 'aria-label': 'HTML 源码编辑器', spellcheck: 'false' }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged || syncingSource) return;
        clearTimeout(sourceTimer); sourceTimer = setTimeout(flushSource, 400); setSourceState('待应用…');
      }),
    ] }) });
    return source;
  }
  function loadSource() {
    if (mode !== 'source' && mode !== 'split') return;
    const sourceView = ensureSource(), next = model.formatHtml(editor.getHTML());
    if (sourceView.state.doc.toString() === next) return;
    syncingSource = true;
    try { sourceView.dispatch({ changes: { from: 0, to: sourceView.state.doc.length, insert: next } }); } finally { syncingSource = false; }
    setSourceState('已同步');
  }
  // Before the first lossy apply of a session: what "恢复应用前内容" restores.
  let restorePoint = null;
  function flushSource() {
    const due = Boolean(sourceTimer);
    clearTimeout(sourceTimer); sourceTimer = null;
    if (!due || !source || !editor.isEditable) return;
    const typed = source.state.doc.toString(), before = editor.getHTML();
    const next = sanitize(typed) || '<p></p>';
    applyingSource = true;
    try { editor.commands.setContent(next, { emitUpdate: true }); lastApplied = null; } finally { applyingSource = false; }
    const dropped = droppedContent(typed, editor.getHTML());
    if (dropped.length) restorePoint ??= before; else restorePoint = null;
    showDropped(dropped);
    setSourceState(dropped.length ? '已应用（部分内容未保留）' : '已应用');
  }
  function showDropped(dropped) {
    const box = host.querySelector('.hx-source-warning');
    box.hidden = !dropped.length;
    box.querySelector('[data-hx-dropped]').textContent = dropped.length ? `以下内容未保留：${dropped.join('、')}。可继续修改源码，或恢复到这次修改之前。` : '';
  }
  host.querySelector('[data-hx-restore]').onclick = () => {
    if (restorePoint === null || !editor.isEditable) return;
    applyingSource = true;
    try { editor.commands.setContent(restorePoint, { emitUpdate: true }); } finally { applyingSource = false; }
    restorePoint = null; showDropped([]); loadSource(); setSourceState('已恢复'); source?.focus();
  };
  function schedulePreview() {
    if (mode !== 'split' && mode !== 'preview') return;
    clearTimeout(previewTimer); previewTimer = setTimeout(renderPreview, 120);
  }
  function previewStyles() {
    const computed = getComputedStyle(view.dom), variable = name => computed.getPropertyValue(name).trim();
    const text = computed.color, accent = variable('--ws-accent') || '#4a8cff', line = variable('--ws-line') || '#8884', soft = variable('--ws-hover') || '#8881', muted = variable('--ws-muted') || '#888';
    return `html,body{margin:0;background:transparent;color:${text};font:${computed.fontSize}/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.dm-note{max-width:820px;margin:0 auto;padding:36px 40px 96px}.dm-note>*+*{margin-top:.6em}
.dm-note[data-width=narrow]{max-width:680px}.dm-note[data-width=wide]{max-width:1120px}.dm-note[data-width=full]{max-width:none}
.dm-columns{display:grid;gap:28px;grid-template-columns:repeat(2,minmax(0,1fr));margin:1em 0}.dm-columns[data-layout="1-2"]{grid-template-columns:minmax(0,1fr) minmax(0,2fr)}
.dm-columns[data-layout="2-1"]{grid-template-columns:minmax(0,2fr) minmax(0,1fr)}.dm-columns[data-layout="1-1-1"]{grid-template-columns:repeat(3,minmax(0,1fr))}
.dm-columns[data-layout="1-1-1-1"]{grid-template-columns:repeat(4,minmax(0,1fr))}.dm-column>*+*{margin-top:.6em}.dm-column>:first-child{margin-top:0}
h1,h2,h3,h4,h5,h6{line-height:1.3;margin:1.1em 0 .4em}h1{font-size:1.9em}h2{font-size:1.5em}h3{font-size:1.25em}h4{font-size:1.1em}h5{font-size:1em}h6{font-size:.92em;color:${muted}}
p{margin:0}a{color:${accent}}code{padding:.1em .35em;border-radius:4px;background:${soft};font:.9em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{padding:12px 16px;border-radius:8px;background:${soft};overflow:auto}pre code{padding:0;background:none}
blockquote{margin:0;padding:.1em 1em;border-left:3px solid ${accent};color:${muted}}hr{border:0;border-top:1px solid ${line};margin:1.4em 0}
table{border-collapse:collapse;width:100%}th,td{border:1px solid ${line};padding:6px 10px;vertical-align:top;text-align:left}th{background:${soft}}td p,th p{margin:0}
img{max-width:100%;height:auto;border-radius:6px}ul,ol{padding-left:1.6em}
ul[data-type=taskList]{list-style:none;padding-left:.2em}ul[data-type=taskList] li{display:flex;gap:8px}ul[data-type=taskList] li>div{flex:1}
ul[data-type=taskList] li[data-checked=true]>div{color:${muted};text-decoration:line-through}label{pointer-events:none}
.dm-drawing{margin:1em 0}.dm-drawing img{display:block;max-width:100%;height:auto;border:1px solid ${line};border-radius:10px;background:#fff}`;
  }
  async function renderPreview() {
    if (destroyed || (mode !== 'split' && mode !== 'preview')) return;
    const token = ++previewToken, template = document.createElement('template');
    template.innerHTML = sanitize(editor.getHTML());
    await Promise.all([...template.content.querySelectorAll('img')].map(async image => {
      const src = image.getAttribute('src') || '';
      let url = '';
      try { url = SAFE_IMAGE.test(src) ? src : /^[a-z][\w+.-]*:/i.test(src) ? '' : await resolveImage?.(src); } catch {}
      if (url) image.setAttribute('src', url); else { image.removeAttribute('src'); image.setAttribute('alt', `无法读取图片：${src}`); }
    }));
    if (token !== previewToken || destroyed) return;
    let scroll = 0;
    try { scroll = frame.contentWindow?.scrollY || 0; } catch {}
    frame.onload = () => { try { frame.contentWindow.scrollTo(0, scroll); } catch {} };
    // No scripts can run (sandbox without allow-scripts, CSP default-src 'none');
    // links open nowhere because popups are not allowed.
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'"><base target="_blank"><style>${previewStyles()}</style></head><body><article class="dm-note" data-width="${width}">${template.innerHTML}</article></body></html>`;
  }
  function setMode(next, { focus = true } = {}) {
    if (!MODES.some(([id]) => id === next)) return;
    flushSource();
    mode = next; shell.dataset.mode = next;
    try { localStorage.setItem('dm-html-mode', next); } catch {}
    host.querySelectorAll('[data-hx-mode]').forEach(button => button.setAttribute('aria-checked', String(button.dataset.hxMode === next)));
    host.querySelector('[data-hx-mode-hint]').textContent = { source: '直接编辑 HTML，修改会自动应用到笔记', split: '左侧编辑 HTML，右侧实时预览', preview: '预览保存后的页面效果，不可编辑', blocks: '' }[next];
    if (next !== 'blocks') { closeMenu(); hideHandle(); }
    if (next === 'source' || next === 'split') { loadSource(); requestAnimationFrame(() => source?.requestMeasure()); }
    if (next === 'split' || next === 'preview') { clearTimeout(previewTimer); void renderPreview(); }
    if (!focus) return;
    if (next === 'blocks') editor.commands.focus();
    else if (next !== 'preview') source?.focus();
  }
  const widthSelect = host.querySelector('[data-hx-width]');
  widthSelect.onchange = () => { if (!editor.isEditable) { widthSelect.value = width; return; } applyWidth(widthSelect.value); onChange(); schedulePreview(); };
  host.querySelector('.hx-modes').onclick = event => { const button = event.target.closest('[data-hx-mode]'); if (button) setMode(button.dataset.hxMode); };
  const outside = event => { if (menu && !menu.contains(event.target) && event.target !== handle) closeMenu(); };
  document.addEventListener('mousedown', outside, true);
  refreshToolbar();
  applyWidth(width);
  setMode(storedMode(), { focus: false });

  const api = {
    editor, view,
    get managed() { return managed; },
    get busy() { return busy; },
    flush: () => { flushSource(); return pending; },
    get mode() { return mode; }, setMode, get sourceView() { return source; },
    text: () => { flushSource(); return text(); },
    fileText: () => { flushSource(); return fileText(); },
    selection, applyEdit, replace, loadFile,
    selectedText() { const range = selection(); return range.to > range.from ? text().slice(range.from, range.to) : ''; },
    setEditable(value) { editable = value; editor.setEditable(Boolean(value) && managed, false); refreshToolbar(); },
    convert() { managed = true; editor.setEditable(Boolean(editable), false); refreshToolbar(); onChange(); },
    focus() { editor.commands.focus(); },
    destroy() {
      flushSource(); destroyed = true; closeMenu(); document.removeEventListener('mousedown', outside, true);
      clearTimeout(previewTimer); source?.destroy();
      editor.destroy(); host.classList.remove('hx-host', 'hx-readonly', 'hx-dragging'); host.innerHTML = ''; delete host.dmHtmlEditor;
    },
  };
  host.dmHtmlEditor = api; // Lets hosts and end-to-end tests reach the instance from the DOM.
  return api;
}

window.DMHtmlEditor = { create: createHtmlEditor, model, sanitize, BLOCKS, startDocument: startHtmlDocument };
