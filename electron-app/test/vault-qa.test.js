const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createWorkspace } = require('../electron/workspace');
const { createVaultQa, createVaultIndex, tokenize, chunkText } = require('../electron/vault-qa');

function vault(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-vault-qa-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
  put('工作/预算会议.md', '# 预算会议\n\n## 结论\n\n第三季度市场预算定为三万元，由小李负责跟进。\n\n## 其他\n\n下次会议在周五。');
  put('工作/招聘.md', '# 招聘计划\n\n今年招聘两名前端工程师。');
  put('生活/旅行.md', '---\ntitle: 东京旅行\n---\n计划十月去东京，预算两万。');
  put('70_Finance/工资.md', '年终预算与工资明细');
  put('私密.md', '---\nsensitivity: sensitive\n---\n预算密码');
  put('Templates/会议.md', '# 会议模板 预算');
  return { root, workspace: createWorkspace(root) };
}

test('tokenizer uses CJK bigrams and Latin words', () => {
  assert.deepEqual(tokenize('Q3 预算会议 GPT-4o'), ['q3', '预算', '算会', '会议', 'gpt-4o']);
  assert.deepEqual(tokenize('a 我'), ['我']);
});

test('chunks follow paragraphs and remember the heading', () => {
  const chunks = chunkText('# 标题\n\n第一段\n\n## 小节\n\n第二段');
  assert.deepEqual(chunks.map(chunk => [chunk.heading, chunk.text]), [['标题', '# 标题\n\n第一段'], ['小节', '## 小节\n\n第二段']]);
});

test('search ranks relevant chunks and never returns protected, sensitive or template notes', async t => {
  const { workspace } = vault(t);
  const index = createVaultIndex();
  const hits = await index.search(workspace, '第三季度的市场预算是多少？');
  assert.equal(hits[0].path, '工作/预算会议.md');
  assert.equal(hits[0].heading, '结论');
  assert.ok(hits.every(hit => !/70_Finance|私密|Templates/.test(hit.path)));
  assert.deepEqual(await index.search(workspace, '？？'), []);
  fs.writeFileSync(path.join(workspace.root, '工作/招聘.md'), '# 招聘计划\n\n市场预算追加一万元。');
  const updated = await index.search(workspace, '市场预算追加');
  assert.equal(updated[0].path, '工作/招聘.md');
});

test('ask streams sources and answer, and skips AI when nothing matches', async t => {
  const { workspace } = vault(t);
  const calls = [], events = [];
  const aiService = { cancel() {}, chat: async (payload, onChunk) => { calls.push(payload); onChunk('三万元'); onChunk(' [N1]'); return '三万元 [N1]'; } };
  const qa = createVaultQa({ aiService });
  const result = await qa.ask(workspace, { question: '市场预算多少', requestId: 'vault-qa-1' }, event => events.push(event));
  assert.equal(result.text, '三万元 [N1]');
  assert.equal(result.sources[0].path, '工作/预算会议.md');
  assert.deepEqual(events.slice(1), [{ chunk: '三万元' }, { chunk: ' [N1]' }]);
  const sent = JSON.parse(calls[0].messages[0].content);
  assert.equal(sent.sources[0].id, 'N1');
  assert.ok(!JSON.stringify(sent).includes('工资明细') && !JSON.stringify(sent).includes('预算密码'));
  const empty = await qa.ask(workspace, { question: 'Kubernetes 集群', requestId: 'vault-qa-2' });
  assert.equal(calls.length, 1);
  assert.match(empty.text, /没有找到/);
  await assert.rejects(qa.ask(workspace, { question: ' ', requestId: 'vault-qa-3' }), /2,000 字以内/);
  await assert.rejects(qa.ask(workspace, { question: '预算', requestId: 'x' }), /请求编号/);
});
