const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function fixture({ connected = true, binding = null } = {}) {
  let status = { phase: 'local', connected, binding, initialized: false, pendingCount: 1 }, change, failRepositories = false;
  const calls = [], controls = {}, fields = [];
  const modal = { querySelector: selector => controls[selector] || null, querySelectorAll: () => fields, contains: () => true };
  const root = { querySelector: () => modal };
  const context = vm.createContext({ window: {}, document: { activeElement: null, querySelector: () => null } });
  vm.runInContext(fs.readFileSync(require.resolve('../src/bookmarks-sync-ui'), 'utf8'), context);
  const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  const preview = { id: 'p', firstSync: false, upload: [], download: [], notes: [], conflicts: [{ key: 'bookmarks:abc', collection: 'bookmarks', name: '<img>', fields: ['name'], local: { name: 'Local' }, remote: { name: 'Remote' }, options: ['local', 'remote', 'both'] }] };
  const ui = context.window.DMBookmarksSyncUI.create({ githubSync: { repositories: async () => failRepositories ? { success: false, error: '登录过期' } : { success: true, repositories: [{ owner: 'me', repo: 'private', fullName: 'me/private', defaultBranch: 'trunk' }] } },
    bookmarksSync: { status: async () => status, onChanged: fn => { change = fn; },
      configure: async value => { calls.push(['configure', value]); status = { ...status, binding: value, phase: 'setup' }; },
      preview: async () => preview, apply: async value => { calls.push(['apply', value]); status.initialized = true; status.phase = 'synced'; },
      sync: async () => ({ phase: 'conflict' }), unbind: async () => { calls.push(['unbind']); status.binding = null; },
      backups: async () => [{ id: 'backup', createdAt: '2026-11-21T00:00:00Z' }], restore: async id => { calls.push(['restore', id]); },
    } }, { esc, attr: esc, rerender() {}, changed: async value => calls.push(['changed', value]), openSettings: async () => calls.push(['settings']) });
  const click = (action, backup) => ui.handleClick({ target: { closest: () => ({ dataset: { bmsAction: action, backup } }) }, preventDefault() {}, stopPropagation() {} });
  return { ui, click, calls, controls, fields, bind: () => ui.bind(root), change: payload => change(payload), fail: () => { failRepositories = true; } };
}
test('unconnected state guides to existing GitHub settings without asking for raw credentials', async () => {
  const f = fixture({ connected: false }); await f.click('open'); assert.match(f.ui.renderModal(), /连接 GitHub/); assert.doesNotMatch(f.ui.renderModal(), /type="password"/);
  await f.click('settings'); assert.equal(f.calls[0][0], 'settings'); assert.equal(f.ui.renderModal(), '');
});
test('private repository list unwraps existing IPC envelope and retains its actual default branch', async () => {
  const f = fixture(); await f.click('open'); assert.match(f.ui.renderModal(), /me\/private/); assert.match(f.ui.renderModal(), /value="trunk"/);
  await f.click('configure'); assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])), ['configure', { owner: 'me', repo: 'private', branch: 'trunk' }]);
  assert.match(f.ui.renderModal(), /预览首次合并/); assert.match(f.ui.renderModal(), /data-bms-auto[^>]*disabled/);
});
test('repository API failures display the original actionable error', async () => {
  const f = fixture(); f.fail(); await f.click('open'); assert.match(f.ui.renderModal(), /登录过期/);
});
test('conflict preview escapes titles, requires choices, and submits the reviewed plan', async () => {
  const f = fixture({ binding: { owner: 'me', repo: 'private', branch: 'main' } });
  await f.click('open'); await f.click('preview'); const html = f.ui.renderModal(); assert.match(html, /&lt;img>/); assert.match(html, /data-bms-action="apply"[^>]*disabled/);
  const choice = { dataset: { bmsChoice: 'bookmarks:abc' }, value: 'both' }; f.fields.push(choice); f.bind(); choice.onchange();
  assert.doesNotMatch(f.ui.renderModal(), /data-bms-action="apply"[^>]*disabled/);
  await f.click('apply'); assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])), ['apply', { id: 'p', choices: { 'bookmarks:abc': 'both' } }]);
  assert.match(f.ui.renderModal(), /书签同步完成/);
});
test('disconnect and backup restore require a concrete in-app confirmation', async () => {
  const f = fixture({ binding: { owner: 'me', repo: 'private', branch: 'main' } }); await f.click('open'); await f.click('unbind');
  assert.equal(f.calls.length, 0); assert.match(f.ui.renderModal(), /本机和远端书签都会保留/); await f.click('confirm'); assert.equal(f.calls[0][0], 'unbind');
  await f.click('restore', 'backup'); assert.equal(f.calls.length, 1); await f.click('confirm'); assert.equal(f.calls[1][0], 'restore'); assert.equal(f.calls[1][1], 'backup');
});
