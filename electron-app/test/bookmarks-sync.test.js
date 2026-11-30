const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const model = require('../src/bookmarks-model');
const data = require('../electron/bookmarks-sync-data');
const { createBookmarksStore } = require('../electron/bookmarks-store');
const { createBookmarksSync } = require('../electron/bookmarks-sync');
const defaults = require('../electron/default-quick-links.json');
const now = '2026-11-21T01:00:00.000Z';
const clone = value => structuredClone(value);
const legacy = [{ name: 'Alpha', path: 'https://example.com/a', group: '资料' }, { name: 'Local', path: '/private/device-secret', group: '资料' }];
function library(links = legacy) { return model.migrate(links, [], randomUUID, now); }
function remoteFixture() {
  let snapshot = data.empty(), sha = null, version = 0;
  const transport = {
    async read() { return { snapshot: clone(snapshot), sha }; },
    async write(auth, binding, next, previous) { if (previous !== sha) throw Error('远端变化'); snapshot = clone(next); sha = String(++version).padStart(40, '0'); return { sha }; },
  };
  return { transport, get: () => clone(snapshot), set: next => { snapshot = clone(next); sha = next ? String(++version).padStart(40, '0') : null; }, get sha() { return sha; } };
}
function device(t, remote, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-bookmarks-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = { file: path.join(dir, 'config.json'), read: () => ({ quickLinks: options.links || legacy, quickLinksSeeded: true }) };
  const store = createBookmarksStore(config, []); store.load();
  const args = { directory: path.join(dir, 'sync'), store, transport: remote.transport,
    github: { authStatus: () => ({ connected: true, configured: true, login: 'test' }), runWithAuth: fn => fn({}) }, ...options };
  let service = createBookmarksSync(args); t.after(() => service.dispose());
  return { store, dir, get sync() { return service; }, async restart() { await service.dispose(); service = createBookmarksSync(args); },
    async bind() { await service.configure({ owner: 'test', repo: 'private', branch: 'main' }); },
    async first() { const p = await service.preview(); assert.equal(p.conflicts.length, 0); return service.apply({ id: p.id }); },
    edit(id, values) { store.change({ action: 'save-bookmark', id, values }); },
  };
}
test('projection allowlists shared fields and never shares local paths, counters or secrets', () => {
  const source = library(); Object.assign(source.bookmarks[0], { clickCount: 42, password: 'do-not-upload', token: 'secret' });
  const projected = data.project(source);
  assert.equal(projected.snapshot.bookmarks[1].path, '');
  assert.doesNotMatch(JSON.stringify(projected.snapshot), /device-secret|clickCount|do-not-upload|token/);
  const local = data.materialize(projected.snapshot, source, projected.aliases);
  assert.equal(local.bookmarks[1].path, '/private/device-secret'); assert.equal(local.bookmarks[0].clickCount, 42);
  const other = data.materialize(projected.snapshot, library([])); assert.equal(other.bookmarks[1].path, '');
});
test('independent migrations align all default web bookmarks on first connection', () => {
  const a = data.project(library(defaults)).snapshot, b = data.prepare(library(defaults), a, null);
  const merged = data.merge(null, b.snapshot, a);
  assert.equal(merged.snapshot.bookmarks.length, 84); assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.snapshot.tabs.length, 1); assert.equal(merged.snapshot.categories.length, a.categories.length);
});
test('three-way merge combines independent fields and asks about same-field edits', () => {
  const base = data.project(library()).snapshot, local = clone(base), remote = clone(base);
  local.bookmarks[0].name = 'Local title'; remote.bookmarks[0].tags = ['remote'];
  let result = data.merge(base, local, remote);
  assert.equal(result.conflicts.length, 0); assert.equal(result.snapshot.bookmarks[0].name, 'Local title'); assert.deepEqual(result.snapshot.bookmarks[0].tags, ['remote']);
  remote.bookmarks[0].name = 'Remote title'; result = data.merge(base, local, remote);
  assert.equal(result.conflicts.length, 1);
  const key = result.conflicts[0].key;
  assert.equal(data.merge(base, local, remote, { [key]: 'remote' }).snapshot.bookmarks[0].name, 'Remote title');
  assert.equal(data.merge(base, local, remote, { [key]: 'both' }).snapshot.bookmarks.length, 3);
});
test('deletion versus editing is explicit and parent deletions retain concurrently added children', () => {
  const base = data.project(library()).snapshot, left = clone(base), right = clone(base);
  left.bookmarks[0].deletedAt = now; right.bookmarks[0].description = 'new content';
  assert.deepEqual(data.merge(base, left, right).conflicts[0].fields, ['record']);
  left.tabs[0].deletedAt = now; left.categories.forEach(row => { row.deletedAt = now; });
  left.bookmarks.forEach(row => { row.tabId = null; row.categoryId = null; });
  right.bookmarks.push({ ...right.bookmarks[0], id: randomUUID(), name: 'Concurrent' });
  const result = data.merge(base, left, right);
  assert.equal(result.snapshot.bookmarks.at(-1).tabId, null); assert.ok(result.notes.length);
});
test('a type kind change concurrent with creating a bookmark preserves its original opener', () => {
  const source = library([]); source.types.push({ ...source.types[0], builtin: false, id: randomUUID(), name: 'Custom' });
  const base = data.project(source).snapshot, left = clone(base), right = clone(base);
  left.types.at(-1).kind = 'folder';
  right.bookmarks.push({ ...data.project(library()).snapshot.bookmarks[0], typeId: right.types.at(-1).id, tabId: null, categoryId: null });
  const result = data.merge(base, left, right);
  assert.equal(result.snapshot.bookmarks[0].typeId, 'builtin-web'); assert.ok(result.notes.length);
});
test('two devices upload, pull, isolate file paths and converge after offline edits', async t => {
  const remote = remoteFixture(), a = device(t, remote), b = device(t, remote, { links: [] });
  await a.bind(); await a.first(); await b.bind(); await b.first();
  const first = a.store.load().bookmarks[0].id, local = a.store.load().bookmarks[1].id;
  assert.equal(b.store.load().bookmarks.find(row => row.id === local).path, '');
  b.edit(local, { path: '/other/device' });
  a.edit(first, { name: 'On A' }); b.edit(first, { description: 'On B' });
  await a.sync.sync(); await b.sync.sync(); await a.sync.sync();
  assert.equal(a.store.load().bookmarks[0].description, 'On B'); assert.equal(b.store.load().bookmarks[0].name, 'On A');
  assert.equal(a.store.load().bookmarks[1].path, '/private/device-secret'); assert.equal(b.store.load().bookmarks[1].path, '/other/device');
  assert.equal(data.contentKey(data.project(a.store.load()).snapshot), data.contentKey(remote.get()));
  assert.equal(a.sync.status().pendingCount, 0);
});
test('first sync requires preview, conflicts halt automation and can be resolved explicitly', async t => {
  const remote = remoteFixture(), a = device(t, remote), b = device(t, remote, { links: [] });
  await a.bind(); await assert.rejects(a.sync.sync(), /首次同步/); assert.throws(() => a.sync.setAuto(true), /手动/);
  await a.first(); await b.bind(); await b.first();
  const id = a.store.load().bookmarks[0].id; a.edit(id, { name: 'A' }); b.edit(id, { name: 'B' }); await a.sync.sync();
  assert.equal((await b.sync.sync()).phase, 'conflict'); assert.equal(b.store.load().bookmarks[0].name, 'B');
  const p = await b.sync.preview(); await assert.rejects(b.sync.apply({ id: p.id }), /每项冲突/);
  await b.sync.apply({ id: p.id, choices: { [p.conflicts[0].key]: 'both' } }); await a.sync.sync();
  assert.ok(a.store.load().bookmarks.some(row => row.name === 'A（另一版本）')); assert.ok(a.store.load().bookmarks.some(row => row.name === 'B'));
});
test('stale local and remote previews never overwrite changes', async t => {
  const remote = remoteFixture(), a = device(t, remote); await a.bind(); await a.first();
  let p = await a.sync.preview(); a.edit(a.store.load().bookmarks[0].id, { name: 'New' });
  await assert.rejects(a.sync.apply({ id: p.id }), /本地书签已更新/);
  p = await a.sync.preview(); const next = remote.get(); next.bookmarks[0].description = 'Remote new'; remote.set(next);
  await assert.rejects(a.sync.apply({ id: p.id }), /远端书签已更新/);
  assert.equal(a.store.load().bookmarks[0].name, 'New'); assert.equal(remote.get().bookmarks[0].description, 'Remote new');
});
test('edits made while upload is pending survive and remain queued for next sync', async t => {
  const remote = remoteFixture(), a = device(t, remote); await a.bind(); await a.first();
  const id = a.store.load().bookmarks[0].id; a.edit(id, { name: 'Uploaded' });
  const write = remote.transport.write;
  remote.transport.write = async (...args) => { a.edit(id, { description: 'During upload' }); return write(...args); };
  await a.sync.sync(); assert.equal(a.store.load().bookmarks[0].description, 'During upload'); assert.equal(remote.get().bookmarks[0].description, '');
  assert.equal(a.sync.status().phase, 'pending'); remote.transport.write = write; await a.sync.sync();
  assert.equal(remote.get().bookmarks[0].description, 'During upload');
});
test('a lost upload response recovers from the journal after restart', async t => {
  const remote = remoteFixture(), a = device(t, remote); await a.bind(); await a.first();
  const id = a.store.load().bookmarks[0].id; a.edit(id, { name: 'Saved remotely' });
  const write = remote.transport.write; remote.transport.write = async (...args) => { await write(...args); throw Error('network disconnected'); };
  await assert.rejects(a.sync.sync(), /network/); assert.equal(a.sync.status().recoveryPending, true);
  a.edit(id, { description: 'After failure' }); remote.transport.write = write; await a.restart();
  await a.sync.sync(); assert.equal(a.sync.status().recoveryPending, false); assert.equal(remote.get().bookmarks[0].description, 'After failure');
});
test('local disk failure after upload retains the journal and applies safely on retry', async t => {
  const remote = remoteFixture(), a = device(t, remote), b = device(t, remote, { links: [] });
  await a.bind(); await a.first(); await b.bind(); await b.first();
  const id = a.store.load().bookmarks[0].id; a.edit(id, { name: 'Remote' }); await a.sync.sync();
  const replace = b.store.replace; b.store.replace = () => { throw Error('disk full'); };
  await assert.rejects(b.sync.sync(), /disk full/); assert.equal(b.sync.status().recoveryPending, true);
  b.store.replace = replace; await b.restart(); await b.sync.sync(); assert.equal(b.store.load().bookmarks[0].name, 'Remote');
});
test('a crash after local install is recognized without reapplying the transaction', async t => {
  const remote = remoteFixture(), a = device(t, remote), b = device(t, remote, { links: [] });
  await a.bind(); await a.first(); await b.bind(); await b.first();
  a.edit(a.store.load().bookmarks[0].id, { name: 'Remote' }); await a.sync.sync();
  const replace = b.store.replace; b.store.replace = (...args) => { replace(...args); throw Error('crash after install'); };
  await assert.rejects(b.sync.sync(), /crash/); const revision = b.store.load().revision;
  b.store.replace = replace; await b.restart(); await b.sync.sync();
  assert.equal(b.store.load().revision, revision); assert.equal(b.sync.status().recoveryPending, false);
});
test('backups restore local data with automation disabled and keep remote content until review', async t => {
  const remote = remoteFixture(), a = device(t, remote), b = device(t, remote, { links: [] });
  await a.bind(); await a.first(); await b.bind(); await b.first();
  a.edit(a.store.load().bookmarks[0].id, { name: 'New remote' }); await a.sync.sync(); await b.sync.sync();
  b.sync.setAuto(true); const saved = b.sync.backups()[0]; assert.ok(saved);
  b.sync.restore(saved.id); assert.equal(b.store.load().bookmarks[0].name, 'Alpha'); assert.equal(b.sync.status().auto, false);
  assert.equal(remote.get().bookmarks[0].name, 'New remote');
  const p = await b.sync.preview(); await b.sync.apply({ id: p.id }); assert.equal(remote.get().bookmarks[0].name, 'Alpha');
});
test('disconnect keeps both copies and switching bindings requires explicit disconnect', async t => {
  const remote = remoteFixture(), a = device(t, remote); await a.bind(); await a.first();
  await assert.rejects(a.sync.configure({ owner: 'test', repo: 'other', branch: 'main' }), /先断开/);
  a.sync.unbind(); assert.equal(a.sync.status().binding, null); assert.equal(a.store.load().bookmarks.length, 2); assert.equal(remote.get().bookmarks.length, 2);
});
test('invalid remote documents and damaged local sync state fail closed', async t => {
  const source = data.project(library()).snapshot;
  source.bookmarks[0].password = 'secret'; assert.throws(() => data.validate(source), /不支持的字段/);
  delete source.bookmarks[0].password; source.bookmarks[1].path = '/leaked'; assert.throws(() => data.validate(source), /本机路径/);
  const remote = remoteFixture(), a = device(t, remote); await a.bind(); await a.first();
  fs.writeFileSync(path.join(a.dir, 'sync/state.json'), '{broken'); await a.restart();
  await assert.rejects(async () => a.sync.sync(), /状态无法读取/); assert.equal(a.store.load().bookmarks.length, 2);
});
test('automatic sync debounces offline edits, retries on polling, and stops after disconnect', async t => {
  const remote = remoteFixture(), a = device(t, remote, { debounceMs: 10, pollMs: 30 }); await a.bind(); await a.first();
  const id = a.store.load().bookmarks[0].id, write = remote.transport.write;
  let offline = true, writes = 0;
  remote.transport.write = async (...args) => { writes++; if (offline) throw Error('offline'); return write(...args); };
  a.sync.setAuto(true); a.edit(id, { name: 'Queued offline' });
  const waitFor = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('condition timed out'); };
  await waitFor(() => a.sync.status().error === 'offline'); assert.equal(a.store.load().bookmarks[0].name, 'Queued offline');
  offline = false; await waitFor(() => remote.get().bookmarks[0].name === 'Queued offline' && !a.sync.status().busy);
  a.sync.unbind(); const count = writes; a.edit(id, { name: 'Local only' }); await new Promise(resolve => setTimeout(resolve, 60)); assert.equal(writes, count);
});
test('concurrent local changes conflicting with downloaded fields remain intact until explicit review', async t => {
  const remote = remoteFixture(), a = device(t, remote), b = device(t, remote, { links: [] }); await a.bind(); await a.first(); await b.bind(); await b.first();
  const id = a.store.load().bookmarks[0].id; a.edit(id, { name: 'Remote name' }); await a.sync.sync(); b.edit(id, { description: 'Needs upload' });
  const write = remote.transport.write;
  remote.transport.write = async (...args) => { b.edit(id, { name: 'During upload' }); return write(...args); };
  await assert.rejects(b.sync.sync(), /上传期间/); assert.equal(b.store.load().bookmarks[0].name, 'During upload');
  remote.transport.write = write; const p = await b.sync.preview(); assert.equal(p.conflicts.length, 1);
  await b.sync.apply({ id: p.id, choices: { [p.conflicts[0].key]: 'local' } }); assert.equal(remote.get().bookmarks[0].name, 'During upload');
});
test('an unbound local bookmark permits metadata edits but new file bookmarks still need a path', () => {
  const source = library(); source.bookmarks[1].path = '';
  const next = model.change(source, { action: 'save-bookmark', id: source.bookmarks[1].id, values: { name: 'Renamed on another device' } }, randomUUID, now);
  assert.equal(next.bookmarks[1].path, ''); assert.equal(next.bookmarks[1].name, 'Renamed on another device');
  assert.throws(() => model.change(source, { action: 'save-bookmark', values: { name: 'New', typeId: source.bookmarks[1].typeId } }, randomUUID, now), /路径/);
});
test('shutdown aborts active requests and releases the service for resume', async t => {
  const remote = remoteFixture(), a = device(t, remote); await a.bind(); await a.first();
  const read = remote.transport.read;
  remote.transport.read = (_auth, _binding, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }));
  const pending = a.sync.sync(); const rejected = assert.rejects(pending, /cancelled/); await a.sync.shutdown(); await rejected;
  assert.throws(() => a.sync.sync(), /退出/); a.sync.resume(); remote.transport.read = read; await a.sync.sync(); assert.equal(a.sync.status().phase, 'synced');
});
test('local usage and device-path changes do not trigger automatic network synchronization', async t => {
  const remote = remoteFixture(), a = device(t, remote, { debounceMs: 10, pollMs: 60000 }); await a.bind(); await a.first(); a.sync.setAuto(true);
  await new Promise(resolve => setTimeout(resolve, 40));
  let reads = 0; const read = remote.transport.read; remote.transport.read = (...args) => { reads++; return read(...args); };
  const library = a.store.load(); a.store.change({ action: 'visit', id: library.bookmarks[0].id }); a.edit(library.bookmarks[1].id, { path: '/new/local/path' });
  await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(reads, 0); assert.equal(a.sync.status().pendingCount, 0);
});
test('auto debounce during a slow manual sync does not start a competing operation', async t => {
  const remote = remoteFixture(), a = device(t, remote, { debounceMs: 10, pollMs: 60000 }); await a.bind(); await a.first(); a.sync.setAuto(true);
  const id = a.store.load().bookmarks[0].id, read = remote.transport.read;
  let release, reads = 0;
  remote.transport.read = async (...args) => { if (++reads === 1) await new Promise(resolve => { release = resolve; }); return read(...args); };
  const pending = a.sync.sync(); a.edit(id, { description: 'While waiting' });
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(reads, 1); assert.equal(a.sync.status().busy, true);
  release(); await pending; assert.equal(remote.get().bookmarks[0].description, 'While waiting');
});
