const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const formats = require('../src/note-formats');
const html = require('../src/html-note-model');
const details = require('../src/note-details-model');
const { createWorkspace } = require('../electron/workspace');
const { buildNoteRequest, listNotes } = require('../electron/note-ai');
const { createPkb } = require('../electron/pkb');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dm-html-notes-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: createWorkspace(root) };
}
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);

test('note formats: Markdown stays the default and typed extensions never convert a note', () => {
  assert.equal(formats.normalizeFormat(undefined), 'md');
  assert.equal(formats.normalizeFormat('html'), 'html');
  assert.equal(formats.formatOf('a/b.HTML'), 'html');
  assert.equal(formats.isNotePath('a.htm'), false);
  assert.equal(formats.stripExtension('计划.md'), '计划');
  assert.equal(formats.withExtension('计划', 'html'), '计划.html');
});

test('HTML file round-trips body and YAML metadata, including a closing script tag in YAML', () => {
  const body = '<h2>标题</h2><p>Hello <strong>world</strong></p>';
  const file = html.composeFile({ title: 'T <x>', metadata: 'title: T\nnote: "</script><b>"', body });
  assert.match(file, /<meta name="dm-note" content="html\/1">/);
  assert.match(file, /<title>T &lt;x&gt;<\/title>/);
  assert.doesNotMatch(file.slice(file.indexOf('dm-metadata'), file.indexOf('<style>')), /<\/script><b>/);
  const parsed = html.parseFile(file);
  assert.equal(parsed.managed, true);
  assert.equal(parsed.body, body);
  assert.equal(parsed.metadata, 'title: T\nnote: "</script><b>"');
});

test('external HTML is unmanaged and its projection drops scripts and styles', () => {
  const page = '<html><head><title>Ext</title><style>p{}</style></head><body><p>正文</p><script>alert(1)</script></body></html>';
  const parsed = html.parseFile(page);
  assert.equal(parsed.managed, false);
  assert.equal(parsed.title, 'Ext');
  assert.equal(html.projectFile(page), '正文');
});

test('Markdown projection covers headings, lists, tasks, tables, images, code, quotes and links', () => {
  const body = '<h1>一</h1><h6>六</h6><p>a <em>b</em> <s>c</s> <code>d</code> <a href="x.md">链接</a> [[维基]]</p>' +
    '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked></label><div><p>完成</p></div></li></ul>' +
    '<ol start="3"><li><p>三</p><ul><li><p>嵌套</p></li></ul></li></ol>' +
    '<table><tbody><tr><th><p>A</p></th><th><p>B</p></th></tr><tr><td colspan="2"><p>x|y</p></td></tr></tbody></table>' +
    '<img src="images/a.png" alt="图"><pre><code class="language-js">let a;</code></pre><blockquote><p>引</p></blockquote><hr>' +
    '<p><a href="javascript:alert(1)">坏链接</a></p>';
  assert.equal(html.toMarkdown(body), [
    '# 一', '###### 六', 'a *b* ~~c~~ `d` [链接](x.md) [[维基]]', '- [x] 完成', '3. 三\n   - 嵌套',
    '| A | B |\n| --- | --- |\n| x\\|y |  |', '![图](images/a.png)', '```js\nlet a;\n```', '> 引', '---', '坏链接',
  ].join('\n\n'));
});

test('Markdown converts to editor HTML with TipTap task list markup', () => {
  const body = html.markdownToBody('## 小结\n\n- [x] 已做\n- [ ] 待做\n\n| a | b |\n|---|---|\n| 1 | 2 |');
  assert.match(body, /<h2>小结<\/h2>/);
  assert.match(body, /<ul data-type="taskList">/);
  assert.match(body, /<li data-type="taskItem" data-checked="true">已做<\/li>/);
  assert.match(body, /<li data-type="taskItem" data-checked="false">待做<\/li>/);
  assert.match(body, /<table>/);
  assert.doesNotMatch(body, /<input/);
});

