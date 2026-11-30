(() => {
  function create(api, { esc, attr, rerender, createSync, openSyncSettings }) {
    const model = window.DMBookmarks;
    const quick = window.DMQuickAccess;
    let library = null, view = 'tab', tabId = '', categoryId = '', query = '', typeId = '', sort = 'manual';
    let selected = new Set(), dialog = null, busy = false, error = '', notice = '', undoRevision = null;
    let dragging = null, importQueue = [], focusTarget = null;
    let externalUpdate = false;
    const credentialsUI = window.DMBookmarkCredentialsUI?.create(api, { esc, attr, rerender, onClose: () => {
      if (externalUpdate) { externalUpdate = false; void loadLibrary().then(rerender); }
    } });
    const syncUI = window.DMBookmarksSyncUI?.create(api, { esc, attr, rerender, openSettings: openSyncSettings,
      changed: async libraryChanged => {
        if (dialog || busy || credentialsUI?.isOpen()) { externalUpdate ||= libraryChanged; return; }
        if (libraryChanged) await loadLibrary();
        if (syncUI?.isOpen() || document.querySelector('[data-bm-page]')) rerender();
      },
    });
    const rows = key => model.ordered(model.active(library?.[key] || []));
    const typeOf = item => rows('types').find(type => type.id === item.typeId);
    const itemById = id => library?.bookmarks.find(item => item.id === id) || library?.detected?.find(item => item.id === id);
    const button = (action, label, id = '', extra = '') => `<button type="button" data-bm-action="${action}" data-id="${attr(id)}" ${extra}>${label}</button>`;
    const options = (items, value, empty) => `${empty == null ? '' : `<option value="">${esc(empty)}</option>`}${items.map(item => `<option value="${attr(item.id)}" ${item.id === value ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}`;
    const plain = value => Array.isArray(value) ? value.join('，') : value || '';
    const activeBookmarks = () => library.bookmarks.filter(item => !item.deletedAt && !item.archivedAt);
    function accept(state) {
      library = state;
      if (!rows('tabs').some(tab => tab.id === tabId)) { tabId = rows('tabs')[0]?.id || ''; categoryId = ''; }
      if (!tabId && view === 'tab') view = 'inbox';
      if (categoryId && categoryId !== '__none' && !rows('categories').some(category => category.id === categoryId && category.tabId === tabId)) categoryId = '';
      selected = new Set([...selected].filter(id => library.bookmarks.some(item => item.id === id)));
      if (undoRevision !== library.revision) undoRevision = null;
    }
    async function loadLibrary() {
      try { accept(await api.bookmarks.load()); error = ''; }
      catch (cause) { error = cause.message || '无法读取书签库'; }
    }
    async function load() { await Promise.all([loadLibrary(), syncUI?.load()]); }
    function showDialog(next) {
      focusTarget = document.activeElement?.dataset?.bmAction;
      dialog = next; error = ''; rerender();
    }
    function closeModal() {
      if (credentialsUI?.closeModal()) { if (externalUpdate) { externalUpdate = false; void loadLibrary().then(rerender); } return true; }
      if (syncUI?.closeModal()) return true;
      if (!dialog) return false;
      if (busy) return true;
      dialog = null; importQueue = []; error = ''; rerender();
      if (externalUpdate) { externalUpdate = false; void loadLibrary().then(rerender); }
      if (focusTarget) document.querySelector(`[data-bm-action="${focusTarget}"]`)?.focus();
      return true;
    }
    async function mutate(command, message = '已保存', close = false) {
      if (busy) return false;
      busy = true; error = '';
      try {
        accept(await api.bookmarks.change({ ...command, expectedRevision: library.revision }));
        undoRevision = library.revision; notice = message; selected.clear();
        if (close) dialog = null;
        return true;
      } catch (cause) {
        // Refresh stale state while keeping the user's editor draft intact.
        try { accept(await api.bookmarks.load()); } catch {}
        error = cause.message || '保存失败，请重试';
        return false;
      } finally { busy = false; rerender(); }
    }
    function locationLabel(item) {
      const tab = rows('tabs').find(tab => tab.id === item.tabId);
      const category = rows('categories').find(category => category.id === item.categoryId);
      return [tab?.name || '收件箱', category?.name].filter(Boolean).join(' / ');
    }
    function visibleItems() {
      if (!library) return [];
      let items;
      if (view === 'device') items = library.detected || [];
      else if (view === 'trash') items = library.bookmarks.filter(item => item.deletedAt);
      else if (view === 'archive') items = library.bookmarks.filter(item => !item.deletedAt && item.archivedAt);
      else {
        items = activeBookmarks();
        if (!query.trim()) {
          if (view === 'inbox') items = items.filter(item => !item.tabId);
          if (view === 'pinned') items = items.filter(item => item.pinned);
          if (view === 'tab') items = items.filter(item => item.tabId === tabId && (!categoryId || (categoryId === '__none' ? !item.categoryId : item.categoryId === categoryId)));
        }
      }
      items = items.filter(item => !typeId || item.typeId === typeId).map(item => ({ ...item, group: locationLabel(item), typeName: typeOf(item)?.name }));
      // Each saved record remains available for management, including copies in different categories.
      return quick.filterLinks(items, { query, sort, deduplicate: false });
    }
    function dropAttrs(tab, category) { return `data-bm-drop="location" data-tab="${attr(tab || '')}" data-category="${attr(category || '')}"`; }
    function card(item) {
      const type = typeOf(item) || { name: '本机文件夹', icon: '▣', color: '#8b6b42', kind: 'folder' };
      const inactive = item.archivedAt || item.deletedAt;
      return `<article class="quick-card bm-card ${selected.has(item.id) ? 'is-selected' : ''}" data-bm-card="${attr(item.id)}" ${!item.detected && !inactive ? `draggable="true" data-bm-drag="bookmarks" data-id="${attr(item.id)}"` : ''}>
        ${!item.detected && !inactive ? `<span class="bm-drag-handle" draggable="false" data-bm-drag="bookmarks" data-id="${attr(item.id)}" title="拖动以排序或分类" aria-hidden="true">⠿</span>` : ''}
        ${!item.detected ? `<label class="bm-check"><input type="checkbox" data-bm-select="${attr(item.id)}" aria-label="选择 ${attr(item.name)}" ${selected.has(item.id) ? 'checked' : ''}></label>` : ''}
        <button type="button" class="quick-main quick-open" data-bm-action="${inactive || !item.path ? 'edit' : 'open'}" data-id="${attr(item.id)}" title="${attr(item.path)}" aria-label="${!item.path ? '关联本机路径' : inactive ? '查看' : '打开'} ${attr(item.name)}">
          <span class="quick-icon bm-type-icon" style="color:${attr(type.color)}" aria-hidden="true">${esc(type.icon)}</span><span class="quick-text"><strong>${esc(item.name)}</strong><small>${esc(item.path ? quick.subtitle(item) : '点击关联本机路径')}</small><span class="quick-meta">${esc(type.name)} · ${esc(item.detected ? '仅此设备' : locationLabel(item))}</span></span>
        </button>
        ${!item.detected && !inactive ? button('pin', item.pinned ? '★ 已置顶' : '☆ 置顶', item.id, `class="quick-pin" aria-pressed="${!!item.pinned}"`) : `<span class="bm-card-state">${item.detected ? '本机入口' : item.deletedAt ? '已删除' : '已归档'}</span>`}
        <details class="quick-more"><summary aria-label="${attr(item.name)} 的更多操作">•••</summary><div class="quick-menu">
          <span class="quick-menu-path" title="${attr(item.path)}">${esc(item.path)}</span>
          ${button('copy', '复制地址', item.id)}
          ${!item.detected && !item.deletedAt ? button('credentials', '账号与密码', item.id) : ''}
          ${item.detected ? button('collect', '收藏到收件箱', item.id) : inactive ? button('restore', '恢复书签', item.id) : `${button('edit', '编辑书签', item.id)}${button('move', '移动到…', item.id)}${sort === 'manual' && !query ? button('earlier', '向前移动', item.id) + button('later', '向后移动', item.id) : ''}${button('archive', '归档', item.id)}`}
          ${type.kind === 'folder' && !inactive && api.folderSync?.createFromLink ? button('sync', '创建文件夹同步', item.id) : ''}
          ${!item.detected && !item.deletedAt ? button('delete', '移入回收站', item.id, 'class="bm-danger"') : ''}
        </div></details>
      </article>`;
    }
    function render() {
      if (!library) return `<section class="module-page bm-page"><h1>书签</h1><div class="module-error" role="alert">${esc(error || '正在读取书签…')}</div>${button('refresh', '重新加载')}</section>`;
      const tabs = rows('tabs'), categories = rows('categories').filter(category => category.tabId === tabId);
      const items = visibleItems(), all = activeBookmarks();
      const groupMode = view === 'tab' && !categoryId && !query && !typeId;
      const groups = groupMode ? [{ id: '', name: '未分类' }, ...categories].map(category => ({ ...category, items: items.filter(item => (item.categoryId || '') === category.id) })).filter(group => group.id || group.items.length || !categories.length) : [{ id: categoryId === '__none' ? '' : categoryId, name: '', items }];
      const count = predicate => all.filter(predicate).length;
      const titles = { inbox: '收件箱', all: '全部书签', pinned: '置顶书签', archive: '归档', trash: '回收站', device: '本机入口', tab: tabs.find(tab => tab.id === tabId)?.name || '书签' };
      const heading = query ? (['archive', 'trash', 'device'].includes(view) ? `${titles[view]}中的搜索结果` : '全部书签中的搜索结果') : categoryId === '__none' ? '未分类' : categories.find(category => category.id === categoryId)?.name || titles[view];
      const nav = (key, label, n, extra = '') => button('view', `${esc(label)}<span>${n}</span>`, key, `class="bm-nav-item ${view === key ? 'active' : ''}" ${extra} ${view === key ? 'aria-current="page"' : ''}`);
      return `<section class="module-page bm-page" data-bm-page>
        <div class="module-heading"><div><h1>书签</h1><p>收藏、分类，让常用入口随手可得</p></div><div class="bm-heading-actions">${syncUI?.renderButton() || ''}${button('manage-types', '管理类型')}${button('add', '＋ 添加书签', '', 'class="module-primary"')}</div></div>
        <nav class="bm-tabs" aria-label="书签选项卡">${tabs.map(tab => `<div class="bm-tab ${view === 'tab' && tabId === tab.id ? 'active' : ''}" draggable="true" data-bm-drag="tabs" data-id="${attr(tab.id)}" ${dropAttrs(tab.id, '')}>${button('tab', esc(tab.name), tab.id, view === 'tab' && tabId === tab.id ? 'aria-current="page"' : '')}<span class="bm-drag-handle" draggable="false" data-bm-drag="tabs" data-id="${attr(tab.id)}" title="拖动选项卡排序" aria-hidden="true">⠿</span></div>`).join('')}${button('add-tab', '＋', '', 'aria-label="新建选项卡"')}${button('manage-tabs', '管理', '', 'class="bm-tab-manage"')}</nav>
        <div class="bm-layout"><aside class="bm-sidebar" aria-label="书签分类">
          ${nav('inbox', '收件箱', count(item => !item.tabId), dropAttrs('', ''))}${nav('all', '全部书签', all.length)}${nav('pinned', '置顶', count(item => item.pinned))}
          <div class="bm-categories">${view === 'tab' && tabId ? `<div class="bm-sidebar-heading"><span>${esc(tabs.find(tab => tab.id === tabId)?.name)}</span>${button('manage-categories', '管理', '', 'aria-label="管理当前选项卡分类"')}</div>${button('category', `全部分类<span>${count(item => item.tabId === tabId)}</span>`, '', `class="bm-nav-item ${!categoryId ? 'active' : ''}" ${dropAttrs(tabId, '')}`)}${button('category', `未分类<span>${count(item => item.tabId === tabId && !item.categoryId)}</span>`, '__none', `class="bm-nav-item ${categoryId === '__none' ? 'active' : ''}" ${dropAttrs(tabId, '')}`)}${categories.map(category => button('category', `${esc(category.name)}<span class="bm-category-end">${count(item => item.categoryId === category.id)}<span class="bm-drag-handle" draggable="false" data-bm-drag="categories" data-id="${attr(category.id)}" title="拖动分类排序" aria-hidden="true">⠿</span></span>`, category.id, `class="bm-nav-item ${categoryId === category.id ? 'active' : ''}" draggable="true" data-bm-drag="categories" ${dropAttrs(tabId, category.id)}`)).join('')}${button('add-category', '＋ 新建分类', '', 'class="bm-add-category"')}` : ''}
          </div><div class="bm-sidebar-bottom">${nav('archive', '归档', library.bookmarks.filter(item => item.archivedAt && !item.deletedAt).length, 'data-bm-drop="archive"')}${nav('trash', '回收站', library.bookmarks.filter(item => item.deletedAt).length)}${nav('device', '本机入口', (library.detected || []).length)}</div>
        </aside><div class="bm-content">
          <div class="bm-toolbar"><input class="bm-search" type="search" value="${attr(query)}" placeholder="${['archive', 'trash', 'device'].includes(view) ? '搜索当前列表' : '搜索全部书签：名称、用途、别名、标签'}" aria-label="搜索书签"><select data-bm-filter aria-label="按书签类型筛选">${options(rows('types'), typeId, '全部类型')}</select><select data-bm-sort aria-label="书签排序">${[['manual', '手动排序'], ['pinned', '置顶优先'], ['recent', '最近打开'], ['clicks', '访问次数'], ['name', '名称排序']].map(([key, name]) => `<option value="${key}" ${sort === key ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
          <div class="bm-list-heading"><h2>${esc(heading)} <span>${items.length}</span></h2>${view === 'device' ? button('refresh', '刷新本机入口') : button('select-all', selected.size ? '取消选择' : '全选当前结果')}</div>
          ${selected.size ? `<div class="bm-selection" role="toolbar" aria-label="批量整理"><strong>已选 ${selected.size} 项</strong>${['archive', 'trash'].includes(view) ? button('restore', '恢复') : button('move', '移动到…') + button('archive', '归档')}${view !== 'trash' ? button('delete', '移入回收站') : ''}${button('clear-selection', '取消')}</div>` : ''}
          <div class="bm-feedback" role="status" aria-live="polite">${esc(notice)} ${undoRevision === library.revision ? button('undo', '撤销') : ''}</div>
          ${error ? `<div class="module-error" role="alert">${esc(error)}</div>` : ''}
          <div class="bm-groups" ${view === 'inbox' ? dropAttrs('', '') : view === 'tab' ? dropAttrs(tabId, categoryId === '__none' ? '' : categoryId) : ''}>
          ${groups.map(group => `<section class="bm-group" ${view === 'tab' ? dropAttrs(tabId, group.id) : ''}>${group.name ? `<h3>${esc(group.name)} <span>${group.items.length}</span></h3>` : ''}<div class="quick-grid">${group.items.map(card).join('')}${!group.items.length ? `<div class="bm-empty">${query || typeId ? '没有找到匹配的书签，试试其他关键词或类型。' : view === 'archive' ? '暂时不用的书签可以归档，之后随时恢复。' : view === 'trash' ? '回收站为空。删除的书签可以在这里恢复。' : view === 'device' ? '未发现本机入口，可刷新重新探测。' : '拖入网址或文件，或添加一个书签。'}</div>` : ''}</div></section>`).join('')}</div>
          <p class="bm-help">${view === 'device' ? '本机路径不会随书签库迁移，可单独收藏后整理。' : '拖动 ⠿ 手柄可排序或移动到分类、选项卡；也可通过更多菜单整理。'}</p>
        </div></div></section>`;
    }
    function field(label, name, value, extra = '') { return `<label>${label}<input name="${name}" value="${attr(plain(value))}" ${extra}></label>`; }
    function locationFields(draft) {
      return `<div class="bm-form-row"><label>选项卡<select name="tabId">${options(rows('tabs'), draft.tabId, '收件箱')}</select></label><label>分类<select name="categoryId" ${!draft.tabId ? 'disabled' : ''}>${options(rows('categories').filter(category => category.tabId === draft.tabId), draft.categoryId, '未分类')}</select></label></div>`;
    }
    function renderModal() {
      const credentialsModal = credentialsUI?.renderModal(); if (credentialsModal) return credentialsModal;
      const syncModal = syncUI?.renderModal(); if (syncModal) return syncModal;
      if (!dialog || !library) return '';
      let title = '', content = '', submit = true;
      const draft = dialog.draft || {};
      if (dialog.kind === 'bookmark') {
        title = dialog.id ? '编辑书签' : '添加书签';
        const type = rows('types').find(type => type.id === draft.typeId);
        content = `${field('名称', 'name', draft.name, 'required maxlength="200"')}
          <label>类型<select name="typeId">${options(rows('types'), draft.typeId)}</select></label>
          <label>${type?.kind === 'web' ? '网址' : '本机路径（仅此设备）'}<div class="bm-path-input"><input name="path" value="${attr(draft.path || '')}" ${dialog.id && !itemById(dialog.id)?.path && type?.kind !== 'web' ? '' : 'required'} placeholder="${type?.kind === 'web' ? 'https://' : '选择文件或填写绝对路径'}">${type?.kind !== 'web' && api.bookmarks.browse ? button('browse', '选择…') : ''}</div></label>
          ${locationFields(draft)}${field('用途说明', 'description', draft.description, 'placeholder="这个入口用来做什么"')}${field('搜索别名', 'aliases', draft.aliases, 'placeholder="如：报销，费用申请（逗号分隔）"')}${field('标签', 'tags', draft.tags, 'placeholder="多个标签以逗号分隔"')}
          ${importQueue.length ? `<p>还有 ${importQueue.length} 项待添加；取消将跳过剩余项。</p>` : ''}`;
      } else if (dialog.kind === 'move') {
        title = `移动 ${dialog.ids.length} 个书签`; content = `${locationFields(draft)}<p>书签会移到目标分类末尾，可继续拖动调整顺序。</p>`;
      } else if (dialog.kind === 'entity') {
        title = `${dialog.id ? '编辑' : '新建'}${{ tabs: '选项卡', categories: '分类', types: '书签类型' }[dialog.collection]}`;
        content = field('名称', 'name', draft.name, 'required maxlength="80"');
        if (dialog.collection === 'categories') content += `<label>所属选项卡<select name="tabId">${options(rows('tabs'), draft.tabId)}</select></label>`;
        if (dialog.collection === 'types') content += `<div class="bm-form-row"><label>打开方式<select name="kind" ${draft.builtin ? 'disabled' : ''}>${Object.entries(model.kinds).map(([kind, label]) => `<option value="${kind}" ${kind === draft.kind ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${field('图标', 'icon', draft.icon || '◎', 'maxlength="8"')}${field('颜色', 'color', draft.color || '#8b6b42', 'type="color"')}</div><p>类型用于区分入口，并决定打开网页、文件还是文件夹。</p>`;
      } else if (dialog.kind === 'manage') {
        submit = false;
        title = `管理${{ tabs: '选项卡', categories: '分类', types: '书签类型' }[dialog.collection]}`;
        const items = rows(dialog.collection).filter(item => dialog.collection !== 'categories' || item.tabId === tabId);
        content = `<div class="bm-manage-list">${items.map((item, index) => `<div class="bm-manage-row"><span>${esc(item.icon || '')} ${esc(item.name)}${item.builtin ? ' · 基础' : ''}</span><div>${dialog.collection !== 'types' ? `${button('entity-up', '↑', item.id, `aria-label="上移 ${attr(item.name)}" ${index === 0 ? 'disabled' : ''}`)}${button('entity-down', '↓', item.id, `aria-label="下移 ${attr(item.name)}" ${index === items.length - 1 ? 'disabled' : ''}`)}` : ''}${button('entity-edit', '编辑', item.id, `aria-label="编辑 ${attr(item.name)}"`)}${!item.builtin ? button('entity-delete', '删除', item.id, `aria-label="删除 ${attr(item.name)}"`) : ''}</div></div>`).join('') || '<p>还没有创建分类。</p>'}</div>${button('entity-add', '＋ 新建')}`;
      } else if (dialog.kind === 'confirm-delete') {
        title = `删除「${dialog.name}」？`;
        content = `<p>${{ tabs: '选项卡和其中的分类将被删除，书签会保留并移入收件箱。', categories: '分类将被删除，其中的书签会保留在当前选项卡的「未分类」中。', types: '类型将被删除，已有书签会改用相同打开方式的基础类型。' }[dialog.collection]}</p><p>完成后可点击撤销。</p>`;
      }
      return `<div class="module-modal-backdrop bm-backdrop"><form class="module-modal bm-modal" data-bm-form role="dialog" aria-modal="true" aria-labelledby="bm-dialog-title"><h2 id="bm-dialog-title">${esc(title)}</h2><fieldset ${busy ? 'disabled' : ''}>${content}</fieldset>${error ? `<div class="module-error" role="alert">${esc(error)}</div>` : ''}<div class="module-modal-actions">${button('close', submit ? '取消' : '完成', '', busy ? 'disabled' : '')}${submit ? `<button type="submit" class="module-primary" ${busy ? 'disabled' : ''}>${busy ? '保存中…' : dialog.kind === 'confirm-delete' ? '确认删除' : '保存'}</button>` : ''}</div></form></div>`;
    }
    function bookmarkDraft(item = {}) {
      const web = rows('types').find(type => type.kind === 'web');
      return { typeId: web?.id, tabId: '', categoryId: '', ...item, aliases: plain(item.aliases), tags: plain(item.tags) };
    }
    function entityDialog(collection, id = '') {
      const item = rows(collection).find(item => item.id === id);
      showDialog({ kind: 'entity', collection, id, draft: { tabId, kind: 'web', ...item } });
    }
    async function saveForm(form) {
      if (!dialog || busy || !form.reportValidity()) return;
      const values = { ...dialog.draft, ...Object.fromEntries(new FormData(form)) };
      dialog.draft = values;
      if (dialog.kind === 'bookmark') {
        if (await mutate({ action: 'save-bookmark', id: dialog.id, values }, '书签已保存', true)) {
          if (importQueue.length) showDialog({ kind: 'bookmark', draft: bookmarkDraft(importQueue.shift()) });
        }
      } else if (dialog.kind === 'move') await mutate({ action: 'move', ids: dialog.ids, values }, '书签已移动', true);
      else if (dialog.kind === 'entity') await mutate({ action: `save-${{ tabs: 'tab', categories: 'category', types: 'type' }[dialog.collection]}`, id: dialog.id, values }, '已保存', true);
      else if (dialog.kind === 'confirm-delete') await mutate({ action: `delete-${{ tabs: 'tab', categories: 'category', types: 'type' }[dialog.collection]}`, id: dialog.id }, '已删除，书签已保留', true);
    }
    async function moveStep(id, direction) {
      const item = itemById(id);
      const siblings = model.ordered(activeBookmarks().filter(row => row.tabId === item.tabId && row.categoryId === item.categoryId));
      const index = siblings.findIndex(row => row.id === id), next = index + direction;
      if (next < 0 || next >= siblings.length) return;
      await mutate({ action: 'move', id, values: { tabId: item.tabId, categoryId: item.categoryId }, beforeId: siblings[direction < 0 ? next : next + 1]?.id }, '顺序已调整');
    }
    async function handleClick(event, setSection) {
      if (await credentialsUI?.handleClick(event)) return true;
      if (await syncUI?.handleClick(event, setSection)) return true;
      const target = event.target.closest('[data-bm-action]');
      if (!target) return false;
      event.preventDefault(); event.stopPropagation();
      if (busy) return true;
      const { bmAction: action, id } = target.dataset;
      try {
        if (action === 'close') { closeModal(); return true; }
        if (action === 'credentials') { const item = itemById(id); if (!item || item.deletedAt) throw Error('请先恢复书签，再管理账号密码'); await credentialsUI?.open(item); return true; }
        if (action === 'refresh') { await api.quickAccess.refresh(); await load(); notice = '已刷新'; }
        else if (action === 'tab' || action === 'view' || action === 'category') {
          if (action === 'tab') { view = 'tab'; tabId = id; categoryId = ''; }
          if (action === 'view') { view = id; categoryId = ''; }
          if (action === 'category') { view = 'tab'; categoryId = id; }
          selected.clear(); query = ''; error = '';
        } else if (action === 'add') { showDialog({ kind: 'bookmark', draft: bookmarkDraft() }); return true; }
        else if (action === 'edit' || action === 'collect') {
          const item = itemById(id);
          if (!item) throw Error('书签不存在');
          if (item.deletedAt || item.archivedAt) { notice = '请先恢复书签，再编辑或打开。'; }
          else { showDialog({ kind: 'bookmark', id: action === 'edit' ? id : '', draft: bookmarkDraft(action === 'collect' ? { name: item.name, path: item.path, typeId: rows('types').find(type => type.kind === 'folder').id } : item) }); return true; }
        } else if (action === 'open') { await api.quickAccess.open(id); await load(); }
        else if (action === 'copy') { await navigator.clipboard.writeText(itemById(id).path); notice = '地址已复制'; }
        else if (action === 'sync') { await createSync(id, setSection); return true; }
        else if (['archive', 'restore', 'delete', 'pin'].includes(action)) await mutate({ action, ids: id ? [id] : [...selected] }, { archive: '已归档，可在归档中恢复', restore: '书签已恢复', delete: '已移入回收站', pin: '置顶状态已更新' }[action]);
        else if (action === 'move') { showDialog({ kind: 'move', ids: id ? [id] : [...selected], draft: { tabId: view === 'tab' ? tabId : '', categoryId: '' } }); return true; }
        else if (action === 'earlier' || action === 'later') await moveStep(id, action === 'earlier' ? -1 : 1);
        else if (action === 'select-all') selected = selected.size ? new Set() : new Set(visibleItems().filter(item => !item.detected).map(item => item.id));
        else if (action === 'clear-selection') selected.clear();
        else if (action === 'undo') { accept(await api.bookmarks.undo(undoRevision)); notice = '已撤销上一步操作'; selected.clear(); }
        else if (action.startsWith('manage-')) { showDialog({ kind: 'manage', collection: action.slice(7) }); return true; }
        else if (action === 'add-tab' || action === 'add-category') { entityDialog(action === 'add-tab' ? 'tabs' : 'categories'); return true; }
        else if (action === 'entity-add' || action === 'entity-edit') { entityDialog(dialog.collection, action === 'entity-edit' ? id : ''); return true; }
        else if (action === 'entity-delete') { showDialog({ kind: 'confirm-delete', collection: dialog.collection, id, name: rows(dialog.collection).find(item => item.id === id).name }); return true; }
        else if (action === 'entity-up' || action === 'entity-down') {
          const collection = dialog.collection, items = rows(collection).filter(item => collection !== 'categories' || item.tabId === tabId);
          const index = items.findIndex(item => item.id === id);
          await mutate({ action: 'reorder', collection, id, beforeId: items[action === 'entity-up' ? index - 1 : index + 2]?.id }, '顺序已调整');
        } else if (action === 'browse') {
          const chosen = await api.bookmarks.browse(rows('types').find(type => type.id === dialog.draft.typeId)?.kind);
          if (chosen) { dialog.draft.path = chosen; dialog.draft.name ||= chosen.replace(/[\\/]+$/, '').split(/[\\/]/).pop(); }
        }
        rerender();
      } catch (cause) { error = cause.message || '操作失败'; rerender(); }
      return true;
    }
    async function importDrop(transfer, location) {
      const drafts = [];
      const files = [...transfer.files];
      if (files.length) {
        if (!api.bookmarks.pathForFile) throw Error('请在桌面应用中拖入本地文件');
        for (const file of files) {
          const path = api.bookmarks.pathForFile(file);
          const kind = await api.bookmarks.pathKind(path);
          drafts.push({ ...location, path, name: file.name, typeId: rows('types').find(type => type.builtin && type.kind === kind).id });
        }
      } else {
        const text = transfer.getData('text/uri-list') || transfer.getData('text/plain');
        for (const line of text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))) {
          let url;
          try { url = new URL(line); } catch { continue; }
          if (!['http:', 'https:'].includes(url.protocol)) continue;
          drafts.push({ ...location, path: url.href, name: url.hostname });
        }
      }
      if (!drafts.length) throw Error('请拖入完整的 HTTP/HTTPS 网址或本地文件');
      importQueue = drafts.slice(1);
      showDialog({ kind: 'bookmark', draft: bookmarkDraft(drafts[0]) });
    }
    function bind(scope) {
      credentialsUI?.bind(scope);
      syncUI?.bind(scope);
      const page = scope.querySelector('[data-bm-page]');
      const form = scope.querySelector('[data-bm-form]');
      if (form) {
        form.onsubmit = event => { event.preventDefault(); void saveForm(form); };
        form.oninput = () => { if (dialog) dialog.draft = { ...dialog.draft, ...Object.fromEntries(new FormData(form)) }; };
        form.onchange = event => {
          form.oninput();
          if (event.target.name === 'tabId') { dialog.draft.categoryId = ''; rerender(); document.querySelector('[data-bm-form] [name="tabId"]')?.focus(); }
          if (event.target.name === 'typeId') { rerender(); document.querySelector('[data-bm-form] [name="typeId"]')?.focus(); }
        };
        form.onkeydown = event => {
          if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); closeModal(); }
          if (event.key === 'Tab') {
            const controls = [...form.querySelectorAll('input, select, button')].filter(node => !node.disabled && node.getClientRects().length);
            if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
            else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
          }
        };
        (form.querySelector('input[required]') || form.querySelector('button'))?.focus();
      }
      if (!page) return;
      const search = page.querySelector('.bm-search');
      search.oninput = () => {
        const position = search.selectionStart;
        query = search.value; selected.clear(); rerender();
        const next = document.querySelector('.bm-search'); next?.focus(); next?.setSelectionRange(position, position);
      };
      page.querySelector('[data-bm-filter]').onchange = event => { typeId = event.target.value; selected.clear(); rerender(); };
      page.querySelector('[data-bm-sort]').onchange = event => { sort = event.target.value; rerender(); };
      for (const checkbox of page.querySelectorAll('[data-bm-select]')) checkbox.onchange = () => {
        const id = checkbox.dataset.bmSelect;
        if (checkbox.checked) selected.add(id); else selected.delete(id);
        rerender(); document.querySelector(`[data-bm-select="${id}"]`)?.focus();
      };
      page.ondragstart = event => {
        const source = event.target.closest('[data-bm-drag]');
        if (!source || event.target.closest('input, summary')) { event.preventDefault(); return; }
        dragging = { collection: source.dataset.bmDrag, id: source.dataset.id };
        if (dragging.collection === 'bookmarks') dragging.ids = selected.has(dragging.id) ? [...selected] : [dragging.id];
        event.dataTransfer.setData('application/x-dm-bookmark', JSON.stringify(dragging));
        event.dataTransfer.effectAllowed = 'move'; source.classList.add('is-dragging');
      };
      page.ondragover = event => {
        if (!dragging && ![...event.dataTransfer.types].some(type => ['Files', 'text/uri-list', 'text/plain'].includes(type))) return;
        event.preventDefault(); event.dataTransfer.dropEffect = dragging ? 'move' : 'copy';
        const target = event.target.closest('[data-bm-card], [data-bm-drop]');
        for (const node of page.querySelectorAll('.bm-drop-target')) if (node !== target) node.classList.remove('bm-drop-target');
        target?.classList.add('bm-drop-target');

      };
      page.ondragend = () => { dragging = null; for (const node of page.querySelectorAll('.is-dragging, .bm-drop-target')) node.classList.remove('is-dragging', 'bm-drop-target'); };
      page.ondrop = async event => {
        event.preventDefault(); event.stopPropagation();
        const drag = dragging; dragging = null;
        const target = event.target.closest('[data-bm-drop]');
        const cardTarget = event.target.closest('[data-bm-card]');
        try {
          if (busy || dialog) return;
          if (drag?.collection === 'tabs' || drag?.collection === 'categories') {
            const anchor = event.target.closest(`[data-bm-drag="${drag.collection}"]`);
            if (anchor && anchor.dataset.id !== drag.id) await mutate({ action: 'reorder', collection: drag.collection, id: drag.id, beforeId: anchor.dataset.id }, '顺序已调整');
          } else if (target?.dataset.bmDrop === 'archive' && drag) await mutate({ action: 'archive', ids: drag.ids }, '已归档，可随时恢复');
          else {
            const cardItem = itemById(cardTarget?.dataset.bmCard);
            const location = cardItem && !cardItem.detected ? { tabId: cardItem.tabId, categoryId: cardItem.categoryId } : target?.dataset.bmDrop === 'location' ? { tabId: target.dataset.tab || null, categoryId: target.dataset.category || null } : { tabId: null, categoryId: null };
            if (drag) {
              if (cardItem?.deletedAt || cardItem?.archivedAt || cardItem?.detected) return;
              if (drag.ids.includes(cardItem?.id)) return;
              if (cardItem && (query || sort !== 'manual')) throw Error('请清空搜索并选择手动排序，再调整卡片顺序；也可拖到左侧分类。');
              if (!target && !cardItem) return;
              await mutate({ action: 'move', ids: drag.ids, values: location, beforeId: cardItem?.id }, '书签已移动');
            } else await importDrop(event.dataTransfer, location);
          }
        } catch (cause) { error = cause.message; }
        finally { rerender(); }
      };
      // Pointer handles also work in embedded webviews whose HTML drag sessions
      // are unavailable. Native HTML drops remain available for external files.
      for (const handle of page.querySelectorAll('.bm-drag-handle')) {
        let start = null, moved = false;
        handle.onpointerdown = event => {
          if (event.button !== 0 || busy || dialog) return;
          event.preventDefault();
          start = { x: event.clientX, y: event.clientY }; moved = false;
          handle.setPointerCapture(event.pointerId);
        };
        handle.onpointermove = event => {
          if (!start) return;
          if (!moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
          moved = true;
          dragging = { collection: handle.dataset.bmDrag, id: handle.dataset.id };
          if (dragging.collection === 'bookmarks') dragging.ids = selected.has(handle.dataset.id) ? [...selected] : [handle.dataset.id];
          const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-bm-card], [data-bm-drop]');
          for (const node of page.querySelectorAll('.bm-drop-target')) if (node !== target) node.classList.remove('bm-drop-target');
          target?.classList.add('bm-drop-target');
        };
        handle.onpointerup = event => {
          if (!start) return;
          start = null;
          handle.releasePointerCapture(event.pointerId);
          const target = document.elementFromPoint(event.clientX, event.clientY);
          if (moved && target && page.contains(target)) void page.ondrop({ target, preventDefault() {}, stopPropagation() {} });
          else page.ondragend();
          moved = false;
        };
        handle.onclick = event => { event.preventDefault(); event.stopPropagation(); };
        handle.onpointercancel = () => { start = null; moved = false; page.ondragend(); };
      }
    }
    return { load, render, renderModal, handleClick, bind, closeModal, deactivate: () => credentialsUI?.deactivate() };
  }
  window.DMBookmarksUI = { create };
})();
