import model from './note-details-model.js';
import { create as createNoteAi, prefill as prefillAi } from './note-ai.mjs';
export { model };

const drafts = new Map(), tabs = new Map();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const canonical = text => text.replace(/\r\n/g, '\n');
const icons = {
  metadata: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  links: '<path d="m10 13 4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"/>',
  ai: '<path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6Z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
};

/** Line diff (LCS) for the history view; null when too large to compare. */
export function lineDiff(before, after) {
  const a = before.split('\n'), b = after.split('\n');
  if (a.length * b.length > 4e6) return null;
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const rows = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { rows.push([' ', a[i]]); i++; j++; }
    else if (j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])) { rows.push(['+', b[j]]); j++; }
    else { rows.push(['-', a[i]]); i++; }
  }
  return rows;
}
/** Opens a tab (and optionally an AI draft) the next time this note's details are created. */
export function prepare(root, path, { tab, draft } = {}) {
  if (tab) tabs.set(`${root}\0${path}`, tab);
  if (draft) prefillAi(root, path, draft);
}
export function markup() {
  return `<aside class="note-details-panel" id="note-details-panel" aria-label="文档详情" hidden></aside>
    <nav class="note-details-rail" aria-label="文档侧栏">${[['metadata', '信息', '文档信息与元数据'], ['links', '双链', '双链信息'], ['ai', 'AI', '笔记 AI 助手'], ['history', '历史', '历史版本']].map(([tab, label, title]) =>
      `<button type="button" data-details-tab="${tab}" aria-label="${title}" title="${title}" aria-controls="note-details-panel" aria-expanded="false"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[tab]}</svg><span>${label}</span></button>`).join('')}</nav>`;
}

