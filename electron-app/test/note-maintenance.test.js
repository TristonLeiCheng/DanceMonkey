const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createWorkspace } = require('../electron/workspace');
const { imageReferences, rewriteReferences } = require('../electron/note-images');
const { createNoteVersions } = require('../electron/note-versions');
const { registerNoteVersionsIpc } = require('../electron/note-versions-ipc');
const html = require('../src/html-note-model');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=', 'base64');
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dm-maint-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, bytes) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), bytes); };
  const exists = file => fs.existsSync(path.join(root, file));
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  for (const folder of ['A', 'B']) fs.mkdirSync(path.join(root, folder));
  return { root, store: createWorkspace(root, { initializeQuickNotes: false }), put, exists, read };
}

test('image references cover Markdown, HTML and whiteboards, skipping URLs and data URIs', () => {
  const refs = imageReferences('![a](images/a.png) ![b](<images/b c.png> "t") ![u](https://x.io/u.png) ![d](data:image/png;base64,AA)\n<img src="images/d.svg" alt="x"><figure data-type="drawing"><img src=\'images/w.svg\'></figure> [note](n.md)');
  assert.deepEqual(refs.map(ref => ref.path), ['images/a.png', 'images/b c.png', 'images/d.svg', 'images/w.svg']);
  assert.equal(rewriteReferences('![a](images/a.png) <img src="images/a.png">', new Map([['images/a.png', 'images/a-2.png']])), '![a](images/a-2.png) <img src="images/a-2.png">');
});

test('moving a note to another folder carries its images; shared images are copied', t => {
  const f = fixture(t);
  f.put('A/images/own.png', PNG); f.put('A/images/shared.png', PNG);
  f.put('A/n.md', '# n\n\n![own](images/own.png)\n![s](images/shared.png)\n![gone](images/missing.png)\n');
  f.put('A/other.md', '![s](images/shared.png)\n');
  assert.equal(f.store.rename('A/n.md', { name: 'n', parent: 'B' }), 'B/n.md');
  assert.equal(f.exists('B/images/own.png'), true); assert.equal(f.exists('A/images/own.png'), false);
  assert.equal(f.exists('B/images/shared.png'), true); assert.equal(f.exists('A/images/shared.png'), true, 'still used by A/other.md');
  assert.equal(f.read('B/n.md'), '# n\n\n![own](images/own.png)\n![s](images/shared.png)\n![gone](images/missing.png)\n');
  // Renaming in place moves nothing.
  assert.equal(f.store.rename('B/n.md', '改名'), 'B/改名.md');
  assert.equal(f.exists('B/images/own.png'), true);
});

test('a name clash with different content gets a new name and the link is rewritten; identical files are reused', t => {
  const f = fixture(t);
  f.put('A/images/x.png', PNG); f.put('B/images/x.png', Buffer.concat([PNG, Buffer.from('different')]));
  f.put('A/images/same.png', PNG); f.put('B/images/same.png', PNG);
  f.put('A/n.md', '![x](images/x.png) ![s](images/same.png)');
  f.store.rename('A/n.md', { name: 'n', parent: 'B' });
  assert.equal(f.read('B/n.md'), '![x](images/x-2.png) ![s](images/same.png)');
  assert.deepEqual(fs.readFileSync(path.join(f.root, 'B/images/x-2.png')), PNG);
  assert.equal(fs.readFileSync(path.join(f.root, 'B/images/x.png')).length, PNG.length + 9, 'existing image untouched');
  assert.equal(f.exists('A/images/x.png'), false); assert.equal(f.exists('A/images/same.png'), false);
});

