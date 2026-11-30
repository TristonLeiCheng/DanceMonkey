const syncData = require('./bookmarks-sync-data');
const REMOTE_PATH = '.dancemonkey/bookmarks.v1.json';
const MAX_BYTES = 900000;
const API_VERSION = '2022-11-28';
function binding(input) {
  const owner = String(input?.owner || '').trim(), repo = String(input?.repo || '').trim(), branch = String(input?.branch || '').trim();
  if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(owner) || !/^[a-z\d._-]{1,100}$/i.test(repo) || ['.', '..'].includes(repo)) throw Error('请选择有效的 GitHub 仓库');
  if (!branch || branch.length > 200 || /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(branch) || branch.includes('..') || branch.includes('@{') || branch.startsWith('/') || branch.endsWith('/') || branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock') || part.endsWith('.'))) throw Error('分支名称无效');
  return { owner, repo, branch };
}
async function boundedJson(response) {
  const limit = MAX_BYTES * 2;
  if (Number(response.headers?.get('content-length')) > limit) throw Error('远端响应过大，已停止同步');
  let bytes = 0, chunks = [];
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) { await reader.cancel(); throw Error('远端响应过大，已停止同步'); }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
  } else {
    const text = await response.text(); bytes = Buffer.byteLength(text);
    if (bytes > limit) throw Error('远端响应过大，已停止同步');
    chunks = [Buffer.from(text)];
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('GitHub 返回了无效数据，未覆盖本地书签'); }
}
function createBookmarksGitHub({ fetch }) {
  async function request(auth, target, { method = 'GET', body, signal } = {}) {
    const token = await auth.getToken();
    signal?.throwIfAborted();
    let response;
    try {
      response = await fetch(`https://api.github.com${target}`, { method, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
        headers: { 'User-Agent': 'DanceMonkey-Bookmarks/1.0', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': API_VERSION, Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw Error('书签同步网络不可用，本地修改已保留；联网后可重试'); }
    return response;
  }
  function url(input) {
    const b = binding(input);
    return `/repos/${encodeURIComponent(b.owner)}/${encodeURIComponent(b.repo)}/contents/${REMOTE_PATH}`;
  }
  async function verify(auth, input) {
    const b = binding(input), info = await auth.repository(b);
    if (!info.private) throw Error('书签仅支持私有仓库；仓库已公开时同步会暂停');
    return b;
  }
  async function read(auth, input, signal) {
    const b = await verify(auth, input);
    const response = await request(auth, `${url(b)}?ref=${encodeURIComponent(b.branch)}`, { signal });
    if (response.status === 404) {
      // A missing branch or revoked repository must never be treated as an empty library.
      const branch = await request(auth, `/repos/${encodeURIComponent(b.owner)}/${encodeURIComponent(b.repo)}/branches/${encodeURIComponent(b.branch)}`, { signal });
      if (branch.status !== 200) throw Error('同步分支不存在或无权访问，请选择已有分支（空仓库请先创建 README）');
      return { sha: null, snapshot: syncData.empty() };
    }
    if (!response.ok) throw Error(response.status === 403 || response.status === 429 ? 'GitHub 访问受限或请求过于频繁，请稍后重试' : `读取书签失败（HTTP ${response.status}），本地修改已保留`);
    const body = await boundedJson(response);
    if (body.type !== 'file' || body.encoding !== 'base64' || body.path !== REMOTE_PATH || body.size > MAX_BYTES || !/^[a-f\d]{40,64}$/i.test(body.sha || '') || typeof body.content !== 'string') throw Error('远端书签文件无效或超过 900 KB，已停止同步');
    const encoded = body.content.replace(/\s/g, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw Error('远端书签编码无效');
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.length > MAX_BYTES) throw Error('书签库超过 900 KB，暂不支持同步');
    let snapshot;
    try { snapshot = JSON.parse(decoded.toString('utf8')); } catch { throw Error('远端书签文件已损坏，未覆盖本地数据'); }
    return { sha: body.sha, snapshot: syncData.validate(snapshot) };
  }
  async function write(auth, input, snapshot, sha, signal) {
    syncData.validate(snapshot);
    const b = await verify(auth, input);
    const text = JSON.stringify(snapshot);
    if (Buffer.byteLength(text) > MAX_BYTES) throw Error('书签库超过 900 KB，暂不支持同步');
    const response = await request(auth, url(b), { method: 'PUT', signal, body: {
      message: 'Sync DanceMonkey bookmarks', content: Buffer.from(text).toString('base64'), branch: b.branch, ...(sha ? { sha } : {}),
    } });
    if (response.status === 409 || response.status === 422) throw Error('远端书签已变化或分支拒绝写入，请重新预览后同步');
    if (![200, 201].includes(response.status)) throw Error(`书签上传失败（HTTP ${response.status}），本地修改已保留`);
    const result = await boundedJson(response);
    if (!/^[a-f\d]{40,64}$/i.test(result.content?.sha || '')) throw Error('未能确认远端保存结果，请重试同步；本地修改已保留');
    return { sha: result.content.sha };
  }
  return { read, write, verify };
}
module.exports = { createBookmarksGitHub, binding, REMOTE_PATH, MAX_BYTES };