export function create({ host, path, root, getText, replaceText, inspect, save, openNote, linkMention = null, ai = {}, history = null, onDraft = () => {} }) {
  const panel = host.querySelector('.note-details-panel'), rail = host.querySelector('.note-details-rail');
  const id = `${root}\0${path}`;
  const initial = model.splitMetadata(getText());
  let draft = drafts.get(id);
  if (!draft?.dirty) draft = { base: canonical(initial.yaml), yaml: canonical(initial.yaml), dirty: false };
  drafts.set(id, draft);
  let tab = tabs.get(id) || '', data, disposed = false, request = 0, saving = false, stale = false;
  const assistant = createNoteAi({ root, path, getText, save, openNote, flush, ...ai });
  const message = text => { const element = panel.querySelector('.note-details-message'); if (element) element.textContent = text; };
  const date = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '未知';
  function renderMetadata() {
    panel.querySelector('.note-details-content').innerHTML = `<dl class="note-details-facts">
      <div><dt>文件</dt><dd title="${esc(path)}">${esc(path)}</dd></div><div><dt>创建</dt><dd>${date(data?.createdAt)}</dd></div><div><dt>更新</dt><dd>${date(data?.updatedAt)}</dd></div>
      <div><dt>字数</dt><dd data-details-count>${getText().length.toLocaleString()} 字符</dd></div></dl>
      <form class="note-metadata-form"><label for="note-metadata-yaml">文档元数据 <small>YAML</small></label>
        <p>字段保存在 Markdown 文件头部，格式正确时自动保存。可填写标题、标签、别名或自定义属性。</p>
        <textarea id="note-metadata-yaml" data-details-yaml aria-label="文档元数据 YAML" spellcheck="false" placeholder='title: "笔记标题"&#10;tags: []&#10;aliases: []'>${esc(draft.yaml)}</textarea>
        <div class="note-details-form-tools"><button type="button" data-details-template>插入常用字段</button><button type="button" data-details-reload>重新载入</button></div>
        <button type="submit" class="note-details-save" ${saving ? 'disabled' : ''}>${saving ? '保存中…' : '保存元数据'}</button><span class="note-details-draft-state">${draft.dirty ? '待保存' : '已与正文同步'}</span></form>`;
    const form = panel.querySelector('form'), input = form.querySelector('textarea');
    input.oninput = () => {
      draft.yaml = input.value; draft.dirty = canonical(draft.yaml) !== draft.base;
      form.querySelector('.note-details-draft-state').textContent = draft.dirty ? '待保存' : '已与正文同步';
      message(''); onDraft();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving) return;
      saving = true; form.querySelector('[type="submit"]').disabled = true;
      try { flush(); await save(); if (!disposed) { await refresh(); message('元数据已保存'); } }
      catch (error) { if (!disposed) message(error.message || '元数据保存失败'); }
      finally {
        saving = false;
        const button = panel.querySelector('[type="submit"]'); if (button) { button.disabled = false; button.textContent = '保存元数据'; }
      }
    };
  }
  const linkRows = (items, incoming = false) => items.length ? items.map(item => {
    const resolved = incoming || item.status === 'resolved';
    return `<button type="button" class="note-details-link" ${resolved ? `data-details-path="${esc(item.path)}"` : 'disabled'}><strong>${esc(item.title || item.label || item.target)}</strong><small>${esc(item.path || item.target)}</small><span>${resolved ? (item.count > 1 ? `${item.count} 处引用` : '打开笔记 ↗') : item.status === 'ambiguous' ? '存在同名笔记，请使用完整路径' : '目标笔记尚未创建'}</span></button>`;
  }).join('') : '<p class="note-details-empty">暂无关联笔记</p>';
  let linking = '';
  const mentionRows = ({ items, total }) => items.length ? items.map(item => `<div class="note-mention">
      <button type="button" class="note-details-link" data-details-path="${esc(item.path)}"><strong>${esc(item.title)}</strong><small>${esc(item.path)}</small>
        <span class="note-mention-snippet">${esc(item.snippet.before)}<mark>${esc(item.snippet.match)}</mark>${esc(item.snippet.after)}</span>
        <span>${item.count} 处提及</span></button>
      ${linkMention ? `<button type="button" class="note-mention-link" data-mention-link="${esc(item.path)}" ${linking ? 'disabled' : ''} aria-label="在 ${esc(item.title)} 中添加指向本篇的链接">${linking === item.path ? '添加中…' : '添加链接'}</button>` : ''}
    </div>`).join('') + (total > items.length ? `<p class="note-details-help">另有 ${total - items.length} 篇未显示。</p>` : '')
    : '<p class="note-details-empty">没有发现未链接的提及</p>';
  async function addMentionLink(source) {
    if (linking || !linkMention) return;
    linking = source; renderLinks();
    try {
      flush(); await save();
      const result = await linkMention(source);
      if (disposed) return;
      linking = '';
      await refresh();
      message(`已在「${source.split('/').at(-1).replace(/\.(md|html)$/i, '')}」中添加 ${result.link}`);
    } catch (error) { if (!disposed) { linking = ''; renderLinks(); message(error.message || '添加链接失败'); } }
  }
  function renderLinks() {
    panel.querySelector('.note-details-content').innerHTML = `<p class="note-details-help">支持 [[笔记名]]、[[路径|显示名]] 和 Markdown 笔记链接。</p>
      <section><h3>引用当前笔记 <span>${data?.incoming.length ?? '…'}</span></h3>${data ? linkRows(data.incoming, true) : '<p class="note-details-empty">正在查找引用…</p>'}</section>
      <section><h3>当前笔记引用 <span>${data?.outgoing.length ?? '…'}</span></h3>${data ? linkRows(data.outgoing) : ''}</section>
      ${data?.mentions ? `<section class="note-mentions"><h3>未链接的提及 <span>${data.mentions.total}</span></h3>
        <p class="note-details-help">这些笔记提到了本篇的名称、标题或别名，但还没有链接。${linkMention ? '「添加链接」会把第一处提及改为 [[链接]]，修改前自动保存历史版本。' : ''}</p>
        ${mentionRows(data.mentions)}</section>` : ''}
      ${data?.omitted || data?.unreadable ? `<p class="note-details-help">${data.omitted} 篇笔记超出扫描范围，${data.unreadable} 篇暂时无法读取；上方为当前可读取的结果。</p>` : ''}`;
  }
  // ---------- History ----------
  let versions = null, chosen = null, compare = null, restoring = false;
  const when = time => new Date(time).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  async function loadVersions() {
    if (!history) return;
    try { versions = await history.list(); if (!disposed && tab === 'history') renderHistory(); }
    catch (error) { if (!disposed) message(error.message || '历史版本暂时无法读取'); }
  }
  function renderDiff() {
    if (!compare) return chosen ? '<p class="note-details-empty">正在读取…</p>' : '<p class="note-details-empty">选择一个版本查看与当前内容的差异。</p>';
    const rows = lineDiff(compare.readable, getText());
    if (!rows) return '<p class="note-details-help">内容较长，无法逐行对比。可直接恢复后查看。</p>';
    if (!rows.some(([kind]) => kind !== ' ')) return '<p class="note-details-empty">与当前内容相同。</p>';
    // Show changes with two lines of context; long unchanged runs collapse.
    const keep = rows.map((row, index) => row[0] !== ' ' || rows.slice(Math.max(0, index - 2), index + 3).some(([kind]) => kind !== ' '));
    let html = '', skipped = 0;
    rows.forEach(([kind, line], index) => {
      if (!keep[index]) { skipped++; return; }
      if (skipped) { html += `<div class="note-diff-gap">… ${skipped} 行未变 …</div>`; skipped = 0; }
      html += `<div class="note-diff-line ${kind === '+' ? 'added' : kind === '-' ? 'removed' : ''}"><span>${kind === ' ' ? '' : kind}</span>${esc(line) || '&nbsp;'}</div>`;
    });
    if (skipped) html += `<div class="note-diff-gap">… ${skipped} 行未变 …</div>`;
    return `<p class="note-details-help"><span class="note-diff-legend removed">− 该版本</span> <span class="note-diff-legend added">+ 当前</span></p><div class="note-diff">${html}</div>`;
  }
  function renderHistory() {
    const content = panel.querySelector('.note-details-content'); if (!content) return;
    content.innerHTML = `<p class="note-details-help">编辑时最多每 10 分钟自动保存一个历史版本，AI 写入和恢复前也会保存。仅存于本机，最多保留 60 个。</p>
      ${!versions ? '<p class="note-details-empty">正在读取历史版本…</p>' : !versions.length ? '<p class="note-details-empty">还没有历史版本。继续编辑后会自动保存。</p>' :
        `<div class="note-version-list" role="listbox" aria-label="历史版本">${versions.map(item => `<button type="button" role="option" aria-selected="${chosen === item.id}" data-version="${esc(item.id)}"><strong>${when(item.time)}</strong><small>${esc(item.reason)} · ${(item.size / 1024).toFixed(1)} KB</small></button>`).join('')}</div>`}
      ${chosen ? `<div class="note-version-actions"><button type="button" data-version-restore ${restoring || !compare ? 'disabled' : ''}>${restoring ? '恢复中…' : '恢复此版本'}</button></div>${renderDiff()}` : ''}`;
  }
  async function chooseVersion(id) {
    chosen = id; compare = null; renderHistory();
    try { const value = await history.read(id); if (!disposed && chosen === id) { compare = value; renderHistory(); } }
    catch (error) { if (!disposed) message(error.message); }
  }
  async function restoreVersion() {
    if (!compare || restoring || !confirm('恢复到这个版本？当前内容会先保存为一个历史版本，可以随时再恢复回来。')) return;
    restoring = true; renderHistory();
    try {
      flush(); await save();
      await history.snapshot('恢复前');
      await history.restore(compare.content);
      message('已恢复，原内容已保存为“恢复前”版本。');
      chosen = null; compare = null; await loadVersions();
    } catch (error) { if (!disposed) message(error.message || '恢复失败'); }
    finally { restoring = false; if (!disposed && tab === 'history') renderHistory(); }
  }

  function render() {
    assistant.unmount();
    panel.hidden = !tab;
    panel.classList.toggle('note-details-ai', tab === 'ai');
    rail.querySelectorAll('[data-details-tab]').forEach(button => button.setAttribute('aria-expanded', String(button.dataset.detailsTab === tab)));
    if (!tab) return;
    const title = tab === 'metadata' ? '文档信息' : tab === 'ai' ? '笔记 AI 助手' : tab === 'history' ? '历史版本' : '双链信息';
    panel.setAttribute('aria-label', title);
    panel.innerHTML = `<header><h2>${title}</h2>${tab !== 'ai' ? '<button type="button" data-details-refresh aria-label="刷新文档信息" title="刷新">↻</button>' : ''}<button type="button" data-details-close aria-label="收起文档详情" title="收起">×</button></header><div class="note-details-message" role="status"></div><div class="note-details-content"></div>`;
    if (tab === 'metadata') renderMetadata(); else if (tab === 'ai') assistant.mount(panel.querySelector('.note-details-content'));
    else if (tab === 'history') { if (!history) panel.querySelector('.note-details-content').innerHTML = '<p class="note-details-empty">当前环境不支持历史版本。</p>'; else { renderHistory(); void loadVersions(); } }
    else renderLinks();
  }
  function setTab(next) { tab = next; tabs.set(id, tab); render(); }
  async function refresh() {
    const current = ++request;
    try {
      const result = await inspect(getText());
      if (disposed || request !== current) return;
      data = result; stale = false;
      if (tab === 'links') renderLinks();
      else if (tab === 'metadata') {
        const values = panel.querySelectorAll('.note-details-facts dd');
        if (values.length) { values[1].textContent = date(data.createdAt); values[2].textContent = date(data.updatedAt); }
      }
      message('');
    } catch (error) { if (!disposed && request === current) message(error.message || '文档信息暂时无法读取，请刷新重试'); }
  }
  function flush() {
    if (!draft.dirty) return;
    try {
      const current = getText(), parts = model.splitMetadata(current);
      if (canonical(parts.yaml) !== draft.base) throw new Error('元数据已在正文中更改。请重新载入元数据后编辑，以免覆盖新的字段。');
      const next = model.replaceMetadata(current, draft.yaml);
      draft.base = canonical(model.splitMetadata(next).yaml); draft.yaml = draft.base; draft.dirty = false;
      replaceText(next); onDraft();
      const state = panel.querySelector('.note-details-draft-state'); if (state) state.textContent = '已与正文同步';
    } catch (error) { if (!disposed) { if (tab !== 'metadata') setTab('metadata'); message(error.message); } throw error; }
  }
  rail.onclick = event => {
    const button = event.target.closest('[data-details-tab]'); if (!button) return;
    event.stopPropagation(); setTab(tab === button.dataset.detailsTab ? '' : button.dataset.detailsTab);
    if (tab) { panel.querySelector('header button')?.focus(); if (tab !== 'ai' && tab !== 'history') void refresh(); }
  };
  panel.onclick = async event => {
    event.stopPropagation();
    if (event.target.closest('[data-details-close]')) { const previous = tab; setTab(''); rail.querySelector(`[data-details-tab="${previous}"]`)?.focus(); return; }
    if (event.target.closest('[data-details-refresh]')) { if (tab === 'history') void loadVersions(); else void refresh(); return; }
    const version = event.target.closest('[data-version]');
    if (version) { void chooseVersion(version.dataset.version); return; }
    if (event.target.closest('[data-version-restore]')) { void restoreVersion(); return; }
    if (event.target.closest('[data-details-reload]')) {
      const parts = model.splitMetadata(getText()); draft.base = canonical(parts.yaml); draft.yaml = draft.base; draft.dirty = false;
      renderMetadata(); message('已重新载入当前正文的元数据'); onDraft(); return;
    }
    if (event.target.closest('[data-details-template]')) {
      if (draft.yaml.trim()) { message('已有元数据，请直接编辑字段；常用字段只插入到空白区域。'); return; }
      const input = panel.querySelector('textarea'); input.value = `title: ${JSON.stringify(path.split('/').at(-1).replace(/\.(md|html)$/i, ''))}\ntags: []\naliases: []`;
      input.dispatchEvent(new Event('input')); input.focus(); return;
    }
    const mention = event.target.closest('[data-mention-link]');
    if (mention) { void addMentionLink(mention.dataset.mentionLink); return; }
    const link = event.target.closest('[data-details-path]');
    if (link) { try { await save(); if (!disposed) await openNote(link.dataset.detailsPath); } catch (error) { if (!disposed) message(error.message); } }
  };
  panel.onkeydown = event => {
    if (event.key === 'Escape') { event.stopPropagation(); const previous = tab; setTab(''); rail.querySelector(`[data-details-tab="${previous}"]`)?.focus(); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault(); event.stopPropagation(); void save().then(() => message('已保存'), error => message(error.message));
    }
  };
  render(); if (tab && tab !== 'ai' && tab !== 'history') void refresh();
  return { flush, refresh, hasDraft: () => draft.dirty,
    onTextChanged() {
      if (disposed) return;
      const parts = model.splitMetadata(getText());
      if (!draft.dirty && canonical(parts.yaml) !== draft.base) {
        draft.base = canonical(parts.yaml); draft.yaml = draft.base;
        const input = panel.querySelector('[data-details-yaml]'); if (input) input.value = draft.yaml;
      }
      const count = panel.querySelector('[data-details-count]'); if (count) count.textContent = `${getText().length.toLocaleString()} 字符`;
      if (tab === 'links' && !stale) { stale = true; message('正文已变化，点击刷新更新双链'); }
    },
    destroy() { disposed = true; request++; assistant.destroy(); rail.onclick = null; panel.onclick = null; panel.onkeydown = null; if (!draft.dirty) drafts.delete(id); },
  };
}
