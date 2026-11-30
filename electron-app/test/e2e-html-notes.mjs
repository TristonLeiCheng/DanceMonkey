import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import http from "node:http";
const { createPkb } = createRequire(import.meta.url)("../electron/pkb");
const html = createRequire(import.meta.url)("../src/html-note-model");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dm-html-e2e-"));
const cwd = path.resolve(import.meta.dirname, "..");
const children = [];
const appExecutable = process.env.DM_E2E_EXECUTABLE || path.resolve(cwd, "node_modules/.bin/electron");
const appArgs = process.env.DM_E2E_EXECUTABLE ? ["--no-proxy-server", "--use-mock-keychain"] : ["--no-proxy-server", "."];
const secondVault = path.join(root, "个人笔记库");
fs.mkdirSync(path.join(secondVault, "工作资料/会议记录"), { recursive: true });
fs.mkdirSync(path.join(secondVault, "仅B目录"));
fs.writeFileSync(path.join(secondVault, "工作资料/会议记录/本周计划.md"), "B 库独立内容");
const firstVault = path.join(root, "documents", "NoteVault");
fs.mkdirSync(firstVault, { recursive: true });
const configDirectory = path.join(root, "app-data", "DanceMonkey");
fs.mkdirSync(configDirectory, { recursive: true });
// Local stand-in for the OpenAI-compatible endpoint: block requests get a table back.
const aiRequests = [];
const aiMock = http.createServer(async (request, response) => {
  let raw = ""; for await (const chunk of request) raw += chunk;
  const payload = JSON.parse(raw); aiRequests.push(payload);
  const message = JSON.parse(payload.messages.at(-1).content);
  const answer = message.block !== undefined ? "| 项目 | 状态 |\n| --- | --- |\n| 引用 | 完成 |" : "好的";
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (let offset = 0; offset < answer.length; offset += 6) response.write("data: " + JSON.stringify({ choices: [{ delta: { content: answer.slice(offset, offset + 6) } }] }) + "\n\n");
  response.end("data: [DONE]\n\n");
});
await new Promise(resolve => aiMock.listen(0, "127.0.0.1", resolve));
fs.writeFileSync(path.join(configDirectory, "config.json"), JSON.stringify({
  apiKey: "dm-local-e2e-dummy", apiEndpoint: `http://127.0.0.1:${aiMock.address().port}/v1/chat/completions`, model: "local-e2e",
  notesRootPath: fs.realpathSync(firstVault),
  notesVaults: [
    { root: fs.realpathSync(firstVault), name: "工作笔记库" },
    { root: fs.realpathSync(secondVault), name: "个人笔记库" },
  ],
}));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}
function start(name, command, args, env = {}) {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const record = { name, child, output: "", exited: false, code: null, signal: null };
  const capture = (chunk) => { record.output = `${record.output}${chunk}`.slice(-8000); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.once("exit", (code, signal) => { record.exited = true; record.code = code; record.signal = signal; });
  children.push(record);
  return record;
}
function assertAlive(record) {
  if (record?.exited) throw new Error(`${record.name} exited during startup (code ${record.code}, signal ${record.signal || "none"})\n${record.output || "<no output>"}`);
}
async function waitFor(fn, { timeout = 20000, process: watched } = {}) {
  const end = Date.now() + timeout;
  let error;
  while (Date.now() < end) {
    assertAlive(watched);
    try { const result = await fn(); if (result) return result; } catch (next) { error = next; }
    await sleep(150);
  }
  assertAlive(watched);
  throw new Error(`timed out${error ? `: ${error.message}` : ""}${watched?.output ? `\n${watched.output}` : ""}`);
}
async function stop(record) {
  if (record.exited) return;
  record.child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => record.child.once("exit", resolve)),
    sleep(2000).then(() => { if (!record.exited) record.child.kill("SIGKILL"); }),
  ]);
}

