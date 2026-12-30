const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createWorkspace } = require('../electron/workspace');
const { createTextCapture, formatEntry } = require('../electron/text-capture');

function fakeClipboard(initial = { text: '原剪贴板', html: '<b>原剪贴板</b>' }) {
  const state = { ...initial };
  return { state,
    availableFormats: () => Object.keys(state).filter(key => state[key]).map(key => key === 'text' ? 'text/plain' : `text/${key}`),
    readText: () => state.text || '', readHTML: () => state.html || '', readRTF: () => state.rtf || '',
    readImage: () => ({ isEmpty: () => true }),
    writeText: text => { for (const key of Object.keys(state)) delete state[key]; state.text = text; },
    write: data => { for (const key of Object.keys(state)) delete state[key]; Object.assign(state, data); },
    clear: () => { for (const key of Object.keys(state)) delete state[key]; } };
}

function setup(t, { selection = '选中的一段文字\n第二行', app = 'Safari', title = '设计文档', url = 'https://example.com/doc', trusted = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-capture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = createWorkspace(root);
  const clipboard = fakeClipboard();
  const commands = [];
  const run = (command, args, _options, done) => {
    commands.push([command, args]);
    if (args.includes('-l')) { if (selection) clipboard.writeText(selection); done(null, JSON.stringify({ app, title }), ''); }
    else done(null, url, '');
  };
  const prompts = [];
  const systemPreferences = { isTrustedAccessibilityClient: prompt => { prompts.push(prompt); return trusted; } };
  const capture = createTextCapture({ clipboard, systemPreferences, getWorkspace: () => workspace, platform: 'darwin', run,
    now: () => new Date(2026, 11, 30, 9, 5), wait: async () => {} });
  return { workspace, clipboard, capture, commands, prompts };
}

test('formats a capture as a quote with its source', () => {
  assert.equal(formatEntry({ text: 'a\n\nb', app: 'Safari', title: '页 [1]', url: 'https://x.com/a b', time: new Date(2026, 0, 1, 8, 3) }),
    '## 08:03 · Safari\n\n> a\n>\n> b\n\n来源：[页 1](<https://x.com/a b>)\n');
  assert.equal(formatEntry({ text: 'a', app: 'WeChat', title: '群聊', time: new Date(2026, 0, 1, 8, 3) }), '## 08:03 · WeChat\n\n> a\n\n来源：WeChat · 群聊\n');
});

test('captures the selection into the daily note and restores the clipboard', async t => {
  const { workspace, clipboard, capture, commands } = setup(t);
  const result = await capture.capture();
  assert.equal(result.success, true);
  assert.equal(result.path, 'Inbox/Captures/摘录 2026-12-30.md');
  assert.equal(workspace.read(result.path), '# 摘录 2026-12-30\n\n## 09:05 · Safari\n\n> 选中的一段文字\n> 第二行\n\n来源：[设计文档](<https://example.com/doc>)\n');
  assert.deepEqual(clipboard.state, { text: '原剪贴板', html: '<b>原剪贴板</b>' });
  assert.equal(commands.length, 2);
  await capture.capture();
  assert.equal((workspace.read(result.path).match(/## 09:05/g) || []).length, 2);
});

test('reports an empty selection and missing accessibility permission without writing', async t => {
  const empty = setup(t, { selection: '' });
  assert.equal((await empty.capture.capture()).code, 'EMPTY');
  assert.deepEqual(empty.clipboard.state, { text: '原剪贴板', html: '<b>原剪贴板</b>' });
  const denied = setup(t, { trusted: false });
  const result = await denied.capture.capture();
  assert.equal(result.code, 'ACCESSIBILITY');
  assert.deepEqual(denied.prompts, [false, true]);
  assert.equal(denied.commands.length, 0);
  assert.deepEqual(denied.clipboard.state, { text: '原剪贴板', html: '<b>原剪贴板</b>' });
});
