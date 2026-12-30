// Standalone document window for HTML notes. Mirrors the Markdown document
// window: autosave, conflicts, quit/sync coordination, details and note AI.
export async function startHtmlDocument({ api, root, note }) {
  const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  // `saved` is the disk text (for conflict checks); `clean` is the editor's own
  // serialization of it, so opening a file never counts as an edit.
  let editor, details, saved = note.content, clean = '', saveTimer, queue = Promise.resolve(), paused = false, frozen = false, loading = false, closing = false;
  const name = note.path.split(/[\\/]/).pop();
  const status = text => { root.querySelector('[data-save-state]').textContent = text; };
  const locked = () => paused || frozen || closing || loading;
  function error(message = '') {
    const banner = root.querySelector('.note-error'); banner.hidden = !message;
    banner.querySelector('span').textContent = message;
  }
  function refreshStatus() {
    const dirty = editor.fileText() !== clean && editor.managed;
    root.querySelector('[data-count]').textContent = `${editor.text().length.toLocaleString()} 字符`;
    document.title = `${dirty || details?.hasDraft() ? '● ' : ''}${name} — DM`;
    status(details?.hasDraft() ? '元数据待保存' : dirty ? '待保存' : '已保存');
  }
  function save() {
    clearTimeout(saveTimer);
    queue = queue.catch(() => {}).then(async () => {
      await editor.flush();
      try {
        details?.flush();
        if (!editor.managed) return; // External pages stay untouched until converted.
        const text = editor.fileText(); if (text === clean) return;
        status('保存中…');
        await api.note.write(text); saved = clean = text; error(); refreshStatus();
      } catch (reason) { status('保存失败'); error(reason.message || '保存失败，请重试或另存为。'); throw reason; }
    });
    return queue;
  }
  const saveQuietly = () => { void save().catch(() => {}); };
  function onChange() {
    if (loading || !editor) return;
    refreshStatus(); details?.onTextChanged();
    clearTimeout(saveTimer); if (!paused && !frozen) saveTimer = setTimeout(saveQuietly, 650);
  }
  function setInert() { root.inert = paused || frozen || closing; editor?.setEditable(!locked()); }
  function showExternal() {
    root.querySelector('.hx-external').hidden = editor.managed;
  }
  async function reload() {
    if (paused || frozen) return;
    if (editor.fileText() !== clean && editor.managed && !confirm('重新读取会丢弃当前未保存内容。建议先另存一份。继续读取磁盘版本？')) return;
    root.inert = true; clearTimeout(saveTimer); await queue.catch(() => {}); loading = true;
    try { const fresh = await api.note.read(); saved = fresh.content; editor.loadFile(fresh.content); clean = editor.managed ? editor.fileText() : null; error(); showExternal(); }
    catch (reason) { error(reason.message); }
    finally { loading = false; setInert(); refreshStatus(); }
  }

  root.className = 'workspace-root note-document';
  window.DMWorkspaceAppearance.create({ root });
  root.style.setProperty('--ws-opacity', '1');
  root.innerHTML = `<main class="note-frame hx-document">
    <header class="note-toolbar"><div class="note-identity" style="${window.DMNoteAppearance.style(note)}"><span class="note-mark" aria-hidden="true">${esc(window.DMNoteAppearance.get(note).emoji) || 'HTML'}</span><div><h1>${esc(name)}</h1></div></div>
      <span class="hx-format-badge" title="HTML 笔记使用块编辑器">HTML 块编辑</span>
      ${api.note.export ? `<details class="hx-export-menu"><summary class="note-button" title="导出后可直接发给他人">导出</summary><div role="menu"><button type="button" role="menuitem" data-export="html">独立 HTML<small>图片内嵌，可直接发送</small></button><button type="button" role="menuitem" data-export="pdf">PDF<small>A4，适合打印和分享</small></button></div></details>` : ''}
      <button type="button" class="note-button" data-tasks>生成任务</button><button type="button" class="note-button" data-save title="⌘/Ctrl+S">保存</button><button type="button" class="note-button" data-copy>另存一份</button>
    </header>
    <div class="note-error" role="alert" hidden><span></span><button type="button" data-reload>重新读取磁盘版本</button><button type="button" data-copy>另存一份</button></div>
    <div class="hx-external" role="status" hidden><span>这个 HTML 文件不是 DM 创建的笔记，当前为只读预览，已隐藏脚本和样式。转换后会按 DM 笔记格式保存，原有脚本、样式和布局不会保留。</span><button type="button" data-convert>转换为可编辑笔记</button></div>
    <div class="note-workarea"><div class="note-body hx-area" style="${window.DMNoteAppearance.style(note)}"><div class="hx-mount"></div></div>${window.DMNoteDetails.markup()}</div>
    <footer class="note-footer"><span class="note-file-path" title="${esc(note.root + '/' + note.path)}" aria-label="文档路径">${esc(note.root + '/' + note.path)}</span><span class="note-save-state" data-save-state role="status">已保存</span><span data-count></span><span class="note-mode-hint">输入 / 选择内容块 · 拖动 ⋮⋮ 调整顺序</span><button type="button" data-workspace>返回笔记库 ↗</button></footer>
  </main>`;
  editor = window.DMHtmlEditor.create(root.querySelector('.hx-mount'), { content: saved, path: note.path,
    onChange, onSave: saveQuietly, resolveImage: src => api.note.image(src),
    importImages: images => api.note.importImages(images),
    onBusy: busy => { root.inert = busy || paused || frozen || closing; if (busy) status('正在导入图片…'); },
    onError: message => { error(message); status('图片导入失败'); },
    ai: api.noteAi?.transform ? { run: request => api.noteAi.transform({ ...request, root: note.root, path: note.path, content: editor.text() }),
      cancel: id => api.noteAi.cancel(id), onChunk: listener => api.noteAi.onChunk(listener) } : null });
  clean = editor.managed ? editor.fileText() : null; showExternal();
  details = window.DMNoteDetails.create({ host: root.querySelector('.note-workarea'), path: note.path, root: note.root,
    getText: () => editor.text(), replaceText: text => editor.replace(text),
    inspect: text => api.note.inspect(text), save, openNote: path => api.note.openLinked(path),
    linkMention: api.note.linkMention ? source => api.note.linkMention(source) : null,
    history: api.noteVersions ? { list: () => api.noteVersions.list({ root: note.root, path: note.path }),
      read: id => api.noteVersions.read({ root: note.root, path: note.path, id }),
      snapshot: reason => api.noteVersions.snapshot({ root: note.root, path: note.path, reason }),
      restore: async raw => {
        await queue.catch(() => {});
        await api.note.write(raw); saved = raw;
        editor.loadFile(raw); clean = editor.managed ? editor.fileText() : null; showExternal(); refreshStatus();
      } } : null,
    onDraft: () => {
      refreshStatus(); clearTimeout(saveTimer);
      if (!paused && !frozen && details?.hasDraft()) saveTimer = setTimeout(saveQuietly, 650);
    }, ai: { api, getSavedText: () => saved, getSelection: () => editor.selection(), applyEdit: edit => editor.applyEdit(edit),
      canEdit: () => editor.managed && !locked() } });
  root.onclick = async event => {
    const button = event.target.closest('button'); if (!button || paused || frozen) return;
    if (button.hasAttribute('data-save')) saveQuietly();
    if (button.hasAttribute('data-convert')) { editor.convert(); showExternal(); }
    if (button.dataset.export) {
      button.closest('details')?.removeAttribute('open');
      try {
        await save(); status(button.dataset.export === 'pdf' ? '正在生成 PDF…' : '正在导出…');
        const result = await api.note.export(button.dataset.export);
        status(result ? `已导出：${result.path}` : '已取消导出');
      } catch (reason) { status('导出失败'); error(reason.message); }
    }
    if (button.hasAttribute('data-tasks')) {
      try {
        const selected = editor.selectedText();
        await save();
        await window.DMNoteTasks.open({ root, text: selected || editor.text(), sourcePath: note.path, selected: Boolean(selected),
          api: api.note.tasks, esc, onProjects: async id => {
            const current = await api.workspace.list();
            if (current.root !== note.root) { error('任务已保存到原笔记库，请在主界面切回该笔记库查看项目。'); return; }
            await api.openProject(id);
          } });
      } catch (reason) { error(reason.message); }
    }
    if (button.hasAttribute('data-reload')) await reload();
    if (button.hasAttribute('data-workspace')) await api.openWorkspace('notes');
    if (button.hasAttribute('data-copy')) {
      try { const result = await api.note.saveCopy(editor.fileText()); if (result) status(`副本已保存：${result.path}`); }
      catch (reason) { error(reason.message); }
    }
  };
  api.note.onDiskChanged(() => error('源文件已在其他位置修改、移动或删除。可重新读取磁盘版本，或先另存当前内容。'));
  api.onInsertCapture?.(async ({ name, bytes, text }) => {
    if (locked() || editor.busy) throw new Error('文档正在保存或同步，请稍后再试。');
    if (!editor.managed) throw new Error('当前 HTML 笔记为只读，请先转换为可编辑笔记。');
    const [image] = await api.note.importImages([{ name: name || 'screenshot.png', bytes }]);
    const base = editor.text();
    editor.applyEdit({ base, from: base.length, to: base.length, insert: window.DMNoteImages.captureMarkdown(image.markdown, text), removed: '' });
    status('已插入截图');
    return { ok: true };
  });
  api.note.onClose(async () => {
    closing = true; setInert();
    try { await save(); await save(); } catch (reason) { closing = false; setInert(); throw reason; }
  });
  api.onBeforeQuit(async phase => {
    if (phase === 'resume') { frozen = false; setInert(); return; }
    frozen = true; setInert();
    if (phase === 'prepare') { await save(); await save(); }
  });
  api.githubSync.onEditor(async ({ phase }) => {
    if (phase === 'flush') { await save(); return; }
    if (phase === 'prepare') {
      paused = true; setInert();
      if (root.querySelector('.ws-note-task-dialog [data-candidate]')) throw new Error('请先完成或关闭任务预览。');
      await save();
    } else {
      try {
        if (editor.fileText() === clean || !editor.managed) {
          const fresh = await api.note.read();
          if (fresh.content !== saved) { loading = true; saved = fresh.content; editor.loadFile(saved); clean = editor.managed ? editor.fileText() : null; loading = false; showExternal(); }
        }
      } catch (reason) { error(reason.message); }
      finally { loading = false; paused = false; setInert(); refreshStatus(); }
    }
  });
  refreshStatus();
  if (editor.managed) editor.focus();
}
