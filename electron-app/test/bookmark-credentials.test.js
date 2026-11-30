const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { createBookmarksStore } = require('../electron/bookmarks-store');
const { createBookmarkCredentials } = require('../electron/bookmark-credentials');
const { registerBookmarkCredentialsIpc } = require('../electron/bookmark-credentials-ipc');
const data = require('../electron/bookmarks-sync-data');
function storage() {
  const key = randomBytes(32);
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const ciphertext = Buffer.concat([cipher.update(text), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]); },
    decryptStringAsync: async bytes => { const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28)); return { result: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(), shouldReEncrypt: false }; },
  };
}
function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-password-test-'));
  const config = { file: path.join(directory, 'config.json'), read: () => ({ quickLinksSeeded: true, quickLinks: [{ name: 'Website', path: 'https://example.com/start' }, { name: 'Local', path: '/private/local-file' }] }) };
  const store = createBookmarksStore(config, []); const id = store.load().bookmarks[0].id;
  const safeStorage = storage(); let contents = '', changed = [];
  const clipboard = { writeText: text => { contents = text; }, readText: () => contents, clear: () => { contents = ''; } };
  const args = { directory: path.join(directory, 'secrets'), store, safeStorage, clipboard, onChanged: value => changed.push(value), ...options };
  const service = createBookmarkCredentials(args);
  t.after(async () => { await service.shutdown(); fs.rmSync(directory, { recursive: true, force: true }); });
  const input = async (extra = {}) => { const meta = await service.get(id); return { id, expectedRevision: meta.revision, targetToken: meta.targetToken, ...extra }; };
  const save = async (extra = {}) => service.save(await input({ username: 'user@example.com', password: 'Test-only-Private-42!', ...extra }));
  return { service, store, safeStorage, clipboard, directory, args, id, input, save, changed, contents: () => contents };
}
test('credentials use an independent encrypted file and never enter library, sync payloads or ordinary metadata', async t => {
  const f = fixture(t), saved = await f.save();
  assert.equal(saved.exists, true); assert.equal(saved.username, 'user@example.com'); assert.equal('password' in saved, false);
  const encrypted = fs.readFileSync(f.service.file); assert.equal(encrypted.includes(Buffer.from('Test-only-Private-42!')), false); assert.equal(encrypted.includes(Buffer.from('user@example.com')), false);
  assert.doesNotMatch(fs.readFileSync(f.store.file, 'utf8'), /Private-42|user@example/);
  assert.doesNotMatch(JSON.stringify(data.project(f.store.load()).snapshot), /Private-42|user@example|credentialId/);
  assert.equal(fs.statSync(f.service.file).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(path.dirname(f.service.file)).some(name => name.endsWith('.tmp')), false);
  const reopened = createBookmarkCredentials(f.args);
  assert.equal((await reopened.reveal(await f.input())).password, 'Test-only-Private-42!'); await reopened.shutdown();
});
test('updates preserve a password when omitted, preserve whitespace, and reject stale concurrent changes', async t => {
  const f = fixture(t); await f.save({ password: '  keep spaces  ' });
  const stale = await f.input({ username: 'stale' });
  await f.service.save(await f.input({ username: 'updated' }));
  assert.equal((await f.service.reveal(await f.input())).password, '  keep spaces  ');
  await assert.rejects(f.service.save(stale), /其他窗口更新/);
  await assert.rejects(f.service.save(await f.input({ username: 'x', password: '' })), /不能为空/);
  await assert.rejects(f.service.save(await f.input({ username: 'x', password: 'x'.repeat(4097) })), /4096/);
});
test('copy returns no plaintext, expires clipboard ownership, and preserves content copied later by the user', async t => {
  const f = fixture(t, { clearAfterMs: 20 }); await f.save();
  const result = await f.service.copy(await f.input({ field: 'password' }));
  assert.equal(result.copied, true); assert.equal(JSON.stringify(result).includes('Private-42'), false); assert.equal(f.contents(), 'Test-only-Private-42!');
  await new Promise(resolve => setTimeout(resolve, 35)); assert.equal(f.contents(), '');
  await f.service.copy(await f.input({ field: 'password' })); f.clipboard.writeText('My new copied text');
  await new Promise(resolve => setTimeout(resolve, 35)); assert.equal(f.contents(), 'My new copied text');
  await f.service.copy(await f.input({ field: 'username' })); assert.equal(f.contents(), 'user@example.com'); await f.service.clearClipboard(); assert.equal(f.contents(), '');
});
test('deletion leaves a version tombstone, clears copied secrets, and keeps the bookmark', async t => {
  const f = fixture(t); await f.save(); const stale = await f.input({ username: 'stale', password: 'stale' }); await f.service.copy(await f.input({ field: 'password' }));
  const deleted = await f.service.remove(await f.input()); assert.equal(deleted.exists, false); assert.equal(f.contents(), ''); assert.equal(f.store.load().bookmarks.length, 2);
  const plain = JSON.parse((await f.safeStorage.decryptStringAsync(fs.readFileSync(f.service.file))).result);
  assert.equal(plain.entries[0].password, undefined); assert.equal(plain.entries[0].username, undefined);
  await assert.rejects(f.service.save(stale), /其他窗口更新/); await assert.rejects(f.service.reveal(await f.input()), /没有已保存/);
});
test('unavailable or insecure system storage never falls back to plaintext', async t => {
  const f = fixture(t); f.safeStorage.isAsyncEncryptionAvailable = async () => false;
  await assert.rejects(f.save(), /系统安全存储不可用/); assert.equal(fs.existsSync(f.service.file), false);
  f.safeStorage.isAsyncEncryptionAvailable = async () => true; f.safeStorage.getSelectedStorageBackend = () => 'basic_text';
  await assert.rejects(f.save(), /系统安全存储不可用/); assert.equal(fs.existsSync(f.service.file), false);
});
test('corrupt and undecryptable vaults fail closed and do not overwrite the original encrypted file', async t => {
  const f = fixture(t); await f.save(); const old = fs.readFileSync(f.service.file);
  f.safeStorage.decryptStringAsync = async () => { throw Error('raw secret value'); };
  await assert.rejects(f.service.get(f.id), error => /无法解密/.test(error.message) && !error.message.includes('raw secret'));
  await assert.rejects(f.service.save({ id: f.id, username: 'replacement', password: 'new', expectedRevision: 0 }), /无法解密/);
  assert.deepEqual(fs.readFileSync(f.service.file), old);
});
test('failed encryption or disk writes retain the previous credential and sanitize errors', async t => {
  const f = fixture(t); await f.save(); const before = fs.readFileSync(f.service.file), original = f.safeStorage.encryptStringAsync, input = await f.input({ username: 'new', password: 'do-not-log' });
  f.safeStorage.encryptStringAsync = async () => { throw Error('do-not-log'); };
  await assert.rejects(f.service.save(input), error => /加密失败/.test(error.message) && !error.message.includes('do-not-log'));
  assert.deepEqual(fs.readFileSync(f.service.file), before); f.safeStorage.encryptStringAsync = original;
  t.mock.method(fs, 'renameSync', () => { throw Error('disk failure: do-not-log'); });
  await assert.rejects(f.service.save(input), error => /无法写入/.test(error.message) && !error.message.includes('do-not-log'));
  assert.deepEqual(fs.readFileSync(f.service.file), before);
  assert.equal(fs.readdirSync(path.dirname(f.service.file)).some(name => name.endsWith('.tmp')), false);
});
test('credentials remain associated through first-sync UUID alignment without uploading the local handle', async t => {
  const f = fixture(t); await f.save(); const current = f.store.load();
  const remote = data.project(current).snapshot; const originalId = current.bookmarks[0].id, nextId = 'different-device-id';
  remote.bookmarks[0].id = nextId;
  const prepared = data.prepare(current, remote, null); assert.equal(prepared.aliases.get(originalId), nextId);
  const merged = data.merge(null, prepared.snapshot, remote).snapshot;
  f.store.replace(data.materialize(merged, current, prepared.aliases), current.revision);
  const meta = await f.service.get(nextId); assert.equal(meta.username, 'user@example.com');
  assert.equal((await f.service.reveal({ id: nextId, expectedRevision: meta.revision, targetToken: meta.targetToken })).password, 'Test-only-Private-42!');
  assert.equal(f.store.load().bookmarks.find(item => item.id === nextId).credentialId, originalId);
  assert.equal(data.project(f.store.load()).snapshot.bookmarks.some(item => 'credentialId' in item), false);
});
test('a different device and conflict copies do not inherit local credentials', async t => {
  const f = fixture(t); await f.save(); const current = f.store.load(), snapshot = data.project(current).snapshot;
  snapshot.bookmarks.push({ ...snapshot.bookmarks[0], id: 'conflict-copy' });
  f.store.replace(data.materialize(snapshot, current, data.project(current).aliases), current.revision);
  assert.equal((await f.service.get('conflict-copy')).exists, false);
  const other = createBookmarkCredentials({ ...f.args, directory: path.join(f.directory, 'other-device') });
  assert.equal((await other.get(f.id)).exists, false); await other.shutdown();
});
test('archive and restore retain credentials while trashed bookmarks cannot expose passwords', async t => {
  const f = fixture(t); await f.save(); f.store.change({ action: 'archive', id: f.id }); assert.equal((await f.service.get(f.id)).exists, true);
  f.store.change({ action: 'delete', id: f.id }); await assert.rejects(f.service.get(f.id), /已删除/);
  f.store.change({ action: 'restore', id: f.id }); assert.equal((await f.service.get(f.id)).exists, true);
});
test('a changed site requires acknowledgement; a changed bookmark during encryption cancels the write', async t => {
  const f = fixture(t); await f.save(); f.store.change({ action: 'save-bookmark', id: f.id, values: { path: 'https://other.example/login' } });
  const meta = await f.service.get(f.id); assert.equal(meta.targetChanged, true); assert.equal(meta.savedTarget, 'https://example.com');
  await assert.rejects(f.service.reveal(await f.input()), /核对地址/); await assert.rejects(f.service.copy(await f.input({ field: 'password' })), /核对地址/);
  assert.equal((await f.service.reveal(await f.input({ acknowledgeTarget: true }))).password, 'Test-only-Private-42!');
  const original = f.safeStorage.encryptStringAsync;
  f.safeStorage.encryptStringAsync = async text => { const result = await original(text); f.store.change({ action: 'save-bookmark', id: f.id, values: { path: 'https://third.example' } }); return result; };
  await assert.rejects(f.save({ acknowledgeTarget: true }), /地址已更新/); assert.equal((await f.service.get(f.id)).savedTarget, 'https://example.com');
});
test('screen lock clears clipboard and invalidates an in-flight decrypt even after unlock', async t => {
  const f = fixture(t); await f.save(); await f.service.copy(await f.input({ field: 'password' }));
  const input = await f.input(), decrypt = f.safeStorage.decryptStringAsync; let release;
  f.safeStorage.decryptStringAsync = async bytes => { await new Promise(resolve => { release = resolve; }); return decrypt(bytes); };
  const pending = f.service.reveal(input); await new Promise(resolve => setImmediate(resolve));
  await f.service.lock(); assert.equal(f.contents(), ''); f.service.unlock(); release(); await assert.rejects(pending, /请求已取消/);
});
test('random generation uses bounded length and all selected character classes', async t => {
  const f = fixture(t), passwords = new Set();
  for (let i = 0; i < 20; i++) { const { password } = f.service.generate(); assert.equal(password.length, 20); assert.match(password, /[A-Z]/); assert.match(password, /[a-z]/); assert.match(password, /[2-9]/); assert.match(password, /[!@#$%*\-_=+?]/); passwords.add(password); }
  assert.equal(passwords.size, 20); assert.equal(fs.existsSync(f.service.file), false);
});
test('credential IPC rejects unrelated windows and rechecks authorization after asynchronous operations', async t => {
  const f = fixture(t), handlers = new Map(); let trusted = true;
  const event = { senderFrame: {}, sender: { isDestroyed: () => false } };
  registerBookmarkCredentialsIpc({ ipcMain: { handle: (key, fn) => handlers.set(key, fn) }, service: f.service, trusted: e => trusted && e === event });
  await assert.rejects(handlers.get('bookmarkCredentials:get')({}, f.id), /只能从书签/);
  const encrypt = f.safeStorage.encryptStringAsync, input = await f.input({ username: 'name', password: 'new-secret' });
  f.safeStorage.encryptStringAsync = async text => { trusted = false; return encrypt(text); };
  await assert.rejects(handlers.get('bookmarkCredentials:save')(event, input), /只能从书签/); assert.equal(fs.existsSync(f.service.file), false);
});
test('an older clipboard expiry cannot clear a newer copy while clipboard APIs are asynchronous', async t => {
  const f = fixture(t); await f.save(); await f.service.copy(await f.input({ field: 'password' }));
  const originalRead = f.clipboard.readText; let finishRead, finishWrite;
  f.clipboard.readText = () => new Promise(resolve => { const value = originalRead(); finishRead = () => resolve(value); });
  const clearing = f.service.clearClipboard();
  const originalWrite = f.clipboard.writeText;
  f.clipboard.writeText = text => { originalWrite(text); return new Promise(resolve => { finishWrite = resolve; }); };
  const copying = f.service.copy(await f.input({ field: 'username' })); await new Promise(resolve => setImmediate(resolve));
  finishRead(); await clearing; assert.equal(f.contents(), 'user@example.com'); finishWrite(); await copying;
  f.clipboard.readText = originalRead; f.clipboard.writeText = originalWrite;
});
