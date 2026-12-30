const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createWorkspace } = require('../electron/workspace');
const { createInboxTriage, validateSuggestions, parseJson } = require('../electron/inbox-triage');
const htmlNotes = require('../src/html-note-model');

function vault(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-inbox-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = createWorkspace(root);
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
  put('Journal/Stickies/会议想法.md', '<!-- lumen-quick-note:abc -->\n<!-- dm-quick-note-type:meeting -->\n周会上说项目计划要更新排期，记得通知设计。');
  put('Journal/Stickies/密码.md', '---\nsensitivity: sensitive\n---\n不要发送');
  put('Inbox/Captures/截图说明.md', '# 截图\n报销流程截图');
  put('工作/项目/项目计划.md', '# 项目计划');
  put('工作/会议/.keep', '');
  put('生活/购物.md', '# 购物');
  put('Templates/周报.md', '# 模板');
  return { root, workspace };
}

function fakeAi(reply) {
  const calls = [];
  return { calls, cancel: id => calls.push({ cancel: id }),
    chat: async (payload, onChunk) => { calls.push(payload); onChunk('x'); return typeof reply === 'function' ? reply(payload) : reply; } };
}

test('inbox lists quick notes and captures, excluding sensitive notes', t => {
  const { workspace } = vault(t);
  const triage = createInboxTriage({ aiService: fakeAi('') });
  const listing = triage.list(workspace);
  assert.deepEqual(listing.roots, ['Journal/Stickies', 'Inbox/Captures', 'Inbox']);
  assert.deepEqual(listing.items.map(item => item.path).sort(), ['Inbox/Captures/截图说明.md', 'Journal/Stickies/会议想法.md']);
  assert.equal(listing.skipped, 1);
  assert.match(listing.items.find(item => item.path.endsWith('会议想法.md')).excerpt, /^周会上说项目计划/);
});

test('suggestions only send inbox text, real folders and note paths, and drop invented targets', async t => {
  const { workspace } = vault(t);
  const ai = fakeAi('```json\n{"items":[{"id":"I1","folder":"工作/会议","title":"周会：排期更新","links":["工作/项目/项目计划.md","不存在.md","Journal/Stickies/会议想法.md"],"tasks":["更新排期","通知设计","更新排期","第四条","第五条"],"reason":"会议记录"},{"id":"I9","folder":"生活"}]}\n```');
  const triage = createInboxTriage({ aiService: ai });
  const result = await triage.suggest(workspace, { paths: ['Journal/Stickies/会议想法.md'], requestId: 'inbox-triage-1' });
  const sent = JSON.parse(ai.calls[0].messages[0].content);
  assert.equal(sent.inbox[0].text, '周会上说项目计划要更新排期，记得通知设计。');
  assert.ok(sent.folders.includes('工作/会议') && !sent.folders.some(folder => /Journal|Inbox|Templates/.test(folder)));
  assert.deepEqual(sent.notes.sort(), ['工作/项目/项目计划.md', '生活/购物.md']);
  assert.deepEqual(result.items, [{ path: 'Journal/Stickies/会议想法.md', title: '会议想法', move: { parent: '工作/会议', newFolder: '' },
    rename: '周会：排期更新', links: [{ path: '工作/项目/项目计划.md', title: '项目计划' }], tasks: ['更新排期', '通知设计', '第四条'], reason: '会议记录' }]);
  await assert.rejects(triage.suggest(workspace, { paths: ['Journal/Stickies/密码.md'], requestId: 'inbox-triage-2' }), /不在收件箱中或不能发送/);
  await assert.rejects(triage.suggest(workspace, { paths: ['生活/购物.md'], requestId: 'inbox-triage-3' }), /不在收件箱中/);
  await assert.rejects(triage.suggest(workspace, { paths: [], requestId: 'inbox-triage-4' }), /1 至 15/);
  await assert.rejects(createInboxTriage({ aiService: fakeAi('抱歉') }).suggest(workspace, { paths: ['Inbox/Captures/截图说明.md'], requestId: 'inbox-triage-5' }), /有效的整理建议/);
});

