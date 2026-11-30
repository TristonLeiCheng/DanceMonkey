// Manual UI acceptance: real main/preload/UI/storage, isolated crypto + clipboard.
// No real credentials, OS keychain writes, external traffic or user clipboard access.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
if (!process.env.DM_E2E_ROOT) throw Error('Credential UI tests require DM_E2E_ROOT');
const root = fs.realpathSync(process.env.DM_E2E_ROOT);
const keyFile = path.join(root, 'test-crypto-key.bin');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' });
const key = fs.readFileSync(keyFile);
const storage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async text => { const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(text), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]); },
  decryptStringAsync: async bytes => { const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28)); return { result: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(), shouldReEncrypt: false }; },
};
let clip = '';
const clipboard = { writeText: text => { clip = text; }, readText: () => clip, clear: () => { clip = ''; } };
const file = path.join(root, 'app-data/DanceMonkey/config.json');
if (!fs.existsSync(file)) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ quickLinksSeeded: true, quickLinks: [{ name: '密码功能验收', path: 'https://example.com/account', group: '测试书签' }] }));
}
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain), loaded = originalLoad.call(this, request, parent, isMain);
  if (resolved.endsWith('/electron/bookmark-credentials.js')) return { ...loaded, createBookmarkCredentials: options => loaded.createBookmarkCredentials({ ...options, safeStorage: storage, clipboard }) };
  if (resolved.endsWith('/electron/system-proxy.js')) return { ...loaded, fetchWithSystemProxy: async (url, init) => { if (new URL(url).hostname === '127.0.0.1') return globalThis.fetch(url, init); throw Error('验收环境禁止外部网络'); } };
  return loaded;
};
require('../../electron/main.js');
