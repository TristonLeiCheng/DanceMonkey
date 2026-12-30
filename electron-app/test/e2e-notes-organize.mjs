import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const cwd = path.resolve(import.meta.dirname, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "dm-notes-organize-e2e-"));
const children = [];
const sockets = [];
const requests = [];
const screenshots = [];
const screenshotDirectory = process.env.DM_NOTES_ORGANIZE_SCREENSHOT_DIR && path.resolve(process.env.DM_NOTES_ORGANIZE_SCREENSHOT_DIR);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let mock;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function start(name, command, args, env = {}) {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const record = { name, child, output: "", exited: false };
  const capture = (chunk) => { record.output = `${record.output}${chunk}`.slice(-8000); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.once("exit", (code, signal) => { Object.assign(record, { exited: true, code, signal }); });
  children.push(record);
  return record;
}
async function waitFor(fn, { timeout = 20000, process: watched } = {}) {
  const end = Date.now() + timeout;
  let error;
  while (Date.now() < end) {
    if (watched?.exited) throw new Error(`${watched.name} exited (${watched.code}/${watched.signal})\n${watched.output}`);
    try { const value = await fn(); if (value) return value; } catch (next) { error = next; }
    await sleep(100);
  }
  throw new Error(`timed out${error ? `: ${error.message}` : ""}${watched?.output ? `\n${watched.output}` : ""}`);
}
async function stop(record) {
  if (record.exited) return;
  record.child.kill("SIGTERM");
  await Promise.race([new Promise((resolve) => record.child.once("exit", resolve)), sleep(2000)]);
  if (!record.exited) record.child.kill("SIGKILL");
}
async function connect(url) {
  const socket = new WebSocket(url);
  sockets.push(socket);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let serial = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timed out: ${method}`)); }, 20000);
    pending.set(id, (response) => {
      pending.delete(id); clearTimeout(timeout);
      if (response.error) reject(new Error(`${method}: ${response.error.message}`)); else resolve(response.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  };
  return { send, evaluate };
}
async function screenshot(client, name) {
  if (!screenshotDirectory) return;
  fs.mkdirSync(screenshotDirectory, { recursive: true });
  const capture = await client.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(screenshotDirectory, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(capture.data, "base64"));
  screenshots.push(file);
}



const suggestion = JSON.stringify({ items: [{ id: 'I1', folder: '工作/会议', title: '周会纪要', links: ['工作/项目计划.md'], tasks: ['更新排期'], reason: '这是一次会议的记录。' }] });
try {
  mock = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const payload = JSON.parse(raw); requests.push(payload);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const content = payload.messages[0].content.includes('笔记库问答助手') ? '里程碑按季度推进，排期见计划 [N1]。' : suggestion;
    response.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
    response.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.address().port;
  const [serverPort, debugPort] = await Promise.all([freePort(), freePort()]);
  const vault = path.join(root, 'documents', 'NoteVault');
  const configDirectory = path.join(root, 'app-data', 'DanceMonkey');
  for (const dir of ['工作/会议', 'Journal/Stickies']) fs.mkdirSync(path.join(vault, dir), { recursive: true });
  fs.mkdirSync(configDirectory, { recursive: true });
  fs.writeFileSync(path.join(vault, '工作/项目计划.md'), '# 项目计划\n\n里程碑与排期。\n');
  fs.writeFileSync(path.join(vault, '周会.md'), '# 周会\n\n今天讨论了项目计划的延期。\n');
  fs.writeFileSync(path.join(vault, 'Journal/Stickies/会议想法.md'), '<!-- lumen-quick-note:e2e1 -->\n周会上说要更新排期。');
  fs.writeFileSync(path.join(configDirectory, 'config.json'), JSON.stringify({ notesRootPath: vault, apiKey: 'dm-local-e2e-dummy', apiEndpoint: `http://127.0.0.1:${mockPort}/v1/chat/completions`, model: 'local-e2e' }));
  const bootstrap = path.join(root, "bootstrap.cjs");
  const packageInfo = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: packageInfo.name, version: packageInfo.version, main: "bootstrap.cjs" }));
  fs.writeFileSync(bootstrap, `
    const { app, session } = require('electron');
    const requireApp = require('node:module').createRequire(${JSON.stringify(path.join(cwd, "package.json"))});
    const undici = requireApp('undici');
    const originalFetch = undici.fetch;
    const local = url => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(String(url)).hostname);
    undici.fetch = (url, options) => { if (!local(url)) throw new Error('E2E blocks external requests'); return originalFetch(url, options); };
    app.whenReady().then(async () => {
      await session.defaultSession.setProxy({ mode: 'direct' });
      session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: /^https?:/.test(details.url) && !local(details.url) }));
    });
    require(${JSON.stringify(path.join(cwd, "electron/main.js"))});
  `);
  const server = start("preview server", process.execPath, ["server.mjs"], { PORT: String(serverPort) });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${serverPort}/`)).ok, { process: server });
  const launch = () => start("Electron", path.join(cwd, "node_modules/.bin/electron"), [root], {
    DM_E2E_ROOT: root, DM_E2E_PORT: String(debugPort), DM_E2E_SERVER_PORT: String(serverPort),
    HTTP_PROXY: "", HTTPS_PROXY: "", http_proxy: "", https_proxy: "", ALL_PROXY: "", all_proxy: "",
  });
  let electron = launch();
  const targets = async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).filter((item) => item.type === "page" && item.url.includes(`127.0.0.1:${serverPort}`));
  const target = await waitFor(async () => (await targets())[0], { process: electron });
  const overlay = await connect(target.webSocketDebuggerUrl);
  await waitFor(() => overlay.evaluate("Boolean(window.lumen)"), { process: electron });


  await overlay.evaluate('window.lumen.openWorkspace("notes")');
  const workspaceTarget = await waitFor(async () => (await targets()).find(item => item.url.includes('#workspace')), { process: electron });
  const client = await connect(workspaceTarget.webSocketDebuggerUrl);
  const ev = expression => client.evaluate(expression);
  const click = selector => ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const wait = fn => waitFor(fn, { process: electron });

  // Unlinked mentions: 周会 mentions 项目计划 without linking; one click adds the link.
  await wait(() => ev(`!!document.querySelector('[data-action="home-open"][data-path="工作/项目计划.md"]')`));
  await click('[data-action="home-open"][data-path="工作/项目计划.md"]');
  await wait(() => ev(`!!document.querySelector('[data-details-tab="links"]')`));
  await click('[data-details-tab="links"]');
  await wait(() => ev(`!!document.querySelector('[data-mention-link="周会.md"]')`));
  assert.match(await ev(`document.querySelector('.note-mention').textContent`), /今天讨论了项目计划的延期/);
  await screenshot(client, '1-unlinked-mentions');
  await click('[data-mention-link="周会.md"]');
  await wait(() => ev(`document.querySelector('.note-details-message')?.textContent.includes('[[项目计划]]')`));
  assert.equal(fs.readFileSync(path.join(vault, '周会.md'), 'utf8'), '# 周会\n\n今天讨论了[[项目计划]]的延期。\n');
  assert.equal(await ev(`document.querySelector('.note-mentions h3 span').textContent`), '0');
  assert.match(await ev(`document.querySelector('.note-details-content section').textContent`), /周会/);
  await screenshot(client, '2-mention-linked');

  // AI inbox triage from the notes home.
  await click('[data-action="notes-home"]');
  await wait(() => ev(`!!document.querySelector('.notes-home [data-action="inbox-triage"]')`));
  await click('.notes-home [data-action="inbox-triage"]');
  await wait(() => ev(`!!document.querySelector('.ws-triage-dialog [name="note"]')`));
  assert.equal(await ev(`document.querySelector('.ws-triage-dialog [name="note"]').value`), 'Journal/Stickies/会议想法.md');
  await screenshot(client, '3-inbox-pick');
  await ev(`document.querySelector('.ws-triage-dialog').requestSubmit()`);
  await wait(() => ev(`!!document.querySelector('.ws-triage-card')`));
  const sent = JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(sent.inbox[0].text, '周会上说要更新排期。');
  assert.deepEqual(sent.folders, ['工作', '工作/会议']);
  assert.equal(await ev(`document.querySelector('[data-triage-parent]').value`), '工作/会议');
  assert.equal(await ev(`document.querySelector('[data-triage-title]').value`), '周会纪要');
  await screenshot(client, '4-inbox-review');
  await ev(`document.querySelector('.ws-triage-dialog').requestSubmit()`);
  await wait(() => ev(`!!document.querySelector('.ws-triage-results')`));
  assert.match(await ev(`document.querySelector('.ws-triage-results').textContent`), /移动到 工作\/会议，重命名为 周会纪要，添加 1 个链接，创建 1 个任务/);
  await screenshot(client, '5-inbox-done');
  assert.equal(fs.readFileSync(path.join(vault, '工作/会议/周会纪要.md'), 'utf8'), '周会上说要更新排期。\n\n相关：[[项目计划]]\n');
  assert.ok(!fs.existsSync(path.join(vault, 'Journal/Stickies/会议想法.md')));
  const tasks = JSON.parse(fs.readFileSync(path.join(vault, 'Journal/task-module.json'), 'utf8')).Items;
  assert.ok(tasks.some(task => task.Title === '更新排期' && task.SourceNotePath === '工作/会议/周会纪要.md'));
  await ev(`document.querySelector('.ws-triage-dialog').requestSubmit()`);
  await wait(() => ev(`!document.querySelector('.ws-triage-dialog') && !!document.querySelector('.tree-row[data-path="工作/会议/周会纪要.md"], .notes-home [data-path="工作/会议/周会纪要.md"]')`));
  // Ask the vault from the notes home: local retrieval, streamed answer with citations, save as a note.
  await wait(() => ev(`!!document.querySelector('[data-home-ask]')`));
  await ev(`(() => { const form = document.querySelector('[data-home-ask]'); form.elements.question.value = '项目的里程碑和排期是怎样的？'; form.requestSubmit(); })()`);
  await wait(() => ev(`!!document.querySelector('.ws-qa-answer .ws-qa-cite')`));
  const qaRequest = JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(qaRequest.sources[0].path, '工作/项目计划.md');
  assert.match(await ev(`document.querySelector('.ws-qa-answer').textContent`), /里程碑按季度推进/);
  assert.match(await ev(`document.querySelector('.ws-qa-sources').textContent`), /项目计划/);
  await screenshot(client, '6-vault-qa');
  await click('[data-qa-save]');
  await wait(() => ev(`!!document.querySelector('.ws-qa-saved')`));
  const savedPath = await ev(`document.querySelector('.ws-qa-saved [data-qa-open]').dataset.qaOpen`);
  assert.match(fs.readFileSync(path.join(vault, savedPath), 'utf8'), /里程碑按季度推进，排期见计划 \[项目计划\]\(<\.\.\/工作\/项目计划\.md>\)/);
  await click('.ws-qa-answer .ws-qa-cite');
  await wait(() => ev(`!document.querySelector('.ws-qa-dialog') && document.querySelector('.ws-title, .note-file-path, [data-action="popout-note"]') !== null`));
  console.log(`PASS vault Q&A: retrieval, streamed answer with clickable citations, saved as a linked note.`);
  console.log(`PASS notes organize: unlinked mention linked in place; inbox triage suggested, reviewed and applied (move, rename, link, task).${screenshots.length ? ` Screenshots: ${screenshotDirectory}` : ''}`);
} finally {
  for (const socket of sockets) try { socket.close(); } catch {}
  for (const child of children.reverse()) await stop(child);
  mock?.closeAllConnections(); await new Promise(resolve => mock ? mock.close(resolve) : resolve());
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
