const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function fixture({ exists = true, targetChanged = false, desktop = true } = {}) {
  let state = { id: 'bookmark-id', name: 'Bookmark <unsafe>', exists, revision: exists ? 1 : 0, username: exists ? 'saved-user' : '', targetToken: 'token', currentTarget: 'https://example.com', savedTarget: targetChanged ? 'https://previous.example' : 'https://example.com', targetChanged, updatedAt: '2026-11-21T00:00:00Z', clearAfterSeconds: 30 };
  let password = 'Existing-test-secret', failSave = false, revealWait, hideCallback, changeCallback, rendered = '', ui;
  const calls = [], windowEvents = new Map(), documentEvents = new Map(), timers = new Map(); let nextTimer = 1;
  const fields = { account: { value: '', type: 'text' }, draft: { value: '', type: 'password' }, stored: { value: '', type: 'password' }, ack: { checked: false } };
  const form = { reportValidity: () => true, contains: () => true,
    querySelector: selector => ({ '[name="credentialUsername"]': fields.account, '[name="credentialPassword"]': fields.draft, '[data-bmc-stored]': fields.stored, '[data-bmc-ack]': fields.ack }[selector] || null), querySelectorAll: () => Object.values(fields) };
  const scope = { querySelector: selector => selector === '[data-bmc-form]' ? form : null };
  const document = { activeElement: null, querySelector: scope.querySelector, querySelectorAll: () => Object.values(fields), addEventListener: (event, fn) => documentEvents.set(event, fn) };
  const service = { get: async () => { calls.push(['get']); return structuredClone(state); }, save: async input => {
    calls.push(['save', structuredClone(input)]); if (failSave) throw Error('磁盘写入失败');
    state = { ...state, exists: true, revision: state.revision + 1, username: input.username }; password = input.password ?? password; return structuredClone(state);
  }, reveal: async () => { calls.push(['reveal']); if (revealWait) await revealWait; return { password }; }, copy: async input => { calls.push(['copy', structuredClone(input)]); return { copied: true, clearAfterSeconds: 30 }; },
    generate: async () => ({ password: 'Generated-Only-Secret' }), remove: async () => { calls.push(['remove']); state = { ...state, exists: false, username: '', revision: state.revision + 1 }; return structuredClone(state); },
    onHide: fn => { hideCallback = fn; }, onChanged: fn => { changeCallback = fn; },
  };
  const context = vm.createContext({ window: { addEventListener: (event, fn) => windowEvents.set(event, fn) }, document,
    setTimeout: (fn, delay) => { const id = nextTimer++; timers.set(id, { fn, delay }); return id; }, clearTimeout: id => timers.delete(id) });
  vm.runInContext(fs.readFileSync(require.resolve('../src/bookmark-credentials-ui'), 'utf8'), context);
  const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  ui = context.window.DMBookmarkCredentialsUI.create(desktop ? { bookmarkCredentials: service } : {}, { esc, attr: esc, rerender() { if (ui) { rendered = ui.renderModal(); ui.bind(scope); } } });
  const click = action => ui.handleClick({ target: { closest: () => ({ dataset: { bmcAction: action } }) }, preventDefault() {}, stopPropagation() {} });
  return { ui, click, calls, fields, document, timers, html: () => rendered, open: () => ui.open({ id: state.id, name: state.name }), fail: value => { failSave = value; },
    enter(account, secret) { fields.account.value = account; fields.account.oninput(); fields.draft.value = secret; fields.draft.oninput(); },
    async submit() { form.onsubmit({ preventDefault() {} }); await new Promise(resolve => setImmediate(resolve)); },
    blur: () => windowEvents.get('blur')(), hide: () => hideCallback(), changed: (revision = state.revision + 1) => changeCallback({ id: state.id, revision }),
    delayReveal(promise) { revealWait = promise; },
  };
}
test('opening reads metadata only, masks secrets, and renders bookmark labels safely', async () => {
  const f = fixture(); await f.open(); assert.deepEqual(f.calls, [['get']]); assert.match(f.html(), /Bookmark &lt;unsafe>/);
  assert.doesNotMatch(f.html(), /Existing-test-secret/); assert.equal(f.fields.stored.value, ''); assert.match(f.html(), /type="password"/);
});
test('new credentials save only through their dedicated API and clear the password draft after success', async () => {
  const f = fixture({ exists: false }); await f.open(); f.enter('new-user', 'new-local-secret'); await f.submit();
  const saved = f.calls.find(call => call[0] === 'save')[1]; assert.equal(saved.password, 'new-local-secret'); assert.equal(saved.username, 'new-user');
  assert.equal(saved.id, 'bookmark-id'); assert.equal(f.fields.draft.value, ''); assert.match(f.html(), /加密保存/); assert.doesNotMatch(f.html(), /new-local-secret/);
});
test('an unchanged blank password is omitted during account updates and failed saves retain drafts', async () => {
  const f = fixture(); await f.open(); f.enter('renamed-user', ''); await f.submit(); assert.equal('password' in f.calls.find(call => call[0] === 'save')[1], false);
  f.fail(true); f.enter('retry-user', 'retry-secret'); await f.submit(); assert.match(f.html(), /磁盘写入失败/); assert.equal(f.fields.draft.value, 'retry-secret');
});
test('saved password is fetched only on reveal, never interpolated into HTML, and hidden after blur or timeout', async () => {
  const f = fixture(); await f.open(); await f.click('reveal'); assert.equal(f.fields.stored.value, 'Existing-test-secret'); assert.doesNotMatch(f.html(), /Existing-test-secret/);
  f.blur(); assert.equal(f.fields.stored.value, '');
  await f.click('reveal'); const timer = [...f.timers.values()].find(timer => timer.delay === 20000); assert.ok(timer); timer.fn(); assert.equal(f.fields.stored.value, '');
});
test('blur while decryption is pending prevents late plaintext from being rendered', async () => {
  const f = fixture(); await f.open(); let resolve; f.delayReveal(new Promise(done => { resolve = done; }));
  const pending = f.click('reveal'); f.blur(); resolve(); await pending; assert.equal(f.fields.stored.value, '');
});
test('copy remains in main process; closing or screen lock clears fields and drops late responses', async () => {
  const f = fixture(); await f.open(); await f.click('copy-password'); assert.equal(f.calls.some(call => call[0] === 'reveal'), false); assert.match(f.html(), /30 秒后清理/);
  f.enter('account', 'unsaved-password'); let resolve; f.delayReveal(new Promise(done => { resolve = done; })); const pending = f.click('reveal');
  f.hide(); resolve(); await pending; assert.equal(f.ui.isOpen(), false); assert.equal(f.fields.draft.value, ''); assert.equal(f.fields.stored.value, ''); assert.equal(f.ui.renderModal(), '');
});
test('changed addresses keep reveal, copy and save disabled until explicitly acknowledged', async () => {
  const f = fixture({ targetChanged: true }); await f.open(); assert.match(f.html(), /https:\/\/previous.example/); assert.match(f.html(), /data-bmc-action="reveal"[^>]*disabled/);
  f.fields.ack.checked = true; f.fields.ack.onchange(); assert.doesNotMatch(f.html(), /data-bmc-action="reveal"[^>]*disabled/);
  await f.click('copy-password'); assert.equal(f.calls.find(call => call[0] === 'copy')[1].acknowledgeTarget, true);
});
test('password generation remains a draft until saved and deletion requires its own confirmation', async () => {
  const f = fixture(); await f.open(); await f.click('generate'); assert.equal(f.fields.draft.value, 'Generated-Only-Secret'); assert.equal(f.calls.some(call => call[0] === 'save'), false);
  await f.click('delete'); assert.match(f.html(), /删除后不可撤销/); assert.equal(f.calls.some(call => call[0] === 'remove'), false);
  await f.click('cancel-delete'); await f.click('delete'); await f.click('confirm-delete'); assert.equal(f.calls.filter(call => call[0] === 'remove').length, 1); assert.match(f.html(), /书签已保留/);
});
test('browser preview explains desktop encryption without offering insecure password persistence', async () => {
  const f = fixture({ desktop: false }); await f.open(); assert.match(f.html(), /不会写入浏览器存储/); assert.doesNotMatch(f.html(), /name="credentialPassword"/);
});
test('leaving the bookmark page clears sensitive state and repeated opening never revives drafts', async () => {
  const f = fixture(); await f.open(); f.enter('draft-account', 'draft-secret'); await f.click('reveal'); f.ui.deactivate();
  assert.equal(f.ui.renderModal(), ''); assert.equal(f.fields.stored.value, ''); assert.equal(f.fields.draft.value, '');
  await f.open(); assert.equal(f.fields.draft.value, ''); assert.equal(f.fields.stored.value, '');
});
test('late notifications from the same save are ignored, while newer changes still warn', async () => {
  const f = fixture(); await f.open(); f.enter('updated', ''); await f.submit(); f.changed(2);
  assert.doesNotMatch(f.html(), /重新读取后再操作/); f.changed(3); assert.match(f.html(), /重新读取后再操作/);
});
