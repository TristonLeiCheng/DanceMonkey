const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const model = require('../src/bookmarks-model');
const { createBookmarksStore } = require('../electron/bookmarks-store');
const { createQuickAccessService } = require('../electron/quick-access');
const defaults = require('../electron/default-quick-links.json');
const now = '2026-11-20T03:00:00.000Z';
const legacy = [
  { name: 'Alpha', path: 'https://example.com/a', group: '资料', aliases: ['学习'], pinned: true, clickCount: 9, lastClicked: now },
  { name: 'Beta', path: 'https://example.com/b', group: '资料', description: '第二个' },
  { name: '文档', path: '/Users/me/Documents', group: '文件' },
];
function fixture() {
  let data = model.migrate(legacy, [], randomUUID, now);
  const store = model.createStore({ read: () => structuredClone(data), write: state => { data = structuredClone(state); }, uuid: randomUUID, now: () => now });
  return { store, get: () => store.load(), change: command => store.change(command) };
}
function diskFixture(t, values = { quickLinks: legacy, quickLinksSeeded: true }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-bookmarks-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'config.json');
  fs.writeFileSync(file, JSON.stringify(values));
  const config = { file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  return { directory, config, store: createBookmarksStore(config, defaults) };
}
test('migration preserves groups, content, stable IDs and a backup across disk restarts', t => {
  const { store, config, directory } = diskFixture(t);
  const before = fs.readFileSync(config.file, 'utf8'), state = store.load();
  assert.equal(state.bookmarks.length, 3);
  assert.deepEqual(state.categories.map(item => item.name), ['资料', '文件']);
  assert.equal(state.tabs[0].name, '工作');
  assert.equal(state.bookmarks[0].pinned, true);
  assert.equal(state.bookmarks[0].clickCount, 9);
  assert.deepEqual(state.bookmarks[0].aliases, ['学习']);
  assert.equal(state.bookmarks[0].lastClicked, now);
  assert.equal(fs.readFileSync(config.file, 'utf8'), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'bookmarks-before-migration.json'))).quickLinks, legacy);
  store.change({ action: 'delete', id: state.bookmarks[1].id });
  const restarted = createBookmarksStore(config, defaults).load();
  assert.deepEqual(restarted.bookmarks.map(item => item.id), state.bookmarks.map(item => item.id));
  assert.equal(model.entries(restarted).length, 2);
  assert.ok(restarted.bookmarks[1].deletedAt);
});
test('an intentionally empty library stays empty and migration only runs once', t => {
  const { store, config } = diskFixture(t, { quickLinks: [], quickLinksSeeded: true });
  assert.equal(store.load().bookmarks.length, 0);
  fs.writeFileSync(config.file, JSON.stringify({ quickLinks: legacy }));
  assert.equal(createBookmarksStore(config, defaults).load().bookmarks.length, 0);
});
test('corrupt library and malformed legacy JSON fail without replacing user files', t => {
  const { store, config } = diskFixture(t);
  fs.writeFileSync(config.file, '{broken');
  assert.throws(() => store.load(), /旧版配置无法读取/);
  assert.equal(fs.existsSync(store.file), false);
  fs.writeFileSync(store.file, '{broken');
  assert.throws(() => store.load(), /无法读取书签库/);
  assert.equal(fs.readFileSync(store.file, 'utf8'), '{broken');
});
test('bulk moves keep stable IDs and selected order, with undo restoring the source', () => {
  const { get, change, store } = fixture();
  const before = get(), ids = before.bookmarks.slice(0, 2).map(item => item.id);
  change({ action: 'save-tab', values: { name: '学习' } });
  const tab = get().tabs.at(-1);
  change({ action: 'save-category', values: { name: '阅读', tabId: tab.id } });
  const category = get().categories.at(-1);
  const moved = change({ action: 'move', ids: ids.slice().reverse(), values: { tabId: tab.id, categoryId: category.id } });
  assert.deepEqual(model.ordered(moved.bookmarks.filter(item => item.categoryId === category.id)).map(item => item.id), ids);
  assert.deepEqual(moved.bookmarks.map(item => item.id), before.bookmarks.map(item => item.id));
  assert.deepEqual(store.undo(moved.revision).bookmarks.map(item => item.tabId), before.bookmarks.map(item => item.tabId));
});
test('manual reorder is deterministic and undoable', () => {
  const { get, change, store } = fixture();
  const [a, b] = get().bookmarks;
  const moved = change({ action: 'move', id: b.id, beforeId: a.id, values: { tabId: a.tabId, categoryId: a.categoryId } });
  assert.deepEqual(model.ordered(moved.bookmarks.filter(item => item.categoryId === a.categoryId)).map(item => item.id), [b.id, a.id]);
  assert.equal(store.undo(moved.revision).bookmarks[0].order, a.order);
});
test('archive, trash, restore and undo preserve bookmarks and classification', () => {
  const { get, change, store } = fixture();
  const item = get().bookmarks[0];
  let state = change({ action: 'archive', id: item.id });
  assert.equal(model.entries(state).some(row => row.id === item.id), false);
  assert.throws(() => change({ action: 'move', id: item.id, values: {} }), /先恢复/);
  state = change({ action: 'delete', id: item.id });
  assert.equal(state.bookmarks.find(row => row.id === item.id).archivedAt, now);
  state = change({ action: 'restore', id: item.id });
  const restored = model.entries(state).find(row => row.id === item.id);
  assert.equal(restored.categoryId, item.categoryId);
  assert.equal(restored.tabId, item.tabId);
  assert.equal(restored.pinned, true);
  assert.ok(store.undo(state.revision).bookmarks.find(row => row.id === item.id).deletedAt);
});
test('deleting a tab preserves archived and deleted bookmarks in inbox; undo restores categories', () => {
  const { get, change, store } = fixture();
  const previous = get();
  change({ action: 'archive', id: previous.bookmarks[0].id });
  change({ action: 'delete', id: previous.bookmarks[1].id });
  const next = change({ action: 'delete-tab', id: previous.tabs[0].id });
  assert.ok(next.bookmarks.every(item => !item.tabId && !item.categoryId));
  assert.equal(model.active(next.categories).length, 0);
  const restored = store.undo(next.revision);
  assert.ok(restored.bookmarks.every(item => item.tabId === previous.tabs[0].id));
  assert.equal(model.active(restored.categories).length, 2);
});
test('moving or deleting a category updates its children without losing bookmarks', () => {
  const { get, change } = fixture();
  const category = get().categories[0];
  change({ action: 'save-tab', values: { name: '另一页' } });
  const tab = get().tabs.at(-1);
  change({ action: 'save-category', id: category.id, values: { name: category.name, tabId: tab.id } });
  assert.equal(get().bookmarks[0].tabId, tab.id);
  change({ action: 'delete-category', id: category.id });
  assert.equal(get().bookmarks[0].categoryId, null);
  assert.equal(get().bookmarks[0].tabId, tab.id);
});
test('custom types enforce open semantics and deletion uses a compatible base type', () => {
  const { get, change, store } = fixture();
  change({ action: 'save-type', values: { name: '内部工具', kind: 'web', icon: '⚙', color: '#123456' } });
  const type = get().types.at(-1);
  change({ action: 'save-bookmark', values: { name: '工具', path: 'https://tools.example.com', typeId: type.id } });
  assert.throws(() => change({ action: 'save-type', id: type.id, values: { name: '内部工具', kind: 'folder' } }), /已被书签使用/);
  const state = change({ action: 'delete-type', id: type.id });
  assert.equal(state.types.find(type => type.id === state.bookmarks.at(-1).typeId).kind, 'web');
  assert.equal(store.undo(state.revision).bookmarks.at(-1).typeId, type.id);
  assert.throws(() => change({ action: 'delete-type', id: get().types[0].id }), /基础类型/);
});
test('stale edits and undo never overwrite newer work', () => {
  const { get, change, store } = fixture();
  const before = get();
  const state = change({ action: 'pin', id: before.bookmarks[0].id, expectedRevision: before.revision });
  assert.throws(() => change({ action: 'delete', id: before.bookmarks[0].id, expectedRevision: before.revision }), /其他窗口更新/);
  change({ action: 'visit', id: before.bookmarks[0].id });
  assert.throws(() => store.undo(state.revision), /后续操作/);
  assert.equal(get().bookmarks[0].clickCount, 10);
});
test('invalid URL, credentials, local paths and destinations cannot change saved state', () => {
  const { get, change } = fixture();
  const before = get(), web = before.types.find(type => type.kind === 'web'), file = before.types.find(type => type.kind === 'file');
  for (const target of ['javascript:alert(1)', 'data:text/html,test', 'https://user:secret@example.com', 'not-a-url']) {
    assert.throws(() => change({ action: 'save-bookmark', values: { name: 'bad', path: target, typeId: web.id } }));
  }
  assert.throws(() => change({ action: 'save-bookmark', values: { name: 'bad', path: 'relative/file', typeId: file.id } }));
  assert.throws(() => change({ action: 'move', id: before.bookmarks[0].id, values: { tabId: null, categoryId: before.categories[0].id } }));
  assert.deepEqual(get(), before);
});
test('undoing new records retains tombstones for future synchronization', () => {
  const { get, change, store } = fixture();
  const saved = change({ action: 'save-bookmark', values: { name: 'new', path: 'https://example.org' } });
  const undone = store.undo(saved.revision);
  assert.ok(undone.bookmarks.find(item => item.id === saved.bookmarks.at(-1).id).deletedAt);
  assert.equal(model.entries(undone).length, 3);
  const type = change({ action: 'save-type', values: { name: 'new type' } });
  assert.doesNotThrow(() => store.undo(type.revision));
  assert.equal(model.active(get().types).length, 3);
});
test('failed writes leave saved data and undo history intact', () => {
  let data = model.migrate(legacy, [], randomUUID, now), fail = false;
  const store = model.createStore({ read: () => data, write: value => { if (fail) throw Error('磁盘已满'); data = value; }, uuid: randomUUID });
  const updated = store.change({ action: 'pin', id: data.bookmarks[0].id });
  fail = true;
  assert.throws(() => store.change({ action: 'delete', id: data.bookmarks[0].id }), /磁盘已满/);
  assert.deepEqual(store.load(), updated);
  fail = false;
  assert.equal(store.undo(updated.revision).bookmarks[0].pinned, true);
});
test('opening during a concurrent delete never increments another bookmark', async () => {
  let data = { quickLinks: legacy, quickLinksSeeded: true }, finish;
  const service = createQuickAccessService({ read: () => structuredClone(data), write: patch => { data = { ...data, ...patch }; } }, {
    openExternal: () => new Promise(resolve => { finish = resolve; }), openPath: async () => '',
  }, {});
  const list = service.list().filter(item => !item.detected), first = list[0];
  const pending = service.open(first.id);
  service.remove(first.id); finish(); await pending;
  const remaining = service.list().filter(item => !item.detected);
  assert.equal(remaining[0].id, list[1].id);
  assert.equal(remaining[0].clickCount, 0);
});
