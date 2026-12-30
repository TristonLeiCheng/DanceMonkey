// Capture selected text from any application into the inbox: a global hotkey
// copies the current selection (restoring the clipboard afterwards) and appends
// it, with the source application, window title and browser address, to a
// daily "摘录" note in the captures folder (part of the inbox).
const { execFile } = require('node:child_process');
const { getPkbPaths } = require('./pkb');

const MAX_TEXT = 20000;
const BROWSERS = {
  Safari: 'tell application "Safari" to return URL of front document',
  'Safari Technology Preview': 'tell application "Safari Technology Preview" to return URL of front document',
  'Google Chrome': 'tell application "Google Chrome" to return URL of active tab of front window',
  'Microsoft Edge': 'tell application "Microsoft Edge" to return URL of active tab of front window',
  'Brave Browser': 'tell application "Brave Browser" to return URL of active tab of front window',
  Arc: 'tell application "Arc" to return URL of active tab of front window',
};

// Waits for the hotkey's modifier keys to be released, reads the frontmost
// application and window title, then presses ⌘C in that application.
const MAC_COPY = `ObjC.import('AppKit');
function run() {
  for (let i = 0; i < 60 && ($.NSEvent.modifierFlags & (0x20000 | 0x40000 | 0x80000 | 0x100000)); i++) delay(0.02);
  const events = Application('System Events');
  const process = events.applicationProcesses.whose({ frontmost: true })[0];
  let app = '', title = '';
  try { app = process.name(); } catch (e) {}
  try { title = process.windows[0].name() || ''; } catch (e) {}
  events.keystroke('c', { using: 'command down' });
  return JSON.stringify({ app, title });
}`;

const WINDOWS_COPY = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class DmForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
}
'@
for ($i = 0; $i -lt 60; $i++) {
  $held = @(0x10, 0x11, 0x12, 0x5B, 0x5C) | Where-Object { ([DmForeground]::GetAsyncKeyState($_) -band 0x8000) -ne 0 }
  if (-not $held) { break }
  Start-Sleep -Milliseconds 20
}
$window = [DmForeground]::GetForegroundWindow()
$title = New-Object System.Text.StringBuilder 512
$null = [DmForeground]::GetWindowText($window, $title, 512)
$processId = 0
$null = [DmForeground]::GetWindowThreadProcessId($window, [ref]$processId)
$app = ''
try { $app = (Get-Process -Id $processId).ProcessName } catch {}
[System.Windows.Forms.SendKeys]::SendWait('^c')
@{ app = $app; title = $title.ToString() } | ConvertTo-Json -Compress`;

const pad = value => String(value).padStart(2, '0');
const localDay = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const oneLine = value => String(value || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The Markdown appended for one capture. */
function formatEntry({ text, app, title, url, time }) {
  const quote = String(text).replace(/\r\n/g, '\n').trim().split('\n').map(line => line.trim() ? `> ${line}` : '>').join('\n');
  const label = oneLine(title) || oneLine(app);
  const source = url ? `来源：[${(label || url).replace(/[[\]]/g, '')}](<${url}>)` : label ? `来源：${oneLine(app)}${title && app ? ` · ${oneLine(title)}` : ''}` : '';
  return `## ${pad(time.getHours())}:${pad(time.getMinutes())}${app ? ` · ${oneLine(app)}` : ''}\n\n${quote}\n${source ? `\n${source}\n` : ''}`;
}

function createTextCapture({ clipboard, systemPreferences, getWorkspace, platform = process.platform, run = execFile, now = () => new Date(), wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let busy = false;
  const exec = (command, args, timeout = 4000) => new Promise((resolve, reject) => {
    run(command, args, { timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) { error.stderr = stderr; reject(error); } else resolve(String(stdout).trim());
    });
  });
  function snapshot() {
    const formats = clipboard.availableFormats();
    const saved = { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF() };
    const image = clipboard.readImage();
    if (!image.isEmpty()) saved.image = image;
    return formats.length ? saved : null;
  }
  function restore(saved) {
    if (!saved) { clipboard.clear(); return; }
    const data = {};
    if (saved.text) data.text = saved.text;
    if (saved.html) data.html = saved.html;
    if (saved.rtf) data.rtf = saved.rtf;
    if (saved.image) data.image = saved.image;
    if (Object.keys(data).length) clipboard.write(data); else clipboard.clear();
  }
  async function copySelection() {
    if (platform === 'darwin') {
      if (systemPreferences && !systemPreferences.isTrustedAccessibilityClient(false)) {
        systemPreferences.isTrustedAccessibilityClient(true);
        const error = new Error('需要“辅助功能”权限才能复制其他应用中选中的文字。请在“系统设置 → 隐私与安全性 → 辅助功能”中允许 DM，然后再试。');
        error.code = 'ACCESSIBILITY';
        throw error;
      }
      const source = JSON.parse(await exec('osascript', ['-l', 'JavaScript', '-e', MAC_COPY]) || '{}');
      if (BROWSERS[source.app]) {
        try { source.url = await exec('osascript', ['-e', BROWSERS[source.app]], 2500); } catch {}
      }
      return source;
    }
    if (platform === 'win32') {
      const script = Buffer.from(WINDOWS_COPY, 'utf16le').toString('base64');
      return JSON.parse(await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script], 8000) || '{}');
    }
    throw new Error('当前系统不支持摘录选中文字。');
  }

  /** Copies the selection in the frontmost application and appends it to today's 摘录 note. */
  async function capture() {
    if (busy) return { success: false, error: '正在摘录，请稍候。' };
    busy = true;
    const saved = snapshot();
    const sentinel = `dm-capture-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let source = {}, text = '';
    try {
      clipboard.writeText(sentinel);
      source = await copySelection();
      for (let i = 0; i < 20; i++) {
        await wait(40);
        const value = clipboard.readText();
        if (value !== sentinel) { text = value; break; }
      }
    } catch (error) {
      restore(saved); busy = false;
      return { success: false, error: error.message, code: error.code };
    }
    restore(saved);
    try {
      text = String(text || '').trim();
      if (!text) return { success: false, error: '没有获取到选中的文字。请先在其他应用中选中文字，再按摘录快捷键。', code: 'EMPTY' };
      if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}…`;
      const url = /^https?:\/\//i.test(source.url || '') ? String(source.url).trim() : '';
      const time = now();
      const workspace = getWorkspace();
      const folder = getPkbPaths(workspace.root).captures;
      const day = localDay(time);
      const file = `${folder}/摘录 ${day}.md`;
      let existing = '';
      try { existing = workspace.read(file); } catch {}
      const entry = formatEntry({ text, app: source.app, title: source.title, url, time });
      const next = existing ? `${existing.replace(/\s+$/, '')}\n\n${entry}` : `# 摘录 ${day}\n\n${entry}`;
      ensureFolder(workspace, folder);
      workspace.write(file, next);
      return { success: true, path: file, text, app: source.app || '', title: source.title || '', url };
    } catch (error) {
      return { success: false, error: error.message || '摘录失败' };
    } finally { busy = false; }
  }
  return { capture, get busy() { return busy; } };
}

function ensureFolder(workspace, folder) {
  const existing = new Set();
  const visit = nodes => { for (const node of nodes) if (node.type === 'folder') { existing.add(node.path); visit(node.children || []); } };
  visit(workspace.list());
  let parent = '';
  for (const part of folder.split('/').filter(Boolean)) {
    const next = parent ? `${parent}/${part}` : part;
    if (!existing.has(next)) workspace.createFolder(parent, part);
    parent = next;
  }
}

module.exports = { createTextCapture, formatEntry, localDay };