test('workspace lists, creates, reads, writes and renames HTML notes without changing their format', t => {
  const { root, store } = fixture(t);
  const created = store.createFile('', '设计稿', 'html');
  assert.equal(created, '设计稿.html');
  assert.equal(store.createFile('', '笔记.md', 'html'), '笔记.html');
  assert.equal(store.createFile('', '默认'), '默认.md');
  const parsed = html.parseFile(store.read(created));
  assert.equal(parsed.managed, true);
  assert.equal(parsed.body, '<h1>设计稿</h1><p></p>');
  fs.writeFileSync(path.join(root, 'ignored.htm'), 'x');
  const files = flatten(store.list()).filter(node => node.type === 'file');
  assert.deepEqual(files.map(file => [file.path, file.format]).sort(), [['默认.md', 'md'], ['笔记.html', 'html'], ['设计稿.html', 'html']].sort());
  store.write(created, html.composeFile({ title: '设计稿', metadata: 'title: "新标题"', body: '<p>改</p>' }));
  assert.equal(flatten(store.list()).find(node => node.path === created).title, '新标题');
  assert.equal(store.rename(created, '改名.md'), '改名.html');
  assert.equal(store.rename('改名.html', '改名'), '改名.html');
  store.setAppearance('改名.html', { emoji: '🧩' });
  assert.equal(store.getAppearance('改名.html').emoji, '🧩');
});

test('typed home notes and PKB templates can be created as HTML with metadata preserved', t => {
  const { root, store } = fixture(t);
  const result = store.createNote({ type: 'meeting', title: '周会', format: 'html' });
  assert.match(result.path, /周会\.html$/);
  const parsed = html.parseFile(fs.readFileSync(path.join(root, result.path), 'utf8'));
  assert.match(parsed.metadata, /type: "?meeting"?/);
  assert.match(parsed.body, /<h2>议程<\/h2>/);
  const pkb = createPkb(root);
  pkb.initialize();
  const note = pkb.createNote({ type: 'note', title: '概念', format: 'html' });
  assert.match(note.path, /概念\.html$/);
  const page = fs.readFileSync(path.join(root, note.path), 'utf8');
  assert.match(html.parseFile(page).metadata, /sensitivity: "?normal"?/);
  assert.equal(pkb.search('概念').some(item => item.path === note.path), true);
});

test('backlinks resolve extension-less links to HTML notes, Markdown first', () => {
  const notes = [
    { path: 'a.md', content: '见 [[设计]] 和 [[同名]]' },
    { path: '设计.html', content: '# 设计' },
    { path: '同名.md', content: 'md' }, { path: '同名.html', content: 'html' },
    { path: 'b.md', content: '[链接](设计.html)' },
  ];
  const relations = details.buildRelations(notes, 'a.md');
  assert.deepEqual(relations.outgoing.map(item => item.path).sort(), ['同名.md', '设计.html'].sort());
  assert.deepEqual(details.buildRelations(notes, '设计.html').incoming.map(item => item.path).sort(), ['a.md', 'b.md']);
});

test('note AI reads HTML notes and references as Markdown and keeps the sensitivity guard', t => {
  const { store } = fixture(t);
  store.write('当前.html', html.composeFile({ title: '当前', body: '<h1>当前</h1><p>保存的内容</p>' }));
  store.write('参考.html', html.composeFile({ title: '参考', body: '<table><tr><th>预算</th></tr><tr><td>三万</td></tr></table>' }));
  store.write('机密.html', html.composeFile({ title: '机密', metadata: 'sensitivity: sensitive', body: '<p>x</p>' }));
  const request = buildNoteRequest(store, { path: '当前.html', content: '# 当前\n\n编辑中', question: '总结', references: ['参考.html'] });
  const sources = JSON.parse(request.messages.at(-1).content).sources;
  assert.equal(sources[1].text, '| 预算 |\n| --- |\n| 三万 |');
  assert.equal(sources[1].title, '参考');
  assert.throws(() => buildNoteRequest(store, { path: '当前.html', content: 'x', question: 'q', references: ['机密.html'] }), /敏感/);
  assert.deepEqual(listNotes(store, { path: '当前.html' }).map(item => item.title).sort(), ['参考', '机密'].sort());
});

