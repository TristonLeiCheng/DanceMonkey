const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const model = require('../src/bookmarks-model');
const quick = require('../src/quick-access-model');
function fixture(fileApi = {}, withSync = false) {
  let data = model.migrate([
    { name: 'Alpha', path: 'https://example.com/a', group: '文档', aliases: ['报销'], tags: ['工具'] },
    { name: 'Beta', path: 'https://example.com/b', group: '文档' },
  ], [], randomUUID, '2026-11-20T00:00:00Z');
  const store = model.createStore({ read: () => data, write: state => { data = state; }, uuid: randomUUID });
  store.change({ action: 'save-tab', values: { name: '学习' } });
  store.change({ action: 'save-category', values: { name: '阅读', tabId: data.tabs[1].id } });
  const controls = { '.bm-search': { value: '' }, '[data-bm-filter]': {}, '[data-bm-sort]': {} };
  const page = { querySelector: selector => controls[selector], querySelectorAll: () => [] };
  let form = null, fail = false;
  const root = { querySelector: selector => selector === '[data-bm-page]' ? page : selector === '[data-bm-form]' ? form : null };
  const context = vm.createContext({ window: { DMBookmarks: model, DMQuickAccess: quick }, URL,
    document: { activeElement: null, querySelector: () => null },
    FormData: function(form) { return Object.entries(form.values); },
  });
  let notify;
  if (withSync) context.window.DMBookmarksSyncUI = { create: (_api, callbacks) => {
    notify = callbacks.changed;
    return { load: async () => {}, renderButton: () => '', renderModal: () => '', closeModal: () => false, handleClick: async () => false, bind() {}, isOpen: () => false };
  } };
  vm.runInContext(fs.readFileSync(require.resolve('../src/bookmarks-ui'), 'utf8'), context);
  const escape = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  const ui = context.window.DMBookmarksUI.create({ bookmarks: { ...fileApi,
    load: async () => store.load(), change: async command => { if (fail) throw Error('磁盘已满'); return store.change(command); }, undo: async revision => store.undo(revision),
  }, quickAccess: { refresh: async () => {}, open: async () => {} } }, { esc: escape, attr: escape, rerender() {} });
  const click = (action, id = '') => ui.handleClick({ target: { closest: () => ({ dataset: { bmAction: action, id } }) }, preventDefault() {}, stopPropagation() {} });
  const drag = async (collection, id, target) => {
    const source = { dataset: { bmDrag: collection, id }, classList: { add() {} } };
    page.ondragstart({ target: { closest: selector => selector === '[data-bm-drag]' ? source : null }, dataTransfer: { setData() {} }, preventDefault() {} });
    await page.ondrop({ target: { closest: selector => target[selector] || null }, preventDefault() {}, stopPropagation() {} });
  };
  return { ui, click, drag, controls, page, store, notify: value => notify(value), get: () => store.load(), bind: () => ui.bind(root), fail: value => { fail = value; }, form: values => {
    form = { values, reportValidity: () => true, querySelector: () => null };
    return form;
  } };
}
test('dragging selected bookmarks across tabs uses stable IDs and one undoable transaction', async () => {
  const f = fixture(); await f.ui.load(); f.bind();
  const before = f.get(), target = before.tabs[1], category = before.categories[1];
  await f.click('select-all');
  await f.drag('bookmarks', before.bookmarks[0].id, { '[data-bm-drop]': { dataset: { bmDrop: 'location', tab: target.id, category: category.id } } });
  assert.ok(f.get().bookmarks.every(item => item.categoryId === category.id));
  assert.equal(f.get().revision, before.revision + 1);
  await f.click('undo');
  assert.ok(f.get().bookmarks.every(item => item.tabId === before.tabs[0].id));
});
test('card drops reorder manually and reject ambiguous order under a search', async () => {
  const f = fixture(); await f.ui.load(); f.bind();
  const [a, b] = f.get().bookmarks;
  await f.drag('bookmarks', b.id, { '[data-bm-card]': { dataset: { bmCard: a.id } } });
  assert.equal(model.ordered(f.get().bookmarks)[0].id, b.id);
  f.controls['.bm-search'].value = 'Alpha'; f.controls['.bm-search'].oninput();
  const revision = f.get().revision;
  await f.drag('bookmarks', b.id, { '[data-bm-card]': { dataset: { bmCard: a.id } } });
  assert.equal(f.get().revision, revision);
  assert.match(f.ui.render(), /清空搜索/);
});
test('dragging tabs and categories persists the requested order', async () => {
  const f = fixture(); await f.ui.load(); f.bind();
  const [work, study] = f.get().tabs;
  await f.drag('tabs', study.id, { '[data-bm-drag="tabs"]': { dataset: { id: work.id } } });
  assert.equal(model.ordered(f.get().tabs)[0].id, study.id);
  f.store.change({ action: 'save-category', values: { name: '更多', tabId: work.id } });
  await f.ui.load(); const added = f.get().categories.at(-1), first = f.get().categories[0];
  await f.drag('categories', added.id, { '[data-bm-drag="categories"]': { dataset: { id: first.id } } });
  assert.equal(model.ordered(f.get().categories.filter(item => item.tabId === work.id))[0].id, added.id);
});
test('archive drop, restore and trash actions never lose a bookmark', async () => {
  const f = fixture(); await f.ui.load(); f.bind();
  const item = f.get().bookmarks[0];
  await f.drag('bookmarks', item.id, { '[data-bm-drop]': { dataset: { bmDrop: 'archive' } } });
  assert.ok(f.get().bookmarks[0].archivedAt);
  await f.click('view', 'archive'); assert.match(f.ui.render(), /Alpha/);
  await f.click('restore', item.id); assert.equal(f.get().bookmarks[0].archivedAt, null);
  await f.click('delete', item.id); await f.click('view', 'trash');
  assert.match(f.ui.render(), /Alpha/); await f.click('restore', item.id);
  assert.equal(model.entries(f.get()).length, 2);
});
test('external URL drops open a draft in the target category and wait for user save', async () => {
  const f = fixture(); await f.ui.load(); f.bind();
  const before = f.get(), category = before.categories[1];
  await f.page.ondrop({ target: { closest: selector => selector === '[data-bm-drop]' ? { dataset: { bmDrop: 'location', tab: category.tabId, category: category.id } } : null }, preventDefault() {}, stopPropagation() {},
    dataTransfer: { files: [], getData: () => '# comment\nhttps://example.org/reading\nhttps://example.net/next' } });
  assert.equal(f.get().revision, before.revision);
  const html = f.ui.renderModal();
  assert.match(html, /https:\/\/example.org\/reading/);
  assert.match(html, /还有 1 项待添加/);
  assert.ok(html.includes(`value="${category.id}" selected`));
});
test('failed saves preserve user input and a retry succeeds without duplicate records', async () => {
  const f = fixture(); await f.ui.load(); await f.click('add');
  const form = f.form({ name: '我的入口', path: 'https://example.org/new', aliases: '财务', tags: '工作' }); f.bind();
  f.fail(true);
  form.onsubmit({ preventDefault() {} }); await new Promise(resolve => setImmediate(resolve));
  assert.match(f.ui.renderModal(), /磁盘已满/);
  assert.match(f.ui.renderModal(), /我的入口/);
  assert.equal(f.get().bookmarks.length, 2);
  f.fail(false); form.onsubmit({ preventDefault() {} }); form.onsubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.get().bookmarks.length, 3);
  assert.equal(f.get().bookmarks.at(-1).tabId, null);
  assert.equal(f.ui.renderModal(), '');
});
test('search matches aliases and tags across tabs and renders untrusted text safely', async () => {
  const f = fixture(); await f.ui.load(); f.bind();
  await f.click('tab', f.get().tabs[1].id);
  f.controls['.bm-search'].value = '报销'; f.controls['.bm-search'].oninput();
  assert.match(f.ui.render(), /打开 Alpha/); assert.doesNotMatch(f.ui.render(), /打开 Beta/);
  f.controls['.bm-search'].value = '工具'; f.controls['.bm-search'].oninput(); assert.match(f.ui.render(), /打开 Alpha/);
  const item = f.get().bookmarks[0];
  f.store.change({ action: 'save-bookmark', id: item.id, values: { name: '<img src=x onerror=alert(1)>' } });
  await f.ui.load(); assert.match(f.ui.render(), /&lt;img/); assert.doesNotMatch(f.ui.render(), /<img src=x/);
});

