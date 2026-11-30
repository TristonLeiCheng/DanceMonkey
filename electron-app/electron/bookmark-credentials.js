const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomInt, createHash } = require('node:crypto');

const MAX_BYTES = 16 * 1024 * 1024;
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (message, code = 'BOOKMARK_CREDENTIALS') => Object.assign(Error(message), { code });
function createBookmarkCredentials({ directory, store, safeStorage, clipboard, onChanged = () => {}, clearAfterMs = 30000 }) {
  const file = path.join(directory, 'credentials.enc');
  let tail = Promise.resolve(), stopping = false, locked = false, epoch = 0, clipboardTimer, clipboardHash = null, clipboardGeneration = 0;
  function emit(id, revision) { try { onChanged({ id, revision }); } catch {} }
  function serial(operation) {
    if (stopping) return Promise.reject(fail('应用正在退出，请稍后重试'));
    const started = epoch;
    const pending = tail.then(() => { if (locked || started !== epoch) throw fail('屏幕锁定后密码请求已取消，请重新打开面板'); return operation(); });
    tail = pending.catch(() => {});
    return pending;
  }
  async function available() {
    try {
      if (safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false;
      return typeof safeStorage.isAsyncEncryptionAvailable === 'function' && await safeStorage.isAsyncEncryptionAvailable();
    } catch { return false; }
  }
  async function requireStorage() {
    if (!await available()) throw fail('系统安全存储不可用，无法保存或读取密码。请检查系统钥匙串；不会改为明文保存。');
  }
  function bookmark(id) {
    if (locked) throw fail('屏幕已锁定，无法访问密码');
    if (typeof id !== 'string' || !/^[\w:-]{1,100}$/.test(id)) throw fail('书签标识无效');
    const library = store.load(), item = library.bookmarks.find(row => row.id === id && !row.deletedAt);
    if (!item) throw fail('书签已删除或发生变化，请刷新后重新打开密码面板');
    if (item.credentialId != null && (typeof item.credentialId !== 'string' || !/^[\w:-]{1,100}$/.test(item.credentialId))) throw fail('书签密码关联无效，请检查本机书签数据');
    const kind = library.types.find(type => type.id === item.typeId)?.kind;
    let target = item.path;
    if (kind === 'web') { try { target = new URL(item.path).origin; } catch { throw fail('书签网址无效'); } }
    return { id: item.id, key: item.credentialId || item.id, name: item.name, target: `${kind}:${target}`, displayTarget: target || '尚未关联本机路径', epoch };
  }
  function metadata(ref, entry) {
    const exists = !!entry && !entry.deletedAt;
    return { id: ref.id, name: ref.name, exists, revision: entry?.revision || 0, username: exists ? entry.username : '',
      updatedAt: entry?.updatedAt || null, targetToken: digest(ref.target), currentTarget: ref.displayTarget,
      savedTarget: exists ? entry.displayTarget : '', targetChanged: exists && entry.target !== ref.target,
      clearAfterSeconds: Math.ceil(clearAfterMs / 1000) };
  }
  function guard(ref, authorize = () => {}) {
    authorize();
    if (locked || ref.epoch !== epoch) throw fail('屏幕锁定后密码请求已取消，请重新打开面板');
    const latest = bookmark(ref.id);
    if (latest.key !== ref.key || latest.target !== ref.target) throw fail('书签地址已更新，请重新打开密码面板核对');
  }
  function checkVersion(input, ref, entry) {
    if (!Number.isSafeInteger(input?.expectedRevision) || input.expectedRevision !== (entry?.revision || 0)) throw fail('账号密码已在其他窗口更新，请重新读取后再操作');
    if (input.targetToken !== digest(ref.target)) throw fail('书签地址已更新，请重新打开密码面板核对');
  }
  function requireAcknowledgement(input, ref, entry) {
    if (entry?.target !== ref.target && input.acknowledgeTarget !== true) throw fail('书签地址与保存密码时不同，请先核对地址');
  }
  async function read() {
    await requireStorage();
    if (!fs.existsSync(file)) return { version: 1, entries: [] };
    try {
      if (fs.statSync(file).size > MAX_BYTES) throw Error('size');
      const decrypted = await safeStorage.decryptStringAsync(fs.readFileSync(file));
      const state = JSON.parse(decrypted.result);
      if (state.version !== 1 || !Array.isArray(state.entries) || state.entries.length > 10000) throw Error('format');
      const keys = new Set();
      for (const entry of state.entries) {
        if (!entry || typeof entry.id !== 'string' || !/^[\w:-]{1,100}$/.test(entry.id) || keys.has(entry.id) || !Number.isSafeInteger(entry.revision) || entry.revision < 1 || typeof entry.updatedAt !== 'string') throw Error('record');
        keys.add(entry.id);
        if (!entry.deletedAt && (typeof entry.username !== 'string' || entry.username.length > 1024 || typeof entry.password !== 'string' || !entry.password || entry.password.length > 4096 || typeof entry.target !== 'string' || typeof entry.displayTarget !== 'string')) throw Error('contents');
      }
      return state;
    } catch { throw fail('无法解密本机密码库，原文件已保留。请检查系统钥匙串和 credentials.enc；不要覆盖或删除该文件。'); }
  }
  async function write(state, verify) {
    await requireStorage();
    let encrypted;
    try { encrypted = await safeStorage.encryptStringAsync(JSON.stringify(state)); }
    catch { throw fail('密码加密失败，原有账号密码未改变，请检查系统钥匙串'); }
    if (!Buffer.isBuffer(encrypted) || !encrypted.length || encrypted.length > MAX_BYTES) throw fail('加密结果无效或密码库过大，原有数据未改变');
    verify();
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch { throw fail('无法写入加密密码库，原有数据未改变，请检查磁盘空间和目录权限'); }
    finally { if (fs.existsSync(temporary)) { try { fs.unlinkSync(temporary); } catch {} } }
  }
  function get(id, authorize) {
    return serial(async () => {
      const ref = bookmark(id), state = await read(); guard(ref, authorize);
      return metadata(ref, state.entries.find(entry => entry.id === ref.key));
    });
  }
  function save(input, authorize) {
    return serial(async () => {
      const ref = bookmark(input?.id), state = await read(), old = state.entries.find(entry => entry.id === ref.key);
      guard(ref, authorize); checkVersion(input, ref, old);
      if (old && !old.deletedAt) requireAcknowledgement(input, ref, old);
      if (typeof input.username !== 'string' || input.username.length > 1024 || /[\r\n\0]/.test(input.username)) throw fail('账号最多 1024 个字符，且不能包含换行');
      if (input.password !== undefined && (typeof input.password !== 'string' || !input.password.length || input.password.length > 4096 || input.password.includes('\0'))) throw fail('密码不能为空，且最多 4096 个字符');
      const password = input.password === undefined ? old && !old.deletedAt && old.password : input.password;
      if (!password) throw fail('请填写要保存的密码');
      const next = { id: ref.key, revision: (old?.revision || 0) + 1, username: input.username, password,
        target: ref.target, displayTarget: ref.displayTarget, updatedAt: new Date().toISOString(), deletedAt: null };
      state.entries = [...state.entries.filter(entry => entry.id !== ref.key), next];
      await write(state, () => guard(ref, authorize)); emit(ref.id, next.revision);
      return metadata(ref, next);
    });
  }
  function remove(input, authorize) {
    return serial(async () => {
      const ref = bookmark(input?.id), state = await read(), old = state.entries.find(entry => entry.id === ref.key);
      guard(ref, authorize); checkVersion(input, ref, old);
      if (!old || old.deletedAt) throw fail('此书签没有已保存的账号密码');
      const next = { id: ref.key, revision: old.revision + 1, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      state.entries = state.entries.map(entry => entry.id === ref.key ? next : entry);
      await write(state, () => guard(ref, authorize)); await clearClipboard(); emit(ref.id, next.revision);
      return metadata(ref, next);
    });
  }
  async function secret(input, authorize) {
    const ref = bookmark(input?.id), state = await read(), entry = state.entries.find(entry => entry.id === ref.key);
    guard(ref, authorize); checkVersion(input, ref, entry);
    if (!entry || entry.deletedAt) throw fail('此书签没有已保存的账号密码');
    requireAcknowledgement(input, ref, entry);
    return entry;
  }
  function reveal(input, authorize) { return serial(async () => ({ password: (await secret(input, authorize)).password })); }
  async function clearClipboard() {
    clearTimeout(clipboardTimer);
    const hash = clipboardHash, generation = ++clipboardGeneration; clipboardHash = null;
    if (!hash) return;
    try {
      const current = await clipboard.readText();
      if (generation === clipboardGeneration && digest(current) === hash) await clipboard.clear();
    } catch { /* Clipboard ownership may change while another application exits. */ }
  }
  function copy(input, authorize) {
    return serial(async () => {
      if (!['username', 'password'].includes(input?.field)) throw fail('复制字段无效');
      const started = epoch;
      const entry = await secret(input, authorize), value = entry[input.field];
      if (!value) throw fail('未保存账号');
      // Claim ownership before the async clipboard write: an older expiry may
      // already be awaiting readText and must not clear this newer copy.
      const claim = ++clipboardGeneration, previousHash = clipboardHash;
      clearTimeout(clipboardTimer);
      try { await clipboard.writeText(value); }
      catch {
        if (claim === clipboardGeneration && previousHash) {
          clipboardTimer = setTimeout(() => { void clearClipboard(); }, clearAfterMs); clipboardTimer.unref?.();
        }
        throw fail('无法写入系统剪贴板，请重试');
      }
      clipboardHash = digest(value);
      if (locked || started !== epoch) { await clearClipboard(); throw fail('屏幕锁定后密码请求已取消'); }
      clipboardTimer = setTimeout(() => { void clearClipboard(); }, clearAfterMs); clipboardTimer.unref?.();
      return { copied: true, clearAfterSeconds: Math.ceil(clearAfterMs / 1000) };
    });
  }
  function generate(authorize = () => {}) {
    authorize();
    if (locked || stopping) throw fail('当前无法生成密码，请重新打开书签页面');
    const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%*-_=+?'];
    const chars = groups.map(group => group[randomInt(group.length)]), alphabet = groups.join('');
    while (chars.length < 20) chars.push(alphabet[randomInt(alphabet.length)]);
    for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    return { password: chars.join('') };
  }
  return { file, get, save, remove, reveal, copy, generate, available, clearClipboard,
    lock() { locked = true; epoch++; return clearClipboard(); },
    unlock() { locked = false; },
    async shutdown() { stopping = true; await tail; await clearClipboard(); },
    resume() { stopping = false; },
  };
}
module.exports = { createBookmarkCredentials };