test('HTML notes move their images and whiteboard SVGs too', t => {
  const f = fixture(t);
  f.put('A/images/p.png', PNG); f.put('A/images/drawing-1.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  f.put('A/h.html', html.composeFile({ title: 'h', body: '<img src="images/p.png"><figure data-type="drawing" class="dm-drawing" data-scene="{}"><img src="images/drawing-1.svg" alt="白板"></figure>' }));
  f.store.rename('A/h.html', { name: 'h', parent: 'B' });
  assert.equal(f.exists('B/images/p.png'), true); assert.equal(f.exists('B/images/drawing-1.svg'), true);
  assert.equal(f.exists('A/images/p.png'), false);
});

test('unused images: only images/ folders, not referenced by any note, older than the grace period', t => {
  const f = fixture(t);
  f.put('A/images/used.png', PNG); f.put('A/images/orphan.png', PNG); f.put('B/images/up.png', PNG);
  f.put('A/photos/keep.png', PNG); f.put('A/images/fresh.png', PNG); f.put('.dancemonkey/images/x.png', PNG);
  f.put('A/n.md', '![u](images/used.png)'); f.put('B/sub/deep.md', '![u](../images/up.png)');
  const old = Date.now() / 1000 - 3600;
  for (const file of ['A/images/used.png', 'A/images/orphan.png', 'B/images/up.png']) fs.utimesSync(path.join(f.root, file), old, old);
  assert.deepEqual(f.store.unusedImages().map(item => item.path), ['A/images/orphan.png']);
  assert.deepEqual(f.store.unusedImages({ graceMs: 0 }).map(item => item.path), ['A/images/fresh.png', 'A/images/orphan.png']);
  assert.deepEqual(f.store.confirmUnusedImages(['A/images/orphan.png', 'A/images/used.png', '../escape.png']), [path.join(f.root, 'A/images/orphan.png')]);
});

test('version history: one snapshot per interval, dedupe, forced snapshots, cap, and it follows moves', t => {
  const f = fixture(t);
  let clock = 1_700_000_000_000;
  const versions = createNoteVersions(f.root, { now: () => clock, keep: 3 });
  assert.equal(versions.snapshot('A/n.md', 'v1').reason, '自动保存前');
  assert.equal(versions.snapshot('A/n.md', 'v2'), null, 'within the interval');
  clock += 11 * 60 * 1000;
  assert.equal(versions.snapshot('A/n.md', 'v1'), null, 'identical to the latest');
  assert.ok(versions.snapshot('A/n.md', 'v2'));
  clock += 1000; versions.snapshot('A/n.md', 'v3', { reason: 'AI 写入前', force: true });
  clock += 1000; versions.snapshot('A/n.md', 'v4', { reason: '恢复前', force: true });
  const list = versions.list('A/n.md');
  assert.deepEqual(list.map(item => item.reason), ['恢复前', 'AI 写入前', '自动保存前']);
  assert.deepEqual(list.map(item => versions.read('A/n.md', item.id)), ['v4', 'v3', 'v2']);
  assert.throws(() => versions.read('A/n.md', '../../x'), /无效/);
  versions.relocate('A', 'B/A');
  assert.equal(versions.list('A/n.md').length, 0); assert.equal(versions.list('B/A/n.md').length, 3);
});

test('workspace saves keep history, renames carry it, and .dancemonkey stays out of the tree', t => {
  const f = fixture(t);
  f.store.write('A/n.md', 'first'); f.store.write('A/n.md', 'second'); f.store.write('A/n.md', 'third');
  assert.deepEqual(f.store.listVersions('A/n.md').map(item => f.store.readVersion('A/n.md', item.id)), ['first']);
  assert.equal(f.store.snapshotVersion('A/n.md', 'AI 写入前').reason, 'AI 写入前');
  f.store.createFolder('', 'C'); f.store.rename('A', { name: 'A', parent: 'C' });
  assert.equal(f.store.listVersions('C/A/n.md').length, 2);
  assert.equal(f.store.list().some(node => node.name === '.dancemonkey'), false);
});

test('version IPC is limited to the window vault and document, with whitelisted reasons', async t => {
  const f = fixture(t);
  f.store.write('A/n.md', 'one'); f.store.write('A/n.md', 'two');
  const ipc = new EventEmitter(), handlers = new Map();
  ipc.handle = (name, fn) => handlers.set(name, fn);
  let documentPath = null;
  registerNoteVersionsIpc({ ipcMain: ipc, getContext: () => ({ workspace: f.store, path: documentPath }), trusted: () => true, assertWritable: () => {} });
  const sender = {}; const event = { sender, senderFrame: null }; sender.mainFrame = null;
  const list = await handlers.get('noteVersions:list')(event, { root: f.root, path: 'A/n.md' });
  assert.equal(list.length, 1);
  assert.deepEqual(await handlers.get('noteVersions:read')(event, { root: f.root, path: 'A/n.md', id: list[0].id }), { content: 'one', readable: 'one' });
  assert.throws(() => handlers.get('noteVersions:list')(event, { root: '/other', path: 'A/n.md' }), /已变化/);
  assert.throws(() => handlers.get('noteVersions:snapshot')(event, { root: f.root, path: 'A/n.md', reason: '任意' }), /原因/);
  documentPath = 'A/other.md';
  assert.throws(() => handlers.get('noteVersions:list')(event, { root: f.root, path: 'A/n.md' }), /已变化/);
});

test('history diff marks added and removed lines', async () => {
  const { lineDiff } = await import('../src/note-details.mjs');
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nB\nc'), [[' ', 'a'], ['+', 'B'], ['-', 'b'], [' ', 'c']]);
});
