const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createBookmarksGitHub, binding, REMOTE_PATH, MAX_BYTES } = require('../electron/bookmarks-github');
const { registerBookmarksSyncIpc } = require('../electron/bookmarks-sync-ipc');
const data = require('../electron/bookmarks-sync-data');
const model = require('../src/bookmarks-model');
const target = { owner: 'user', repo: 'bookmarks', branch: 'feature/bookmarks' };
const snapshot = () => data.project(model.migrate([], [], randomUUID, new Date().toISOString())).snapshot;
const sha = 'a'.repeat(40);
function setup(replies) {
  const calls = [];
  const auth = { getToken: async () => 'private-token', repository: async () => ({ private: true }) };
  const transport = createBookmarksGitHub({ fetch: async (url, init) => { calls.push({ url, init }); const reply = replies.shift(); if (reply instanceof Error) throw reply; return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status || 200, headers: reply.headers }); } });
  return { auth, transport, calls };
}
const fileBody = content => ({ type: 'file', path: REMOTE_PATH, encoding: 'base64', sha, size: Buffer.byteLength(JSON.stringify(content)), content: Buffer.from(JSON.stringify(content)).toString('base64') });
test('contents API uses fixed destination, auth headers, branch and CAS SHA without remote paths', async () => {
  const s = snapshot(), f = setup([{ body: fileBody(s) }, { body: { content: { sha } } }]);
  assert.equal((await f.transport.read(f.auth, target)).sha, sha);
  assert.equal(f.calls[0].url, 'https://api.github.com/repos/user/bookmarks/contents/.dancemonkey/bookmarks.v1.json?ref=feature%2Fbookmarks');
  await f.transport.write(f.auth, target, s, sha);
  const init = f.calls[1].init, body = JSON.parse(init.body);
  assert.equal(init.redirect, 'error'); assert.equal(init.headers.Authorization, 'Bearer private-token'); assert.equal(body.sha, sha); assert.equal(body.branch, 'feature/bookmarks');
  assert.doesNotMatch(init.body, /private-token/);
});
test('missing files require a verified existing branch; access failures are not empty libraries', async () => {
  const good = setup([{ status: 404 }, { body: {} }]); assert.equal((await good.transport.read(good.auth, target)).sha, null);
  const missing = setup([{ status: 404 }, { status: 404 }]); await assert.rejects(missing.transport.read(missing.auth, target), /分支不存在/);
  const denied = setup([{ status: 403 }]); await assert.rejects(denied.transport.read(denied.auth, target), /访问受限/);
});
test('private repository is checked before every read or write', async () => {
  const f = setup([]); f.auth.repository = async () => ({ private: false });
  await assert.rejects(f.transport.read(f.auth, target), /私有/); await assert.rejects(f.transport.write(f.auth, target, snapshot(), sha), /私有/); assert.equal(f.calls.length, 0);
});
test('conflicting writes, malformed content, oversized responses and unsafe bindings are rejected', async () => {
  const conflict = setup([{ status: 409 }]); await assert.rejects(conflict.transport.write(conflict.auth, target, snapshot(), sha), /远端书签已变化/);
  const malformed = setup([{ body: { ...fileBody(snapshot()), content: '!not base64' } }]); await assert.rejects(malformed.transport.read(malformed.auth, target), /编码无效/);
  const oversized = setup([{ headers: { 'content-length': String(MAX_BYTES * 3) }, body: {} }]); await assert.rejects(oversized.transport.read(oversized.auth, target), /响应过大/);
  assert.throws(() => binding({ ...target, owner: '../../evil' }), /有效/); assert.throws(() => binding({ ...target, branch: '../main' }), /分支/);
});
test('network errors never echo authorization secrets', async () => {
  const f = setup([Error('private-token: internal details')]); await assert.rejects(f.transport.read(f.auth, target), error => /网络不可用/.test(error.message) && !error.message.includes('private-token'));
});
test('bookmark sync IPC rejects untrusted windows and only opens its fixed backup folder', async t => {
  const handlers = new Map(), opened = [], calls = [];
  const fs = require('node:fs');
  const directory = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'dm-bookmark-ipc-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const service = { status: () => ({ connected: true }), configure: input => calls.push(input), backupDirectory: directory };
  registerBookmarksSyncIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, trusted: event => event === 'trusted', service, shell: { openPath: async value => { opened.push(value); return ''; } } });
  assert.throws(() => handlers.get('bookmarksSync:configure')('foreign', {}), /无效/); assert.equal(calls.length, 0);
  assert.equal(handlers.get('bookmarksSync:status')('trusted').connected, true);
  await handlers.get('bookmarksSync:openBackup')('trusted', '/other/path'); assert.deepEqual(opened, [service.backupDirectory]);
});
