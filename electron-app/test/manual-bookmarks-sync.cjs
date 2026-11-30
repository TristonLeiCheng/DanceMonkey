// Local-only UI verification harness. No credentials or GitHub network calls.
// Run: node test/manual-bookmarks-sync.cjs; open /device/a and /device/b.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const data = require('../electron/bookmarks-sync-data');
const { createBookmarksStore } = require('../electron/bookmarks-store');
const { createBookmarksSync } = require('../electron/bookmarks-sync');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-sync-ui-'));
const port = Number(process.env.PORT || 5187), origin = `http://127.0.0.1:${port}`;
let shared = data.empty(), sha = null, version = 0;
const transport = { read: async () => ({ snapshot: structuredClone(shared), sha }), write: async (_auth, _binding, next, expected) => {
  if (expected !== sha) throw Error('远端版本已变化'); shared = structuredClone(next); sha = String(++version).padStart(40, '0'); return { sha };
} };
const devices = {};
for (const id of ['a', 'b']) {
  const folder = path.join(root, id), listeners = new Set();
  const store = createBookmarksStore({ file: path.join(folder, 'config.json'), read: () => ({ quickLinksSeeded: true, quickLinks: id === 'a' ? [{ name: '设计资料', path: 'https://example.com/design', group: '参考' }] : [] }) }, []);
  const sync = createBookmarksSync({ directory: path.join(folder, 'sync'), store, transport,
    github: { authStatus: () => ({ connected: true, configured: true, login: 'preview-user' }), runWithAuth: fn => fn({}) },
    onChanged: value => { for (const res of listeners) res.write(`data: ${JSON.stringify(value)}\n\n`); },
  });
  devices[id] = { store, sync, listeners };
}
function html(id) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>书签同步验收 · 设备 ${id.toUpperCase()}</title><link rel="stylesheet" href="/src/workspace.css"><link rel="stylesheet" href="/src/bookmarks.css"><style>body{margin:0;font-family:system-ui}#root{height:100vh;display:block;background:#f6f5f2}.module-main{height:100%;box-sizing:border-box;padding:25px}</style><body><div id="root" class="workspace-root light"></div><script src="/src/quick-access-model.js"></script><script src="/src/bookmarks-model.js"></script><script src="/src/bookmarks-sync-ui.js"></script><script src="/src/bookmarks-ui.js"></script><script>
  const device='${id}', root=document.getElementById('root');
  async function call(method,input){ const res=await fetch('/api/'+device+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input??null)}); const body=await res.json(); if(!res.ok)throw Error(body.error);return body; }
  const api={bookmarks:{load:()=>call('load'),change:value=>call('change',value),undo:value=>call('undo',value)},quickAccess:{refresh:async()=>{},open:async()=>{}},githubSync:{repositories:async()=>({success:true,repositories:[{owner:'preview-user',repo:'bookmarks-private',fullName:'preview-user/bookmarks-private',defaultBranch:'main'}]})},bookmarksSync:{}};
  for(const method of ['status','configure','preview','apply','sync','setAuto','unbind','backups','restore'])api.bookmarksSync[method]=input=>call(method,input);
  api.bookmarksSync.openBackup=async()=>{};api.bookmarksSync.onChanged=fn=>{const source=new EventSource('/events/'+device);source.onmessage=event=>fn(JSON.parse(event.data));};
  const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
  const ui=DMBookmarksUI.create(api,{esc:escape,attr:escape,rerender:render,createSync:async()=>{},openSyncSettings:async()=>{}});
  function render(){root.innerHTML='<main class="module-main">'+ui.render()+'</main>'+ui.renderModal();ui.bind(root);}
  root.onclick=event=>ui.handleClick(event,()=>{});ui.load().then(render);
  </script></body></html>`;
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (req.headers.origin && req.headers.origin !== origin) { res.writeHead(403); res.end(); return; }
    if (/^\/device\/[ab]$/.test(url.pathname)) { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html(url.pathname.at(-1))); return; }
    if (/^\/events\/[ab]$/.test(url.pathname)) { const d = devices[url.pathname.at(-1)]; res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.write(': connected\n\n'); d.listeners.add(res); req.on('close', () => d.listeners.delete(res)); return; }
    const api = /^\/api\/([ab])\/([a-zA-Z]+)$/.exec(url.pathname);
    if (api && req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 100000) throw Error('请求过大'); }
      const input = JSON.parse(body), d = devices[api[1]], method = api[2];
      let result;
      if (['load', 'change', 'undo'].includes(method)) result = d.store[method](input);
      else if (['status', 'configure', 'preview', 'apply', 'sync', 'setAuto', 'unbind', 'backups', 'restore'].includes(method)) result = await d.sync[method](input);
      else throw Error('未知操作');
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result)); return;
    }
    if (/^\/src\/(bookmarks(?:-model|-sync-ui|-ui)?|quick-access-model|workspace)\.(?:js|css)$/.test(url.pathname)) {
      res.setHeader('Content-Type', url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript'); res.end(fs.readFileSync(path.join(__dirname, '..', url.pathname))); return;
    }
    res.writeHead(404); res.end();
  } catch (error) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: error.message })); }
});
server.listen(port, '127.0.0.1', () => console.log(`${origin}/device/a\n${origin}/device/b\nIsolated data: ${root}`));
async function close() { await Promise.all(Object.values(devices).map(d => d.sync.dispose())); server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); }
process.on('SIGINT', close); process.on('SIGTERM', close);
