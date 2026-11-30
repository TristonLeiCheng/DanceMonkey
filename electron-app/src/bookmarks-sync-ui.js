(() => {
  const phaseLabels = { local: '跨设备同步', setup: '等待首次同步', disconnected: '同步未连接', syncing: '正在同步…', pending: '有待同步修改', conflict: '有冲突待处理', error: '同步需处理', synced: '书签已同步' };
  const collectionLabels = { tabs: '选项卡', categories: '分类', types: '类型', bookmarks: '书签' };
  const fieldLabels = { name: '名称', order: '顺序', path: '地址', typeId: '类型', tabId: '选项卡', categoryId: '分类', description: '用途', aliases: '别名', tags: '标签', pinned: '置顶', deletedAt: '删除状态', archivedAt: '归档状态', kind: '打开方式', icon: '图标', color: '颜色', record: '删除与编辑' };
  function create(api, { esc, attr, rerender, changed, openSettings }) {
    const sync = api.bookmarksSync;
    let state = null, opened = false, working = false, error = '', notice = '', preview = null, choices = {};
    let repositories = [], repository = '', branch = '', backups = [], confirmation = null;
    let refreshing = false, queued = false, libraryQueued = false;
    const disabled = () => working || state?.busy ? 'disabled' : '';
    const button = (action, label, extra = '') => `<button type="button" data-bms-action="${action}" ${extra}>${label}</button>`;
    const time = value => value ? new Date(value).toLocaleString() : '尚未同步';
    async function load() {
      if (!sync) return;
      try { state = await sync.status(); } catch (cause) { error = cause.message; }
    }
    sync?.onChanged?.(payload => {
      libraryQueued ||= !!payload?.libraryChanged; queued = true;
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        try {
          while (queued) { queued = false; const libraryChanged = libraryQueued; libraryQueued = false; await load(); await changed(libraryChanged); }
        } finally { refreshing = false; }
      })();
    });
    function renderButton() {
      return button('open', `↻ ${esc(phaseLabels[state?.phase] || phaseLabels.local)}`, `class="bm-sync-status ${['error', 'conflict'].includes(state?.phase) ? 'needs-attention' : ''}" aria-label="书签跨设备同步"`);
    }
    function closeModal() {
      if (!opened) return false;
      if (!working) { opened = false; confirmation = null; rerender(); }
      return true;
    }
    const display = (field, value) => field === 'record' ? (value.deletedAt ? '已删除' : '保留：' + value.name) : field === 'deletedAt' || field === 'archivedAt' ? (value ? '是' : '否') : ['tabId', 'categoryId', 'typeId'].includes(field) ? (preview?.names?.[value] || '未分类') : field === 'kind' ? ({ web: '网页', file: '文件', folder: '文件夹' }[value] || value) : typeof value === 'boolean' ? (value ? '是' : '否') : Array.isArray(value) ? value.join('，') : value || '无';
    function renderPreview() {
      if (!preview) return '';
      const unresolved = preview.conflicts.filter(item => !choices[item.key]).length;
      return `<section class="bms-preview"><h3>${preview.firstSync ? '首次合并预览' : '同步预览'}</h3><p>本机更新 ${preview.download.length} 项 · 远端更新 ${preview.upload.length} 项${preview.conflicts.length ? ` · ${preview.conflicts.length} 项冲突` : ' · 无冲突'}</p>
        <details><summary>查看变更明细</summary>${[['本机将更新', preview.download], ['远端将更新', preview.upload]].map(([label, items]) => `<h4>${label}</h4><ul>${items.slice(0, 100).map(item => `<li>${esc(collectionLabels[item.collection])} · ${esc(item.name)}${item.deleted ? '（删除）' : item.added ? '（新增）' : ''}</li>`).join('') || '<li>无变更</li>'}${items.length > 100 ? `<li>另有 ${items.length - 100} 项</li>` : ''}</ul>`).join('')}</details>
        ${preview.notes.length ? `<ul class="bms-notes">${preview.notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul>` : ''}
        ${preview.conflicts.map(item => `<article class="bms-conflict"><h4>${esc(collectionLabels[item.collection])} · ${esc(item.name)}</h4><div class="bms-compare">${[['local', '本机版本'], ['remote', '远端版本']].map(([side, label]) => `<div><strong>${label}</strong>${item.fields.map(field => `<p><span>${esc(fieldLabels[field] || field)}</span>${esc(display(field, field === 'record' ? item[side] : item[side][field]))}</p>`).join('')}</div>`).join('')}</div><label>处理方式<select data-bms-choice="${attr(item.key)}" ${disabled()}><option value="">请选择…</option>${item.options.map(option => `<option value="${option}" ${choices[item.key] === option ? 'selected' : ''}>${{ local: '保留本机冲突内容', remote: '使用远端冲突内容', both: '保留两个版本' }[option]}</option>`).join('')}</select></label></article>`).join('')}
        ${preview.conflicts.length ? `<p>不同字段的修改会自动合并；这里只选择发生冲突的内容。剩余 ${unresolved} 项未选择。</p>` : ''}
        ${button('apply', working ? '正在保存…' : '确认并同步', `class="module-primary" ${disabled()} ${unresolved ? 'disabled' : ''}`)}</section>`;
    }
    function renderModal() {
      if (!opened) return '';
      let content;
      if (!sync) content = '<p>请在桌面应用中连接 GitHub 私有仓库，启用跨设备书签同步。</p>';
      else if (confirmation) content = `<section><h3>${confirmation.kind === 'unbind' ? '断开书签同步？' : '恢复此书签备份？'}</h3><p>${confirmation.kind === 'unbind' ? '本机和远端书签都会保留，自动同步将关闭。重新连接时需要再次预览合并。' : '当前书签会先备份，再恢复到所选版本。自动同步将关闭，之后可手动预览并同步恢复结果。'}</p><div class="bms-actions">${button('confirm', '确认', disabled())}${button('cancel-confirm', '返回', disabled())}</div></section>`;
      else content = `${!state?.connected ? `<section class="bms-connect"><h3>让书签跟随你的设备</h3><p>使用 GitHub 私有仓库同步选项卡、分类、类型和网页书签。在其他设备连接同一仓库，即可合并书签。</p>${button('settings', '连接 GitHub', 'class="module-primary"')}</section>` : ''}
        ${state?.binding ? `<div class="bms-destination"><strong>${esc(state.binding.owner)}/${esc(state.binding.repo)}</strong><span>${esc(state.binding.branch)}</span></div><p>最近同步：${esc(time(state.lastSyncedAt))}${state.initialized ? ` · 待同步 ${state.pendingCount} 项` : ''}</p>
        <div class="bms-actions">${button('preview', state.initialized ? '预览与处理冲突' : '预览首次合并', `${disabled()} ${!state.connected ? 'disabled' : ''}`)}${state.initialized ? button('sync', '立即同步', `class="module-primary" ${disabled()} ${!state.connected ? 'disabled' : ''}`) : ''}${button('unbind', '断开仓库', disabled())}</div>
        <label class="bms-auto"><input type="checkbox" data-bms-auto ${state.auto ? 'checked' : ''} ${disabled()} ${!state.initialized ? 'disabled' : ''}> 自动同步（修改后同步，每 3 分钟检查远端）</label>${!state.initialized ? '<p>首次合并需手动确认，完成后可开启自动同步。</p>' : ''}
        ${state.recoveryPending ? '<p class="bms-notes">上次同步尚未完全结束。重新预览会检查远端结果，并保留本机后续修改。</p>' : ''}` : state?.connected ? `<section><p>已连接 ${esc(state.login)}。请选择已有的私有仓库和分支。</p><label>私有仓库<select data-bms-repository ${disabled()}><option value="">选择仓库…</option>${repositories.map(item => `<option value="${attr(item.fullName)}" ${repository === item.fullName ? 'selected' : ''}>${esc(item.fullName)}</option>`).join('')}</select></label><label>分支<input data-bms-branch value="${attr(branch)}" placeholder="main" ${disabled()}></label><div class="bms-actions">${button('repositories', '刷新仓库列表', disabled())}${button('configure', '连接此仓库', `class="module-primary" ${disabled()} ${!repository || !branch.trim() ? 'disabled' : ''}`)}</div><p>与笔记同步使用同一 GitHub 授权；书签可选择独立仓库。</p></section>` : ''}
        ${renderPreview()}<details class="bms-backups"><summary>本机备份与恢复</summary><p>合并替换本地数据前自动备份，保留最近 30 份。</p><div class="bms-actions">${button('backups', '查看备份', disabled())}${button('open-backup', '打开备份目录', disabled())}</div>${backups.map(item => `<div class="bms-backup-row"><span>${esc(time(item.createdAt))}</span>${button('restore', '恢复…', `data-backup="${attr(item.id)}" ${disabled()}`)}</div>`).join('')}</details>
        <p class="bms-privacy">文件和文件夹只同步名称与分类；本机路径、访问记录留在各自设备。账号密码独立加密保存在本机，不参与书签同步。</p>`;
      return `<div class="module-modal-backdrop bm-backdrop"><section class="module-modal bm-modal bms-modal" data-bms-modal role="dialog" aria-modal="true" aria-labelledby="bms-title"><h2 id="bms-title">书签跨设备同步</h2>${content}${error || state?.error ? `<div class="module-error" role="alert">${esc(error || state.error)}</div>` : ''}${notice ? `<p role="status">${esc(notice)}</p>` : ''}<div class="module-modal-actions">${button('close', '关闭', working ? 'disabled' : '')}</div></section></div>`;
    }
    async function operation(fn) {
      if (working) return;
      working = true; error = ''; notice = ''; rerender();
      try { await fn(); }
      catch (cause) { error = cause.message || '操作失败，请重试'; }
      finally { working = false; await load(); rerender(); }
    }
    async function loadRepositories() {
      const result = await api.githubSync.repositories();
      if (!result.success) throw Error(result.error || '读取私有仓库失败');
      repositories = result.repositories;
      if (!repositories.some(item => item.fullName === repository)) { repository = repositories[0]?.fullName || ''; branch = repositories[0]?.defaultBranch || ''; }
      if (!repositories.length) notice = '未发现可用私有仓库，请在 GitHub 连接设置中检查仓库授权。';
    }
    async function handleClick(event, setSection) {
      const target = event.target.closest('[data-bms-action]');
      if (!target?.dataset.bmsAction) return false;
      event.preventDefault(); event.stopPropagation();
      const action = target.dataset.bmsAction;
      if (action === 'close') { closeModal(); return true; }
      if (working) return true;
      if (action === 'settings') { opened = false; await openSettings(setSection); return true; }
      if (action === 'cancel-confirm') { confirmation = null; rerender(); return true; }
      if (action === 'unbind' || action === 'restore') { confirmation = { kind: action, id: target.dataset.backup }; rerender(); return true; }
      await operation(async () => {
        if (action === 'open') { opened = true; await load(); if (state?.connected && !state.binding) await loadRepositories(); }
        else if (action === 'repositories') await loadRepositories();
        else if (action === 'configure') {
          const selected = repositories.find(item => item.fullName === repository);
          if (!selected) throw Error('请选择私有仓库');
          await sync.configure({ owner: selected.owner, repo: selected.repo, branch }); preview = null; notice = '已连接，预览后即可开始首次同步。';
        } else if (action === 'preview') { preview = await sync.preview(); choices = {}; }
        else if (action === 'apply') { await sync.apply({ id: preview.id, choices }); preview = null; notice = '书签同步完成'; await changed(true); }
        else if (action === 'sync') {
          const result = await sync.sync(); preview = null;
          if (result.phase === 'conflict') { preview = await sync.preview(); choices = {}; notice = '请选择冲突处理方式'; }
          else notice = '书签同步完成';
          await changed(true);
        } else if (action === 'backups') { backups = await sync.backups(); if (!backups.length) notice = '还没有同步备份。'; }
        else if (action === 'open-backup') await sync.openBackup();
        else if (action === 'confirm') {
          if (confirmation.kind === 'unbind') { await sync.unbind(); notice = '已断开同步，书签已保留'; }
          else { await sync.restore(confirmation.id); await changed(true); notice = '已恢复备份，自动同步已关闭'; }
          confirmation = null; preview = null; choices = {};
        }
      });
      return true;
    }
    function bind(scope) {
      const modal = scope.querySelector('[data-bms-modal]');
      if (!modal) return;
      const repositorySelect = modal.querySelector('[data-bms-repository]');
      if (repositorySelect) repositorySelect.onchange = () => { repository = repositorySelect.value; branch = repositories.find(item => item.fullName === repository)?.defaultBranch || ''; rerender(); };
      const branchInput = modal.querySelector('[data-bms-branch]');
      if (branchInput) branchInput.oninput = () => {
        branch = branchInput.value;
        const save = modal.querySelector('[data-bms-action="configure"]'); if (save) save.disabled = !repository || !branch.trim() || working;
      };
      const auto = modal.querySelector('[data-bms-auto]');
      if (auto) auto.onchange = () => operation(async () => { await sync.setAuto(auto.checked); });
      for (const select of modal.querySelectorAll('[data-bms-choice]')) select.onchange = () => {
        const key = select.dataset.bmsChoice; choices[key] = select.value; rerender();
        document.querySelector(`[data-bms-choice="${key}"]`)?.focus();
      };
      modal.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeModal(); }
        if (event.key === 'Tab') {
          const controls = [...modal.querySelectorAll('input, select, button, summary')].filter(node => !node.disabled && node.getClientRects().length);
          if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
          else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
        }
      };
      if (!modal.contains(document.activeElement)) modal.querySelector('button:not(:disabled)')?.focus();
    }
    return { load, renderButton, renderModal, closeModal, handleClick, bind, isOpen: () => opened };
  }
  window.DMBookmarksSyncUI = { create };
})();