test('external files are captured before async inspection and retain file/folder types', async () => {
  const files = [{ name: '文档.md', path: '/tmp/文档.md' }, { name: '资料', path: '/tmp/资料' }];
  const f = fixture({ pathForFile: file => file.path, pathKind: async target => {
    // Native DataTransfer access ends after the drop event; the UI must snapshot it.
    files.length = 0;
    return target.endsWith('.md') ? 'file' : 'folder';
  } });
  await f.ui.load(); f.bind();
  await f.page.ondrop({ target: { closest: () => null }, preventDefault() {}, stopPropagation() {}, dataTransfer: { files } });
  const html = f.ui.renderModal(), fileType = f.get().types.find(type => type.kind === 'file');
  assert.match(html, /文档.md/);
  assert.match(html, /还有 1 项待添加/);
  assert.ok(html.includes(`value="${fileType.id}" selected`));
  assert.equal(f.get().bookmarks.length, 2);
});
test('background synchronization preserves an open draft and stale saves do not overwrite remote edits', async () => {
  const f = fixture({}, true); await f.ui.load(); const item = f.get().bookmarks[0]; await f.click('edit', item.id);
  const form = f.form({ ...item, name: 'Unsaved local draft' }); f.bind(); form.oninput();
  f.store.change({ action: 'save-bookmark', id: item.id, values: { name: 'Remote update' } });
  await f.notify(true); assert.match(f.ui.renderModal(), /Unsaved local draft/);
  form.onsubmit({ preventDefault() {} }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.get().bookmarks[0].name, 'Remote update'); assert.match(f.ui.renderModal(), /其他窗口更新/); assert.match(f.ui.renderModal(), /Unsaved local draft/);
});