test('validation keeps notes in place when the folder is unknown and fills missing answers', () => {
  const inbox = [{ path: 'Inbox/a.md', title: 'a' }, { path: 'Inbox/b.md', title: 'b' }];
  const items = validateSuggestions(parseJson('{"items":[{"id":"I1","folder":"../etc","newFolder":"a/b:c","title":"a"}]}'), inbox, ['工作'], []);
  assert.deepEqual(items[0].move, { parent: '', newFolder: 'a b c' });
  assert.equal(items[0].rename, '');
  assert.equal(items[1].reason, 'AI 没有给出建议');
});

test('applying moves, renames, links and creates tasks, with a version saved first', async t => {
  const { root, workspace } = vault(t);
  const html = htmlNotes.composeFile({ title: '截图说明', body: '<p>报销流程截图</p>' });
  fs.writeFileSync(path.join(root, 'Inbox/Captures/流程.html'), html);
  const renamed = [], tasks = [];
  const triage = createInboxTriage({ aiService: fakeAi('') });
  const { results } = await triage.apply(workspace, { items: [
    { path: 'Journal/Stickies/会议想法.md', move: { parent: '工作/会议', newFolder: '' }, rename: '周会纪要', links: ['工作/项目/项目计划.md'], tasks: ['更新排期'] },
    { path: 'Inbox/Captures/流程.html', move: { parent: '生活', newFolder: '报销' }, rename: '', links: ['生活/购物.md'], tasks: [] },
    { path: '生活/购物.md', rename: '别动' },
  ] }, { onRenamed: (from, to) => renamed.push([from, to]), addTasks: async inputs => tasks.push(...inputs) });

  assert.deepEqual(results[0], { path: 'Journal/Stickies/会议想法.md', newPath: '工作/会议/周会纪要.md', done: ['移动到 工作/会议', '重命名为 周会纪要', '添加 1 个链接', '创建 1 个任务'], error: '' });
  assert.equal(workspace.read('工作/会议/周会纪要.md'), '周会上说项目计划要更新排期，记得通知设计。\n\n相关：[[项目计划]]\n');
  assert.equal(workspace.listVersions('工作/会议/周会纪要.md').at(-1).reason, '整理收件箱前');
  assert.deepEqual(tasks, [{ title: '更新排期', sourceNotePath: '工作/会议/周会纪要.md' }]);

  assert.equal(results[1].newPath, '生活/报销/流程.html');
  assert.deepEqual(results[1].done, ['新建文件夹 生活/报销', '移动到 生活/报销', '添加 1 个链接']);
  assert.match(workspace.read('生活/报销/流程.html'), /<p>相关：\[\[购物\]\]<\/p>\s*<\/article>/);
  assert.deepEqual(renamed, [['Journal/Stickies/会议想法.md', '工作/会议/周会纪要.md'], ['Inbox/Captures/流程.html', '生活/报销/流程.html']]);

  assert.match(results[2].error, /不在收件箱/);
  assert.equal(workspace.read('生活/购物.md'), '# 购物');
});

test('applying refuses protected or vanished targets and notes open in another window', async t => {
  const { workspace } = vault(t);
  const triage = createInboxTriage({ aiService: fakeAi('') });
  const { results } = await triage.apply(workspace, { items: [
    { path: 'Journal/Stickies/会议想法.md', move: { parent: '80_Vault', newFolder: '' } },
    { path: 'Inbox/Captures/截图说明.md', rename: '报销' },
  ] }, { assertAvailable: file => { if (file.includes('截图')) throw new Error('该笔记正在独立窗口中编辑'); } });
  assert.match(results[0].error, /目标文件夹已不存在/);
  assert.match(results[1].error, /独立窗口/);
  assert.ok(fs.existsSync(path.join(workspace.root, 'Journal/Stickies/会议想法.md')));
});
