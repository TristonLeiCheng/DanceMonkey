const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const model = require('../src/note-details-model');
const htmlNotes = require('../src/html-note-model');
const { createWorkspace } = require('../electron/workspace');

test('mention terms use name, title and aliases, skipping short or link-breaking values', () => {
  const note = model.parseNote({ path: '工作/项目计划.md', content: '---\ntitle: Q3 Roadmap\naliases: [计划, 路线, "a|b", AI]\n---\n' });
  assert.deepEqual(model.mentionTerms(note), ['项目计划', 'Q3 Roadmap', '计划', '路线']);
  assert.deepEqual(model.mentionTerms(model.parseNote({ path: '日.md', content: '' })), []);
});

test('mentions skip metadata, code, links, wiki links, URLs and HTML while preferring the longest term', () => {
  const text = '---\ntitle: 项目计划\n---\n讨论项目计划。\n`项目计划` [项目计划](x.md) [[项目计划]] https://a.com/项目计划\n```\n项目计划\n```\n<span title="项目计划">计划</span>';
  const found = model.findMentions(text, ['计划', '项目计划']);
  assert.deepEqual(found.map(item => item.text), ['项目计划', '计划']);
  assert.equal(text.slice(found[0].start, found[0].end), '项目计划');
  assert.equal(found[0].start, text.indexOf('讨论') + 2);
});

test('Latin terms match whole words case-insensitively; CJK terms match inside sentences', () => {
  assert.deepEqual(model.findMentions('Plans, plan. planet PLAN_x Plan', ['Plan']).map(item => item.text), ['plan', 'Plan']);
  assert.deepEqual(model.findMentions('看iPhone发布会', ['iPhone']).map(item => item.text), ['iPhone']);
  assert.deepEqual(model.findMentions('这是周报模板', ['周报']).map(item => item.text), ['周报']);
});

test('HTML mentions only touch article text outside links and code', () => {
  const raw = htmlNotes.composeFile({ title: '项目计划', body: '<h1>会议</h1><p>按<strong>项目计划</strong>推进，<a href="x">项目计划</a></p><pre><code>项目计划</code></pre><p>[[项目计划]]</p>' });
  const found = model.findMentions(raw, ['项目计划'], 'html');
  assert.equal(found.length, 1);
  assert.match(raw.slice(found[0].start - 8, found[0].end), /<strong>项目计划$/);
});

test('unlinked mentions list notes that do not link yet, with a snippet of the mentioning line', () => {
  const files = [
    { path: '工作/项目计划.md', content: '# 项目计划' },
    { path: 'a.md', content: '---\ntitle: 周会\n---\n# 周会\n今天讨论了项目计划，还有项目计划的风险。' },
    { path: 'b.md', content: '已经链接 [[项目计划]]，又提到项目计划。' },
    { path: 'c.md', content: '无关内容' },
  ];
  const result = model.unlinkedMentions(files, '工作/项目计划.md');
  assert.equal(result.total, 1);
  assert.deepEqual(result.items[0], { path: 'a.md', title: '周会', count: 2,
    snippet: { before: '今天讨论了', match: '项目计划', after: '，还有项目计划的风险。' } });
});

test('wiki links use the shortest unambiguous target', () => {
  const files = [{ path: '工作/项目计划.md', content: '' }, { path: '个人/项目计划.md', content: '' }, { path: 'Plan.md', content: '' }, { path: 'a.md', content: '' }];
  assert.equal(model.wikiLinkFor(files, 'a.md', 'Plan.md', 'Plan'), '[[Plan]]');
  assert.equal(model.wikiLinkFor(files, 'a.md', 'Plan.md', 'plan'), '[[plan]]');
  assert.equal(model.wikiLinkFor(files, 'a.md', '工作/项目计划.md', '项目计划'), '[[/工作/项目计划|项目计划]]');
  const aliased = [{ path: 'Roadmap.md', content: '---\naliases: [路线图]\n---\n' }, { path: 'a.md', content: '' }];
  assert.equal(model.wikiLinkFor(aliased, 'a.md', 'Roadmap.md', '路线图'), '[[路线图]]');
});

test('workspace links the first mention, keeps a history version and reports it via inspect', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-mentions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = createWorkspace(root);
  workspace.createFolder('', '工作');
  workspace.write('工作/项目计划.md', '# 项目计划');
  workspace.write('周会.md', '# 周会\n\n`项目计划` 之外，项目计划要更新；项目计划延期。');
  const html = htmlNotes.composeFile({ title: '复盘', body: '<p>回顾<em>项目计划</em>。</p>' });
  workspace.write('复盘.html', html);

  let result = await workspace.inspect('工作/项目计划.md');
  assert.deepEqual(result.mentions.items.map(item => item.path).sort(), ['周会.md', '复盘.html']);

  assert.deepEqual(await workspace.linkMention('周会.md', '工作/项目计划.md'), { path: '周会.md', link: '[[项目计划]]' });
  assert.equal(workspace.read('周会.md'), '# 周会\n\n`项目计划` 之外，[[项目计划]]要更新；项目计划延期。');
  assert.equal(workspace.listVersions('周会.md')[0].reason, '添加链接前');
  await workspace.linkMention('复盘.html', '工作/项目计划.md');
  assert.match(workspace.read('复盘.html'), /<em>\[\[项目计划\]\]<\/em>/);

  result = await workspace.inspect('工作/项目计划.md');
  assert.equal(result.mentions.total, 0);
  assert.deepEqual(result.incoming.map(item => item.path).sort(), ['周会.md', '复盘.html']);
  await assert.rejects(workspace.linkMention('周会.md', '工作/项目计划.md'), /已经链接到当前笔记/);
  workspace.write('周会.md', '# 周会');
  await assert.rejects(workspace.linkMention('周会.md', '工作/项目计划.md'), /已没有未链接的提及/);
  await assert.rejects(workspace.linkMention('工作/项目计划.md', '工作/项目计划.md'), /无效/);
});
