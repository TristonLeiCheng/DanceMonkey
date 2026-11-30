(function (root, factory) {
  const model = factory(typeof module === 'object' && module.exports ? require('./quick-access-model') : root.DMQuickAccess);
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.DMBookmarks = model;
})(typeof window === 'undefined' ? globalThis : window, function (quick) {
  const kinds = { web: '网页', file: '文件', folder: '文件夹' };
  const copy = value => JSON.parse(JSON.stringify(value));
  const active = rows => rows.filter(row => !row.deletedAt);
  const ordered = rows => [...rows].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  function migrate(legacy, defaults, uuid, now) {
    const stamp = { createdAt: now, updatedAt: now, revision: 1, deletedAt: null };
    const types = Object.entries(kinds).map(([kind, name], order) => ({ ...stamp, id: uuid(), name, kind, icon: ['◎', '▤', '▣'][order], color: '#8b6b42', builtin: true, order }));
    const work = { ...stamp, id: uuid(), name: '工作', order: 0 };
    const categories = [];
    const groups = new Map();
    const bookmarks = quick.enrichLinks(legacy, defaults).filter(item => !item.detected).map((item, order) => {
      const group = String(item.group || '').trim();
      if (group && !groups.has(group)) {
        const category = { ...stamp, id: uuid(), tabId: work.id, name: group, order: categories.length };
        categories.push(category);
        groups.set(group, category.id);
      }
      const kind = /^https?:\/\//i.test(item.path) ? 'web' : 'folder';
      return { ...item, ...stamp, id: uuid(), legacyId: item.id || `custom-${order}`, name: String(item.name || '未命名书签'),
        path: String(item.path || ''), typeId: types.find(type => type.kind === kind).id,
        tabId: work.id, categoryId: groups.get(group) || null, order, archivedAt: null,
        aliases: quick.normalizeAliases(item.aliases), tags: quick.normalizeAliases(item.tags),
        pinned: Boolean(item.pinned), clickCount: Number(item.clickCount) || 0, lastClicked: item.lastClicked || null };
    });
    return { version: 1, revision: 1, updatedAt: now, tabs: [work], categories, types, bookmarks };
  }

  function validate(state) {
    if (state?.version !== 1 || !Number.isSafeInteger(state.revision)) throw Error('书签库版本无效，请恢复备份或更新应用');
    const ids = new Set();
    for (const key of ['tabs', 'categories', 'types', 'bookmarks']) {
      if (!Array.isArray(state[key])) throw Error('书签库结构损坏');
      for (const item of state[key]) {
        if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.name !== 'string' || !Number.isFinite(item.order)) throw Error('书签库包含无效或重复记录');
        ids.add(item.id);
      }
    }
    const tabIds = new Set(active(state.tabs).map(item => item.id));
    const categoryMap = new Map(active(state.categories).map(item => [item.id, item]));
    const typeIds = new Set(active(state.types).map(item => item.id));
    for (const category of active(state.categories)) if (!tabIds.has(category.tabId)) throw Error('分类所属选项卡不存在');
    for (const type of active(state.types)) if (!kinds[type.kind]) throw Error('书签打开方式无效');
    for (const item of state.bookmarks) {
      if (!typeIds.has(item.typeId) || (item.tabId && !tabIds.has(item.tabId)) ||
          (item.categoryId && categoryMap.get(item.categoryId)?.tabId !== item.tabId)) throw Error('书签分类或类型引用无效');
      if (typeof item.path !== 'string') throw Error('书签地址无效');
    }
    return state;
  }

  function change(original, command, uuid, now) {
    validate(original);
    if (command.expectedRevision != null && command.expectedRevision !== original.revision) throw Error('书签已在其他窗口更新，请刷新后重试');
    const state = copy(original);
    const values = command.values || {};
    const touch = item => Object.assign(item, { revision: (item.revision || 0) + 1, updatedAt: now });
    const find = (collection, id) => {
      const item = state[collection].find(item => item.id === id && !item.deletedAt);
      if (!item) throw Error('项目已不存在，请刷新后重试');
      return item;
    };
    const destination = (tabId, categoryId) => {
      if (tabId) find('tabs', tabId);
      if (categoryId && find('categories', categoryId).tabId !== tabId) throw Error('分类不属于所选选项卡');
      return { tabId: tabId || null, categoryId: categoryId || null };
    };
    const name = value => {
      const result = String(value || '').trim();
      if (!result) throw Error('请填写名称');
      return result;
    };
    const create = (collection, data) => {
      const item = { id: uuid(), createdAt: now, updatedAt: now, revision: 1, deletedAt: null, order: state[collection].length, ...data };
      state[collection].push(item);
      return item;
    };
    const selected = () => {
      const ids = [...new Set(command.ids || [command.id])];
      if (!ids.length) throw Error('请先选择书签');
      return ids.map(id => {
        const item = state.bookmarks.find(item => item.id === id);
        if (!item || (item.deletedAt && command.action !== 'restore')) throw Error('书签已不存在，请刷新后重试');
        return item;
      });
    };
    switch (command.action) {
      case 'save-tab':
      case 'save-category':
      case 'save-type': {
        const collection = { 'save-tab': 'tabs', 'save-category': 'categories', 'save-type': 'types' }[command.action];
        const existing = command.id ? find(collection, command.id) : null;
        const data = { name: name(values.name) };
        if (collection === 'categories') data.tabId = find('tabs', values.tabId || existing?.tabId).id;
        if (collection === 'types') {
          data.kind = existing?.builtin ? existing.kind : values.kind || existing?.kind || 'web';
          if (!kinds[data.kind]) throw Error('请选择有效的打开方式');
          if (existing && data.kind !== existing.kind && state.bookmarks.some(item => item.typeId === existing.id)) throw Error('该类型已被书签使用，请新建另一种打开方式的类型');
          data.icon = String(values.icon || existing?.icon || '◎').slice(0, 8);
          data.color = /^#[\da-f]{6}$/i.test(values.color || '') ? values.color : existing?.color || '#8b6b42';
        }
        if (active(state[collection]).some(item => item.id !== existing?.id && item.name === data.name && (collection !== 'categories' || item.tabId === data.tabId))) throw Error('同名项目已存在');
        if (existing) {
          if (collection === 'categories' && existing.tabId !== data.tabId) {
            for (const item of state.bookmarks.filter(item => item.categoryId === existing.id)) { item.tabId = data.tabId; touch(item); }
          }
          Object.assign(existing, data); touch(existing);
        }
        else create(collection, data);
        break;
      }
      case 'save-bookmark': {
        const existing = command.id ? find('bookmarks', command.id) : null;
        const type = find('types', values.typeId || existing?.typeId || active(state.types).find(type => type.kind === 'web').id);
        const target = String(values.path ?? existing?.path ?? '').trim();
        const unbound = existing && !existing.path && type.kind !== 'web' && type.id === existing.typeId && !target;
        if (!target && !unbound) throw Error('请填写网址或文件路径');
        if (type.kind === 'web') {
          let url;
          try { url = new URL(target); } catch { throw Error('请输入完整的 http:// 或 https:// 网址'); }
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('网页地址须使用 HTTP/HTTPS，账号密码请从地址中移除');
        } else if (!unbound && !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(target)) throw Error('请选择文件或填写绝对路径');
        const location = destination(values.tabId === undefined ? existing?.tabId : values.tabId, values.categoryId === undefined ? existing?.categoryId : values.categoryId);
        const data = { ...location, name: name(values.name ?? existing?.name), path: target, typeId: type.id,
          description: String(values.description ?? existing?.description ?? '').trim(),
          aliases: quick.normalizeAliases(values.aliases ?? existing?.aliases), tags: quick.normalizeAliases(values.tags ?? existing?.tags) };
        if (existing) { Object.assign(existing, data); touch(existing); }
        else create('bookmarks', { ...data, pinned: false, clickCount: 0, lastClicked: null, archivedAt: null });
        break;
      }
      case 'move': {
        const items = ordered(selected());
        if (items.some(item => item.archivedAt)) throw Error('请先恢复归档书签，再进行移动');
        const location = destination(values.tabId, values.categoryId);
        const siblings = ordered(active(state.bookmarks).filter(item => !items.includes(item) && !item.archivedAt && item.tabId === location.tabId && item.categoryId === location.categoryId));
        let index = command.beforeId ? siblings.findIndex(item => item.id === command.beforeId) : siblings.length;
        if (index < 0) throw Error('排序目标已改变，请刷新后重试');
        siblings.splice(index, 0, ...items);
        siblings.forEach((item, order) => { Object.assign(item, location, { order }); touch(item); });
        break;
      }
      case 'archive':
      case 'delete':
      case 'restore':
      case 'pin':
      case 'visit':
        for (const item of selected()) {
          if (command.action === 'archive') item.archivedAt = now;
          if (command.action === 'delete') item.deletedAt = now;
          if (command.action === 'restore') { item.archivedAt = null; item.deletedAt = null; }
          if (command.action === 'pin') item.pinned = !item.pinned;
          if (command.action === 'visit') { item.clickCount = (item.clickCount || 0) + 1; item.lastClicked = now; }
          touch(item);
        }
        break;
      case 'delete-tab':
      case 'delete-category':
      case 'delete-type': {
        const collection = { 'delete-tab': 'tabs', 'delete-category': 'categories', 'delete-type': 'types' }[command.action];
        const item = find(collection, command.id);
        if (item.builtin) throw Error('基础类型用于打开书签，请保留');
        if (collection === 'tabs') {
          for (const category of active(state.categories).filter(category => category.tabId === item.id)) { category.deletedAt = now; touch(category); }
          for (const bookmark of state.bookmarks.filter(bookmark => bookmark.tabId === item.id)) { bookmark.tabId = null; bookmark.categoryId = null; touch(bookmark); }
        }
        if (collection === 'categories') for (const bookmark of state.bookmarks.filter(bookmark => bookmark.categoryId === item.id)) { bookmark.categoryId = null; touch(bookmark); }
        if (collection === 'types') for (const bookmark of state.bookmarks.filter(bookmark => bookmark.typeId === item.id)) { bookmark.typeId = active(state.types).find(type => type.builtin && type.kind === item.kind).id; touch(bookmark); }
        item.deletedAt = now;
        touch(item);
        break;
      }
      case 'reorder': {
        if (!['tabs', 'categories'].includes(command.collection)) throw Error('排序对象无效');
        const item = find(command.collection, command.id);
        const siblings = ordered(active(state[command.collection]).filter(row => command.collection === 'tabs' || row.tabId === item.tabId)).filter(row => row.id !== item.id);
        const index = command.beforeId ? siblings.findIndex(row => row.id === command.beforeId) : siblings.length;
        if (index < 0) throw Error('排序目标无效');
        siblings.splice(index, 0, item);
        siblings.forEach((row, order) => { row.order = order; touch(row); });
        break;
      }
      default: throw Error('书签操作无效');
    }
    state.revision++;
    state.updatedAt = now;
    return validate(state);
  }

  function entries(state, { includeArchived = false } = {}) {
    return state.bookmarks.filter(item => !item.deletedAt && (includeArchived || !item.archivedAt)).map(item => {
      const type = state.types.find(type => type.id === item.typeId);
      return { ...item, category: type.kind === 'web' ? 'web' : 'local', group: state.categories.find(category => category.id === item.categoryId)?.name || '', detected: false };
    });
  }

  // Both browser previews and Electron use the same transactional model.
  function createStore({ read, write, uuid, now = () => new Date().toISOString() }) {
    let undo = null;
    return {
      load: () => copy(validate(read())),
      change(command) {
        const previous = copy(read());
        const next = change(previous, command, uuid, now());
        write(next);
        if (command.action !== 'visit') undo = { previous, revision: next.revision };
        return copy(next);
      },
      undo(expectedRevision) {
        const current = read();
        if (!undo || current.revision !== undo.revision || current.revision !== expectedRevision) throw Error('后续操作已发生，请使用移动或恢复功能调整');
        const previous = copy(undo.previous);
        // Retain deletion records for creations undone before a future synchronization.
        for (const key of ['tabs', 'categories', 'types', 'bookmarks']) {
          for (const row of current[key]) if (!previous[key].some(item => item.id === row.id)) previous[key].push({ ...row, deletedAt: now() });
        }
        previous.revision = current.revision + 1;
        previous.updatedAt = now();
        for (const key of ['tabs', 'categories', 'types', 'bookmarks']) for (const row of previous[key]) {
          row.updatedAt = previous.updatedAt;
          row.revision = Math.max(row.revision, current[key].find(item => item.id === row.id)?.revision || 0) + 1;
        }
        // Undone creations can reference other tombstones. Remove those links from deleted bookmarks.
        for (const row of previous.bookmarks.filter(item => item.deletedAt)) {
          if (!active(previous.tabs).some(tab => tab.id === row.tabId)) { row.tabId = null; row.categoryId = null; }
          if (!active(previous.categories).some(category => category.id === row.categoryId)) row.categoryId = null;
        }
        write(validate(previous));
        undo = null;
        return copy(previous);
      },
    };
  }

  function browserApi(storage, legacy) {
    const key = 'dm-bookmarks-v1';
    const uuid = () => crypto.randomUUID();
    const read = () => {
      const saved = storage.getItem(key);
      if (saved) return validate(JSON.parse(saved));
      const state = migrate(legacy(), [], uuid, new Date().toISOString());
      storage.setItem(key, JSON.stringify(state));
      return state;
    };
    const store = createStore({ read, write: state => storage.setItem(key, JSON.stringify(state)), uuid });
    const open = async id => {
      const item = entries(store.load()).find(item => item.id === id);
      if (!item) throw Error('书签不存在');
      if (!/^https?:\/\//i.test(item.path)) throw Error('请在桌面应用中打开本地文件');
      window.open(item.path, '_blank', 'noopener');
      store.change({ action: 'visit', id });
      return entries(store.load());
    };
    return { bookmarks: { load: async () => store.load(), change: async command => store.change(command), undo: async revision => store.undo(revision) },
      quickAccess: { list: async () => entries(store.load()), refresh: async () => entries(store.load()), open,
        togglePin: async id => entries(store.change({ action: 'pin', id })) } };
  }
  return { kinds, active, ordered, migrate, validate, change, entries, createStore, browserApi };
});