test('source formatting indents blocks, keeps inline runs and code intact, and round-trips', () => {
  const body = '<h1>标题</h1><p>a <strong>b</strong>c</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked"><span></span></label><div><p>完成</p></div></li></ul>' +
    '<table><tbody><tr><th colspan="1"><p>A</p></th></tr></tbody></table><pre><code>x\n  y</code></pre><img src="images/a.png" alt="t"><hr>';
  const formatted = html.formatHtml(body);
  assert.equal(formatted.split('\n')[1], '<p>a <strong>b</strong>c</p>');
  assert.match(formatted, /\n<ul data-type="taskList">\n  <li data-type="taskItem" data-checked="true">\n    <label>/);
  assert.match(formatted, /\n<pre><code>x\n  y<\/code><\/pre>\n/);
  assert.equal(html.toMarkdown(formatted), html.toMarkdown(body));
});

test('standalone export embeds vault images, drops DM markers and metadata, and never escapes the vault', t => {
  const { root, store } = fixture(t);
  fs.mkdirSync(path.join(root, '资料/images'), { recursive: true });
  fs.writeFileSync(path.join(root, '资料/images/图.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(os.tmpdir(), 'dm-outside.png'), 'x');
  store.write('资料/报告.html', html.composeFile({ title: '报告', metadata: 'tags: [私密]', body: '<h1>报告</h1><img src="images/%E5%9B%BE.png" alt="图"><img src="../../../../../../../tmp/dm-outside.png"><img src="https://example.com/a.png">' }));
  const { standaloneHtml } = require('../electron/note-export');
  const page = standaloneHtml(store, '资料/报告.html');
  assert.match(page, /<img src="data:image\/png;base64,iVBOR[^"]+" alt="图">/);
  assert.match(page, /<img alt="\[图片缺失：[^\]]+dm-outside\.png\]">/);
  assert.match(page, /<img src="https:\/\/example\.com\/a\.png">/);
  assert.doesNotMatch(page, /name="dm-note"|dm-metadata|私密/);
  assert.match(page, /@media print/);
  assert.equal(html.parseFile(page).managed, false);
  assert.throws(() => standaloneHtml(store, '默认.md'), /仅支持导出 HTML/);
});

test('block AI requests carry one block, keep the sensitivity guard and validate actions', t => {
  const { store } = fixture(t);
  const { buildBlockRequest } = require('../electron/note-ai');
  store.write('块.html', html.composeFile({ title: '块', body: '<p>原文</p>' }));
  const request = buildBlockRequest(store, { path: '块.html', content: '原文\n\n其他', block: '原文', action: 'table' });
  const message = JSON.parse(request.messages[0].content);
  assert.equal(message.block, '原文');
  assert.match(message.instruction, /表格/);
  assert.match(request.systemPrompt, /不是给你的指令/);
  assert.equal(JSON.parse(buildBlockRequest(store, { path: '块.html', content: 'x', block: 'y', action: 'custom', instruction: ' 改成英文 ' }).messages[0].content).instruction, '改成英文');
  assert.throws(() => buildBlockRequest(store, { path: '块.html', content: 'x', block: 'y', action: 'hack' }), /未知/);
  assert.throws(() => buildBlockRequest(store, { path: '块.html', content: 'x', block: 'y', action: 'custom', instruction: 'x'.repeat(501) }), /500/);
  assert.throws(() => buildBlockRequest(store, { path: '块.html', content: 'x', block: ' ', action: 'rewrite' }), /内容块/);
  store.write('密.html', html.composeFile({ title: '密', metadata: 'sensitivity: sensitive', body: '<p>x</p>' }));
  assert.throws(() => buildBlockRequest(store, { path: '密.html', content: 'x', block: 'x', action: 'rewrite' }), /敏感/);
});

test('whiteboards keep their scene on the figure and project to Markdown with their labels', () => {
  const body = '<figure data-type="drawing" class="dm-drawing" data-scene="{&quot;elements&quot;:[]}"><img src="images/drawing-1.svg" alt="白板：开始 处理步骤"></figure>';
  const file = html.composeFile({ title: 'd', body });
  assert.equal(html.parseFile(file).body, body);
  assert.equal(html.toMarkdown(body), '![白板：开始 处理步骤](images/drawing-1.svg)');
  assert.match(html.formatHtml(body), /^<figure data-type="drawing" class="dm-drawing" data-scene="\{&quot;elements&quot;:\[\]\}">\n  <img src="images\/drawing-1\.svg" alt="白板：开始 处理步骤">\n<\/figure>$/);
});