let socket;
try {
  const [serverPort, debugPort] = await Promise.all([freePort(), freePort()]);
  if (serverPort === debugPort) throw new Error("failed to allocate distinct local ports");
  const server = start("preview server", process.execPath, ["server.mjs"], { PORT: String(serverPort) });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${serverPort}/`)).ok, { process: server });

  // All Electron persistence paths point under this disposable root; no user vault is opened.
  const electron = start("Electron", appExecutable, appArgs, {
    DM_E2E_ROOT: root,
    DM_E2E_PORT: String(debugPort),
    DM_E2E_SERVER_PORT: String(serverPort),
  });
  const target = await waitFor(async () => {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
    return targets.find((item) => item.type === "page" && !item.url.includes("#workspace") && (item.url.includes(`127.0.0.1:${serverPort}`) || item.url.startsWith("file:") && item.url.includes("/index.html")));
  }, { process: electron });

  let serial = 0;
  const pending = new Map();
  const connect = async (url) => {
    socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
    };
  };
  await connect(target.webSocketDebuggerUrl);
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP request timed out: ${method} ${String(params.expression || "").slice(0, 160)}`)); }, 20000);
    pending.set(id, (response) => { clearTimeout(timeout); resolve(response); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text);
    return response.result?.result?.value;
  };

  // The disposable Electron userData directory guarantees first-run (unset) preferences.
  await evaluate(`window.lumen.openWorkspace("notes")`);
  const workspace = await waitFor(async () => {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
    return targets.find((item) => item.type === "page" && item.id !== target.id && (item.url.includes(`127.0.0.1:${serverPort}`) || item.url.startsWith("file:") && item.url.includes("/index.html")) && item.url.includes("#workspace"));
  }, { process: electron });
  socket.close();
  await connect(workspace.webSocketDebuggerUrl);

  await waitFor(() => evaluate(`location.hash.startsWith("#workspace") && document.readyState === "complete"`), { process: electron });
  await waitFor(() => evaluate(`window.lumen.getAppVersion().then(version => document.querySelector(".ws-brand")?.textContent.includes("v" + version))`), { process: electron });
  await waitFor(() => evaluate(`Boolean(document.querySelector('.notes-home'))`), { process: electron });
  const targets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
  const documentTarget = async (exclude = []) => (await targets()).find(item => item.url.endsWith('#document') && !exclude.includes(item.id));
  const switchTo = async target => { socket.close(); await connect(target.webSocketDebuggerUrl); };
  const key = async (key, code, modifiers = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
  };
  const mod = process.platform === 'darwin' ? 4 : 2;
  const type = async text => send('Input.insertText', { text });
  const replace = async text => { await evaluate(`document.querySelector('.cm-content').focus()`); await key('a', 'KeyA', mod); await type(text); };
  const activeRoot = await evaluate(`window.lumen.workspace.list().then(result=>result.root)`);
  const read = file => fs.readFileSync(path.join(activeRoot, file), 'utf8');
  const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r.result?.data) fs.writeFileSync(path.join(os.tmpdir(), `dm-html-${name}.png`), Buffer.from(r.result.data, 'base64')); };
  // TipTap's focus command is deferred to the next frame; wait until the editor really has focus.
  const focusEnd = async (sel = '.ws-html-editor') => {
    await evaluate(`(()=>{const x=document.querySelector('${sel}').dmHtmlEditor;x.editor.commands.setTextSelection(x.editor.state.doc.content.size - 1);x.view.focus();return true;})()`);
    await waitFor(() => evaluate(`Boolean(document.activeElement?.closest('${sel} .hx-content'))`), { process: electron });
  };
  const ed = (expr, sel = '.ws-html-editor') => evaluate(`(()=>{const x=document.querySelector('${sel}').dmHtmlEditor;return ${expr};})()`);

  // 1. Create an HTML note from the file tree dialog.
  await evaluate(`document.querySelector('[data-action="new-root-file"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('[data-dialog="confirm-md"]'))`), { process: electron });
  assert.equal(await evaluate(`Boolean(document.querySelector('.ws-format-choice, input[name="note-format"]'))`), false, 'no format picker');
  await evaluate(`(()=>{const input=document.querySelector('.ws-dialog-input');input.value='块编辑验收';document.querySelector('[name="ai-brief"]').value='整理成评审纪要';document.querySelector('[data-dialog="confirm"]').click();})()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.ws-html-editor .hx-content'))`), { process: electron, timeout: 30000 });
  assert.ok(fs.existsSync(path.join(activeRoot, '块编辑验收.html')));
  assert.equal(await evaluate(`document.querySelector('.tree-row[data-path="块编辑验收.html"] .tree-name').textContent`), '块编辑验收（HTML 块编辑笔记）');
  assert.equal(await evaluate(`Boolean(document.querySelector('.tree-row[data-path="块编辑验收.html"] .note-type-icon.is-html'))`), true);
  assert.equal(await evaluate(`document.querySelector('.ws-doc-name').textContent`), '块编辑验收');
  assert.equal(await evaluate(`document.querySelector('.ws-save-state').textContent`), '已保存', 'opening is not an edit');
  assert.equal(await evaluate(`document.querySelectorAll('.hx-blockbar [data-hx-block]').length`), 19);
  await waitFor(() => evaluate(`document.querySelector('#nai-question')?.value.includes('整理成评审纪要')`), { process: electron });
  assert.equal(await evaluate(`document.querySelectorAll('.nai-empty [data-nai="prompt"]').length`), 3);
  await evaluate(`document.querySelector('[data-details-close]').click()`);

  // 2. Type, convert with the style select, and insert blocks from the palette (click and drop).
  await focusEnd();
  await type('第一段正文');
  await evaluate(`(()=>{const s=document.querySelector('[data-hx-style]');s.value='h2';s.dispatchEvent(new Event('change'));})()`);
  assert.equal(await evaluate(`document.querySelector('.hx-content h2')?.textContent`), '第一段正文');
  await evaluate(`document.querySelector('[data-hx-block="table"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.hx-content table'))`), { process: electron });
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content th').length`), 3);
  assert.equal(await evaluate(`!document.querySelector('.hx-table-tools').hidden`), true, 'table tools appear inside a table');
  await type('表头A');
  await evaluate(`document.querySelector('[data-hx="table:addRowAfter"]').click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content tr').length`), 4);
  // Drop a quote block from the palette onto the top of the page.
  await evaluate(`(()=>{const dt=new DataTransfer();dt.setData('application/x-dm-block','quote');const h=document.querySelector('.hx-content h1');const r=h.getBoundingClientRect();
    document.querySelector('.hx-content').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:r.x+20,clientY:r.y+2}));return true;})()`);
  await waitFor(() => evaluate(`document.querySelector('.hx-content').firstElementChild.tagName === 'BLOCKQUOTE'`), { process: electron });
  await type('拖入的引用');

  // 3. Slash menu turns an empty paragraph into a heading 3.
  await ed(`(x.editor.commands.insertContentAt(x.editor.state.doc.content.size, {type:'paragraph'}), true)`);
  await focusEnd();
  await type('/h3');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.hx-slash-menu [aria-selected="true"]'))`), { process: electron });
  await key('Enter', 'Enter');
  await type('斜杠标题');
  assert.equal(await evaluate(`[...document.querySelectorAll('.hx-content h3')].at(-1)?.textContent`), '斜杠标题');

  // 4. Paste an image: stored next to the note, rendered through the main process.
  const imageBytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=';
  await evaluate(`(()=>{const bytes=Uint8Array.from(atob('${imageBytes}'),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'示意图.png',{type:'image/png'}));
    document.querySelector('.hx-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));return true;})()`);
  await waitFor(() => evaluate(`document.querySelector('.hx-image img')?.naturalWidth > 0`), { process: electron });
  await waitFor(() => /<img src="images\/[^"]+\.png" alt="示意图"/.test(read('块编辑验收.html')), { process: electron });
  const saved = read('块编辑验收.html');
  assert.match(saved, /<meta name="dm-note" content="html\/1">/);
  assert.match(saved, /<blockquote><p>拖入的引用<\/p><\/blockquote>/);
  assert.match(saved, /<h2>第一段正文<\/h2>/);
  assert.match(saved, /<th[^>]*><p>表头A<\/p><\/th>/);

  // 5. Block menu: move the quote down and back via the drag handle menu.
  await evaluate(`(()=>{const q=document.querySelector('.hx-content blockquote');const r=q.getBoundingClientRect();document.querySelector('.hx-canvas').dispatchEvent(new MouseEvent('mousemove',{clientX:r.x+5,clientY:r.y+5,bubbles:true}));return true;})()`);
  assert.equal(await evaluate(`document.querySelector('.hx-handle').hidden`), false);
  await evaluate(`document.querySelector('.hx-handle').click()`);
  await evaluate(`document.querySelector('.hx-block-menu [data-op="down"]').click()`);
  assert.equal(await evaluate(`document.querySelector('.hx-content').children[1].tagName`), 'BLOCKQUOTE');
  // Real drag of the handle moves the block back to the top.
  await evaluate(`(()=>{const q=document.querySelector('.hx-content blockquote');const r=q.getBoundingClientRect();document.querySelector('.hx-canvas').dispatchEvent(new MouseEvent('mousemove',{clientX:r.x+5,clientY:r.y+5,bubbles:true}));return true;})()`);
  await evaluate(`(()=>{const handle=document.querySelector('.hx-handle');const dt=new DataTransfer();handle.dispatchEvent(new DragEvent('dragstart',{dataTransfer:dt,bubbles:true,cancelable:true}));
    const first=document.querySelector('.hx-content').firstElementChild.getBoundingClientRect();
    document.querySelector('.hx-content').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:first.x+5,clientY:first.y+1}));handle.dispatchEvent(new DragEvent('dragend',{dataTransfer:dt,bubbles:true}));return true;})()`);
  await waitFor(() => evaluate(`document.querySelector('.hx-content').firstElementChild.tagName === 'BLOCKQUOTE' && document.querySelectorAll('.hx-content blockquote').length === 1`), { process: electron });

  // 6. AI edit mapping: Markdown projection, block-aligned selection, replace and exact undo.
  const projection = await ed(`x.text()`);
  assert.match(projection, /^> 拖入的引用\n\n# 块编辑验收\n\n## 第一段正文\n\n\| 表头A \|/);
  const tableHtmlBefore = await evaluate(`document.querySelector('.hx-content table').outerHTML`);
  const sel = await ed(`(()=>{const ed=x.editor;let p=0;ed.state.doc.forEach((n,pos)=>{if(n.type.name==='heading'&&n.attrs.level===2)p=pos+2;});ed.commands.setTextSelection({from:p,to:p+2});return x.selection();})()`);
  assert.equal(projection.slice(sel.from, sel.to), '## 第一段正文');
  await ed(`(()=>{const base=x.text();const edit={base,from:${sel.from},to:${sel.to},insert:'## AI 改写\\n\\n- [ ] 新任务',removed:base.slice(${sel.from},${sel.to})};x.applyEdit(edit);window.__edit=edit;return true;})()`);
  assert.equal(await evaluate(`[...document.querySelectorAll('.hx-content h2')].map(h=>h.textContent).join()`), 'AI 改写');
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content ul[data-type="taskList"] li').length`), 1);
  assert.equal(await evaluate(`document.querySelector('.hx-content table').outerHTML`), tableHtmlBefore, 'untouched blocks stay intact');
  assert.equal(await ed(`window.__edit.next === x.text()`), true);
  await ed(`(()=>{const e=window.__edit;x.applyEdit({base:e.next,next:e.base,from:e.from,to:e.from+e.insert.length,insert:e.removed});return true;})()`);
  assert.equal(await ed(`x.text()`), projection, 'undo restores the original blocks');
  // Metadata from the details panel round-trips through replace().
  await ed(`(x.replace('---\\ntitle: "块编辑标题"\\ntags: [demo]\\n---\\n' + x.text()), true)`);
  await key('s', 'KeyS', mod);
  await waitFor(() => read('块编辑验收.html').includes('id="dm-metadata"'), { process: electron });
  assert.match(read('块编辑验收.html'), /<title>块编辑标题<\/title>/);
  assert.equal(await evaluate(`document.querySelector('.hx-content').firstElementChild.tagName`), 'BLOCKQUOTE', 'metadata edits keep the blocks');
  await shot('workspace');

  // 6b. Source, split and preview modes.
  await evaluate(`document.querySelector('[data-hx-mode="source"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.hx-source .cm-content')) && getComputedStyle(document.querySelector('.hx-canvas')).display === 'none'`), { process: electron });
  const sourceText = await evaluate(`document.querySelector('.ws-html-editor').dmHtmlEditor.sourceView.state.doc.toString()`);
  assert.match(sourceText, /^<blockquote>\n  <p>拖入的引用<\/p>\n<\/blockquote>\n<h1>/);
  await shot('source');
  const sv = `document.querySelector('.ws-html-editor').dmHtmlEditor.sourceView`;
  await evaluate(`(()=>{const v=${sv};v.dispatch({changes:{from:v.state.doc.length,insert:'\\n<div class="x"><p>恢复测试</p></div>'}});return true;})()`);
  await waitFor(() => evaluate(`!document.querySelector('.hx-source-warning').hidden`), { process: electron });
  const warning = await evaluate(`document.querySelector('[data-hx-dropped]').textContent`);
  assert.match(warning, /<div>/); assert.match(warning, /class 属性/);
  await evaluate(`document.querySelector('[data-hx-restore]').click()`);
  assert.equal(await evaluate(`document.querySelector('.hx-content').textContent.includes('恢复测试') || ${sv}.state.doc.toString().includes('恢复测试')`), false);
  assert.equal(await evaluate(`document.querySelector('.hx-source-warning').hidden`), true);
  await evaluate(`(()=>{const v=document.querySelector('.ws-html-editor').dmHtmlEditor.sourceView;v.dispatch({changes:{from:v.state.doc.length,insert:'\\n<h2>源码新增</h2>\\n<script>window.__xss=9<\\/script>\\n<p onclick="window.__xss=8">点<b>粗</b></p>'}});return true;})()`);
  await waitFor(() => read('块编辑验收.html').includes('<h2>源码新增</h2>'), { process: electron });
  assert.doesNotMatch(read('块编辑验收.html'), /<script>window|onclick|__xss/);
  assert.match(read('块编辑验收.html'), /<p>点<strong>粗<\/strong><\/p>/);
  assert.match(await evaluate(`document.querySelector('[data-hx-dropped]').textContent`), /<script>.*onclick 属性/);
  await evaluate(`document.querySelector('[data-hx-mode="split"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.hx-preview iframe').contentDocument?.querySelector('h2:last-of-type')?.textContent === '源码新增'`), { process: electron });
  assert.equal(await evaluate(`document.querySelector('.hx-preview iframe').getAttribute('sandbox')`), 'allow-same-origin');
  await waitFor(() => evaluate(`[...document.querySelector('.hx-preview iframe').contentDocument.images].every(img => img.src.startsWith('data:image/') && img.naturalWidth > 0)`), { process: electron });
  assert.equal(await evaluate(`window.__xss`), undefined);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.hx-source')).display !== 'none' && getComputedStyle(document.querySelector('.hx-preview')).display !== 'none'`), true);
  await shot('split');
  await evaluate(`document.querySelector('[data-hx-mode="preview"]').click()`);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.hx-source')).display`), 'none');
  assert.equal(await evaluate(`localStorage.getItem('dm-html-mode')`), 'preview');
  await shot('preview');
  await evaluate(`document.querySelector('[data-hx-mode="blocks"]').click()`);
  assert.equal(await evaluate(`[...document.querySelectorAll('.hx-content h2')].at(-1).textContent`), '源码新增');

  // 6c. Block AI: turn the quote into a table, preview, replace, then undo.
  await evaluate(`(()=>{const q=document.querySelector('.hx-content blockquote');const r=q.getBoundingClientRect();document.querySelector('.hx-canvas').dispatchEvent(new MouseEvent('mousemove',{clientX:r.x+5,clientY:r.y+5,bubbles:true}));return true;})()`);
  await evaluate(`document.querySelector('.hx-handle').click()`);
  await evaluate(`document.querySelector('.hx-block-menu [data-ai="table"]').click()`);
  await waitFor(() => evaluate(`!document.querySelector('[data-ai-replace]')?.hidden`), { process: electron });
  assert.equal(await evaluate(`document.querySelector('[data-ai-result] td')?.textContent`), '引用');
  const sent = JSON.parse(aiRequests.at(-1).messages.at(-1).content);
  assert.equal(sent.block, '> 拖入的引用'); assert.match(sent.instruction, /表格/);
  await shot('ai');
  const tablesBefore = await evaluate(`document.querySelectorAll('.ProseMirror table').length`);
  await evaluate(`document.querySelector('[data-ai-replace]').click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content blockquote').length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll('.ProseMirror table').length`), tablesBefore + 1);
  await waitFor(() => /<td[^>]*><p>完成<\/p><\/td>/.test(read('块编辑验收.html')), { process: electron });
  await focusEnd(); await key('z', 'KeyZ', mod);
  await waitFor(() => evaluate(`document.querySelector('.hx-content').firstElementChild.tagName === 'BLOCKQUOTE'`), { process: electron });

  // 6f. Whiteboard: flowchart template, pen strokes, save, reopen, preview.
  await focusEnd();
  await evaluate(`document.querySelector('[data-hx-block="flowchart"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.dm-drawing-overlay')?.dmExcalidraw && document.querySelector('.dm-drawing-overlay canvas'))`), { process: electron, timeout: 40000 });
  const template = await evaluate(`(()=>{const els=document.querySelector('.dm-drawing-overlay').dmExcalidraw.getSceneElements();return {count:els.length,bound:els.filter(e=>e.type==='arrow'&&e.startBinding&&e.endBinding).length,diamond:els.some(e=>e.type==='diamond')};})()`);
  assert.ok(template.count >= 7); assert.equal(template.bound, 3); assert.equal(template.diamond, true);
  // Pen: pick the free-draw tool and draw a stroke with real mouse events.
  await evaluate(`document.querySelector('.dm-drawing-overlay [data-testid="toolbar-freedraw"]').click()`);
  const box = await evaluate(`(()=>{const r=document.querySelector('.dm-drawing-overlay canvas.interactive').getBoundingClientRect();return {x:r.x+r.width*0.7,y:r.y+r.height*0.3};})()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x + i * 8, y: box.y + Math.sin(i / 2) * 20, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + 96, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
  await waitFor(() => evaluate(`document.querySelector('.dm-drawing-overlay').dmExcalidraw.getSceneElements().some(e=>e.type==='freedraw')`), { process: electron });
  await shot('whiteboard');
  await evaluate(`document.querySelector('[data-drawing-save]').click()`);
  await waitFor(() => evaluate(`!document.querySelector('.dm-drawing-overlay') && document.querySelector('.hx-content .hx-drawing img')?.naturalWidth > 0`), { process: electron, timeout: 30000 });
  await waitFor(() => /<figure data-type="drawing" class="dm-drawing" data-scene="[^"]+"><img src="images\/drawing-[^"]+\.svg" alt="白板：[^"]*开始/.test(read('块编辑验收.html')), { process: electron });
  await evaluate(`document.querySelector('.hx-content .hx-drawing').scrollIntoView({block:'center'})`); await shot('drawing-note');
  const svgFile = read('块编辑验收.html').match(/images\/(drawing-[^"]+\.svg)/)[1];
  const svgText = fs.readFileSync(path.join(activeRoot, 'images', svgFile), 'utf8');
  assert.match(svgText, /^<svg[\s\S]*开始[\s\S]*<\/svg>$/); assert.doesNotMatch(svgText, /<script/i);
  assert.match(await ed(`x.text()`), /!\[白板：[^\]]*是否通过/);
  // Nothing was fetched from the network: fonts come from vendor/excalidraw.
  const remote = await evaluate(`performance.getEntriesByType('resource').map(e=>e.name).filter(n=>(n.startsWith('http:')||n.startsWith('https:'))&&!n.startsWith('http://127.0.0.1'))`);
  assert.deepEqual(remote, []);
  // file:// font loads are not in resource timing, so check the font faces themselves.
  const faces = await evaluate(`[...document.fonts].map(f=>f.family.replace(/"/g,'')+':'+f.status)`);
  assert.ok(faces.includes('Nunito:loaded'), faces.join());
  assert.equal(faces.filter(face => face.endsWith(':error')).length, 0, faces.join());
  // Reopen from the drawing's button, change nothing, cancel: the note is unchanged.
  const beforeReopen = read('块编辑验收.html');
  await evaluate(`document.querySelector('.hx-content .hx-drawing-edit').click()`);
  await waitFor(() => evaluate(`document.querySelector('.dm-drawing-overlay')?.dmExcalidraw?.getSceneElements().some(e=>e.type==='freedraw')`), { process: electron, timeout: 20000 });
  await evaluate(`document.querySelector('[data-drawing-cancel]').click()`);
  await waitFor(() => evaluate(`!document.querySelector('.dm-drawing-overlay')`), { process: electron });
  assert.equal(read('块编辑验收.html'), beforeReopen);
  await evaluate(`document.querySelector('[data-hx-mode="preview"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.hx-preview iframe').contentDocument?.querySelector('.dm-drawing img')?.src.startsWith('data:image/svg+xml')`), { process: electron });
  await evaluate(`document.querySelector('[data-hx-mode="blocks"]').click()`);

  // 6d. Export: standalone HTML with embedded images, and PDF.
  await evaluate(`(()=>{document.querySelector('.hx-export-menu').open=true;document.querySelector('[data-action="html-export"][data-format="html"]').click();return true;})()`);
  const exported = path.join(root, 'exports', '块编辑验收（导出）.html');
  await waitFor(() => fs.existsSync(exported), { process: electron });
  const page = fs.readFileSync(exported, 'utf8');
  assert.match(page, /<img src="data:image\/png;base64,/); assert.doesNotMatch(page, /name="dm-note"|dm-metadata/);
  assert.match(page, /<figure data-type="drawing"[^>]*><img src="data:image\/svg\+xml;base64,/);
  await evaluate(`(()=>{document.querySelector('.hx-export-menu').open=true;document.querySelector('[data-action="html-export"][data-format="pdf"]').click();return true;})()`);
  const pdf = path.join(root, 'exports', '块编辑验收.pdf');
  await waitFor(() => fs.existsSync(pdf) && fs.statSync(pdf).size > 1000, { process: electron, timeout: 30000 });
  assert.equal(fs.readFileSync(pdf).subarray(0, 4).toString(), '%PDF');
  await waitFor(() => evaluate(`document.querySelector('.ws-save-state').textContent.startsWith('已导出')`), { process: electron });

  // 6e. Page width and columns.
  await evaluate(`(()=>{const s=document.querySelector('[data-hx-width]');s.value='wide';s.dispatchEvent(new Event('change'));return true;})()`);
  assert.equal(await evaluate(`document.querySelector('.hx-page').dataset.width`), 'wide');
  await waitFor(() => read('块编辑验收.html').includes('<article class="dm-note" data-width="wide">'), { process: electron });
  await ed(`(x.editor.commands.insertContentAt(x.editor.state.doc.content.size, {type:'paragraph'}), true)`);
  await focusEnd();
  await evaluate(`document.querySelector('[data-hx-block="columns2"]').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.hx-content .dm-columns .dm-column').length === 2`), { process: electron });
  await type('左栏内容');
  await ed(`(()=>{let p=null;x.editor.state.doc.descendants((n,pos)=>{if(n.type.name==='column')p=pos;});x.editor.commands.setTextSelection(p+2);x.view.focus();return true;})()`);
  await type('右栏内容');
  // A columns block cannot nest: choosing columns inside a column inserts after the block.
  await evaluate(`document.querySelector('[data-hx-block="columns3"]').click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content .dm-column .dm-columns').length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content .dm-columns').length`), 2);
  await ed(`(x.editor.commands.undo(), true)`);
  await evaluate(`(()=>{const c=document.querySelector('.hx-content .dm-columns');const cols=c.querySelectorAll('.dm-column');const a=cols[0].getBoundingClientRect(),b=cols[1].getBoundingClientRect();
    document.querySelector('.hx-canvas').dispatchEvent(new MouseEvent('mousemove',{clientX:(a.right+b.left)/2,clientY:a.top+8,bubbles:true}));return true;})()`);
  await evaluate(`document.querySelector('.hx-handle').click()`);
  await evaluate(`document.querySelector('.hx-block-menu [data-layout="1-2"]').click()`);
  await waitFor(() => /<div data-layout="1-2" data-type="columns" class="dm-columns"><div data-type="column" class="dm-column"><p>左栏内容<\/p><\/div><div data-type="column" class="dm-column"><p>右栏内容<\/p><\/div><\/div>/.test(read('块编辑验收.html')), { process: electron });
  assert.match(await ed(`x.text()`), /左栏内容\n\n右栏内容/);
  await shot('columns');
  // Three columns, then back to two: the third column's content moves into the second.
  await evaluate(`(()=>{const c=document.querySelector('.hx-content .dm-columns');const cols=c.querySelectorAll('.dm-column');const a=cols[0].getBoundingClientRect(),b=cols[1].getBoundingClientRect();
    document.querySelector('.hx-canvas').dispatchEvent(new MouseEvent('mousemove',{clientX:(a.right+b.left)/2,clientY:a.top+8,bubbles:true}));document.querySelector('.hx-handle').click();document.querySelector('.hx-block-menu [data-layout="1-1-1"]').click();return true;})()`);
  assert.equal(await evaluate(`document.querySelectorAll('.hx-content .dm-columns .dm-column').length`), 3);
  await evaluate(`document.querySelector('[data-hx-mode="preview"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.hx-preview iframe').contentDocument?.querySelector('.dm-columns') && getComputedStyle(document.querySelector('.hx-preview iframe').contentDocument.querySelector('.dm-columns')).display === 'grid'`), { process: electron });
  assert.equal(await evaluate(`document.querySelector('.hx-preview iframe').contentDocument.querySelector('.dm-note').dataset.width`), 'wide');
  await evaluate(`document.querySelector('[data-hx-mode="blocks"]').click()`);

  // 6g. Version history: restore the oldest version, then restore the automatic "恢复前" snapshot.
  assert.equal(await evaluate(`Boolean(document.querySelector('.tree-row[data-path=".dancemonkey"]'))`), false);
  await waitFor(() => evaluate(`document.querySelector('.ws-save-state').textContent === '已保存'`), { process: electron });
  const latest = read('块编辑验收.html');
  await evaluate(`window.confirm = () => true; document.querySelector('[data-details-tab="history"]').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('[data-version]').length >= 2`), { process: electron });
  assert.match(await evaluate(`[...document.querySelectorAll('[data-version] small')].map(e=>e.textContent).join()`), /AI 处理前/);
  await evaluate(`[...document.querySelectorAll('[data-version]')].at(-1).click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.note-diff')) && !document.querySelector('[data-version-restore]').disabled`), { process: electron });
  assert.ok(await evaluate(`document.querySelectorAll('.note-diff-line.added').length > 0`));
  await evaluate(`document.querySelector('[data-version-restore]').click()`);
  await waitFor(() => !read('块编辑验收.html').includes('源码新增') && read('块编辑验收.html').includes('<h1>块编辑验收</h1>'), { process: electron });
  assert.equal(await evaluate(`[...document.querySelectorAll('.hx-content h2')].some(h=>h.textContent==='源码新增')`), false);
  await waitFor(() => evaluate(`document.querySelector('[data-version] small')?.textContent.startsWith('恢复前')`), { process: electron });
  await evaluate(`document.querySelector('[data-version]').click()`);
  await waitFor(() => evaluate(`!document.querySelector('[data-version-restore]')?.disabled`), { process: electron });
  await evaluate(`document.querySelector('[data-version-restore]').click()`);
  await waitFor(() => read('块编辑验收.html').includes('源码新增'), { process: electron });
  assert.equal(html.parseFile(read('块编辑验收.html')).body, html.parseFile(latest).body, 'restoring the pre-restore snapshot brings the latest content back');
  await shot('history');
  await evaluate(`document.querySelector('[data-details-close]').click()`);

  // 7. Untrusted HTML: scripts never run, the page stays read-only until converted, and conversion strips handlers.
  fs.writeFileSync(path.join(activeRoot, '外部页面.html'), '<html><head><title>外部</title><script>window.__xss=1</script></head><body><h1>外部标题</h1><img src="x" onerror="window.__xss=2"><p onclick="window.__xss=3">正文 <a href="javascript:window.__xss=4">坏</a></p><iframe src="https://example.com"></iframe></body></html>');
  await evaluate(`document.querySelector('[data-action="refresh"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.tree-row[data-path="外部页面.html"]'))`), { process: electron });
  await evaluate(`document.querySelector('.tree-row[data-path="外部页面.html"] [data-action="tree-open"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.ws-html-editor .hx-content h1')?.textContent === '外部标题'`), { process: electron });
  await sleep(500);
  assert.equal(await evaluate(`window.__xss`), undefined);
  assert.equal(await evaluate(`document.querySelector('.hx-content').getAttribute('contenteditable')`), 'false');
  assert.equal(await evaluate(`document.querySelector('.hx-external').hidden`), false);
  assert.equal(await evaluate(`Boolean(document.querySelector('.hx-content iframe, .hx-content [onclick], .hx-content [onerror]'))`), false);
  await evaluate(`document.querySelector('[data-action="html-convert"]').click()`);
  await waitFor(() => read('外部页面.html').includes('dm-note'), { process: electron });
  assert.doesNotMatch(read('外部页面.html'), /onerror|onclick|<iframe|__xss|javascript:/);
  assert.equal(await evaluate(`window.__xss`), undefined);

  // 8. Pop out to a document window: the block editor loads there and saves.
  await evaluate(`document.querySelector('.tree-row[data-path="块编辑验收.html"] [data-action="tree-open"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.ws-html-editor .hx-content'))`), { process: electron });
  await evaluate(`document.querySelector('[data-action="popout-note"]').click()`);
  const doc = await waitFor(documentTarget, { process: electron });
  await switchTo(doc);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.hx-mount .hx-content'))`), { process: electron, timeout: 30000 });
  assert.equal(await evaluate(`document.querySelector('[data-save-state]').textContent`), '已保存');
  assert.equal(await evaluate(`document.querySelectorAll('.note-details-rail [data-details-tab]').length`), 4);
  await focusEnd('.hx-mount');
  await type('窗口中追加');
  await waitFor(() => read('块编辑验收.html').includes('窗口中追加'), { process: electron });
  await waitFor(() => evaluate(`document.querySelector('.hx-image img')?.naturalWidth > 0`), { process: electron });
  await shot('window');
  console.log('HTML notes e2e passed');
} finally {
  aiMock.close();
  socket?.close();
  for (const child of children.reverse()) await stop(child);
  fs.rmSync(root, { recursive: true, force: true });
}
